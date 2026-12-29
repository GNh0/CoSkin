//! Silent, opt-in previews and continuous playback. Only the worker touches COM and the file.
//! The window holds one frame, and at most one newer frame waits for redraw.
mod gpu;
mod reel;
use crate::{package::Source, theme::Result};
use std::{
    io::Write,
    sync::{Arc, Mutex, OnceLock, Weak},
    thread,
    time::{Duration, Instant},
};
use tiny_skia::Pixmap;
use windows::{
    Win32::{Media::MediaFoundation::*, System::Com::*},
    core::{Interface, w},
};

pub type Slot = Mutex<Option<Pixmap>>;
pub type Ticket = Weak<Slot>;

pub fn start(
    source: Source,
    rate: f64,
    repeat: bool,
    notify: impl Fn(Ticket, Option<Result<()>>) + Send + 'static,
) -> Arc<Slot> {
    let slot = Arc::new(Mutex::new(None));
    let ticket = Arc::downgrade(&slot);
    // One sleeping worker. Repeated stop/start drops superseded jobs without
    // opening extra decoders or accumulating threads waiting for a file.
    type Job = Box<dyn FnOnce() + Send>;
    static WORKER: OnceLock<std::sync::mpsc::Sender<Job>> = OnceLock::new();
    let sender = WORKER.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<Job>();
        thread::spawn(move || {
            for job in rx {
                job()
            }
        });
        tx
    });
    let _ = sender.send(Box::new(move || {
        let running = || ticket.strong_count() != 0;
        if !running() {
            return;
        }
        let result = play(&source, rate, repeat, running, |frame| {
            if let Some(slot) = ticket.upgrade()
                && let Ok(mut queue) = slot.lock()
            {
                let wake = queue.replace(frame).is_none();
                drop(queue);
                if wake {
                    notify(ticket.clone(), None)
                }
            }
        });
        if running() {
            notify(ticket, Some(result))
        }
    }));
    slot
}

// The distributed MSVC binary delay-loads MF. Load from System32 before the
// first call and keep one process-lifetime reference to each module.
fn available() -> bool {
    use windows_sys::Win32::System::LibraryLoader::{LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW};
    static READY: OnceLock<bool> = OnceLock::new();
    *READY.get_or_init(|| {
        [w!("mfplat.dll"), w!("mfreadwrite.dll")]
            .into_iter()
            .all(|dll| {
                !unsafe {
                    LoadLibraryExW(dll.0, std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32)
                }
                .is_null()
            })
    })
}

fn play(
    source: &Source,
    rate: f64,
    repeat: bool,
    running: impl Fn() -> bool,
    mut frame: impl FnMut(Pixmap),
) -> Result<()> {
    if !available() {
        return Err("codec");
    }
    // COM and MF are balanced on this dedicated MTA thread, after dropping
    // the reader, samples and delete-on-close byte stream.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(|_| "codec")?;
        let result = if MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET).is_ok() {
            let mut device = if repeat {
                Device::Auto
            } else {
                Device::Software
            };
            #[cfg(test)]
            if let Ok(mode) = std::env::var("COSKIN_DXVA") {
                device = match mode.as_str() {
                    "1" | "fault" => Device::Hardware,
                    "auto" => Device::Auto,
                    _ => Device::Software,
                };
            }
            let mut result = decode(source, rate, repeat, &mut device, &running, &mut frame);
            // Reader, samples and D3D device drop before retry or MF shutdown.
            if device == Device::Hardware
                && matches!(result, Err("codec" | "decode" | "seek"))
                && running()
            {
                #[cfg(test)]
                println!("using software fallback");
                device = Device::Software;
                result = decode(source, rate, repeat, &mut device, &running, &mut frame);
            }
            let _ = MFShutdown();
            result
        } else {
            Err("codec")
        };
        CoUninitialize();
        result
    }
}

struct Copy<'a, F>(&'a IMFByteStream, F);
impl<F: Fn() -> bool> Write for Copy<'_, F> {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        if !(self.1)() {
            return Err(std::io::Error::other("cancelled"));
        }
        unsafe { self.0.Write(b) }
            .map(|n| n as usize)
            .map_err(std::io::Error::other)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        unsafe { self.0.Flush() }.map_err(std::io::Error::other)
    }
}

const VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
fn dimensions(media: &IMFMediaType) -> Result<(usize, usize)> {
    let size = unsafe { media.GetUINT64(&MF_MT_FRAME_SIZE) }.map_err(|_| "codec")?;
    checked_size(size)
}

// Encoded dimensions may be odd. The decoded NV12 allocation must still
// have an even pitch and row count. Frame::scale checks those independently.
fn checked_size(size: u64) -> Result<(usize, usize)> {
    let (w, h) = ((size >> 32) as usize, size as u32 as usize);
    if !(2..=8192).contains(&w) || !(2..=8192).contains(&h) || w * h > 4096 * 2304 {
        return Err("size");
    }
    Ok((w, h))
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Device {
    Software,
    Auto,
    Hardware,
}
fn decode(
    source: &Source,
    rate: f64,
    repeat: bool,
    device: &mut Device,
    running: impl Fn() -> bool,
    mut frame: impl FnMut(Pixmap),
) -> Result<()> {
    // Only a byte stream is passed to Media Foundation, never a file URL.
    let stream = unsafe {
        MFCreateTempFile(
            MF_ACCESSMODE_READWRITE,
            MF_OPENMODE_DELETE_IF_EXIST,
            MF_FILEFLAGS_NONE,
        )
    }
    .map_err(|_| "write")?;
    let ext = source.preview(Copy(&stream, &running))?;
    if !running() {
        return Ok(());
    }
    let reader = open(&stream, ext, device).map_err(|_| "codec")?;
    let native = unsafe { reader.GetNativeMediaType(VIDEO, 0) }.map_err(|_| "codec")?;
    let rotation = unsafe { native.GetUINT32(&MF_MT_VIDEO_ROTATION) }.unwrap_or(0);
    let mut cache = (repeat
        && *device == Device::Software
        && dimensions(&native).is_ok_and(|(w, h)| w * h >= 3840 * 2160)
        && reel::short(&reader, rate))
    .then(reel::Reel::default);
    let mut retry = false;
    let mut retried = false;
    let mut t0 = None;
    let mut last = Duration::ZERO;
    let mut next = Duration::ZERO;
    let mut readback = gpu::Readback::default();
    let mut empty = 0;
    let mut end = Duration::ZERO;
    while running() {
        let (mut flags, mut stamp, mut sample) = (0u32, 0i64, None);
        unsafe {
            reader.ReadSample(
                VIDEO,
                0,
                None,
                Some(&mut flags),
                Some(&mut stamp),
                Some(&mut sample),
            )
        }
        .map_err(|_| "decode")?;
        if flags & MF_SOURCE_READERF_ERROR.0 as u32 != 0 {
            return Err("decode");
        }
        if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
            if !repeat {
                break;
            }
            let (_, clock): (i64, Instant) = t0.take().ok_or("decode")?;
            // Keep the last sample for its display interval. A one-frame
            // movie must not spin, even if its duration is missing.
            if !wait_until(clock, end.max(Duration::from_millis(50)), &running) {
                return Ok(());
            }
            if let Some(cache) = cache.take() {
                // Release full-size decoder buffers and the temporary file before repeating.
                drop((sample, reader, readback, stream, native));
                return cache.replay(end, running, frame);
            }
            unsafe { reader.SetCurrentPosition(&windows::core::GUID::zeroed(), &0i64.into()) }
                .map_err(|_| "seek")?;
            if retry && !retried {
                cache = Some(reel::Reel::default());
                retried = true;
                retry = false;
            }
            next = Duration::ZERO;
            last = Duration::ZERO;
            empty = 0;
            continue;
        }
        let Some(sample) = sample else {
            empty += 1;
            if empty > 32 {
                return Err("decode");
            }
            continue;
        };
        empty = 0;
        let first = t0.is_none();
        let (clock, due) = timing(&mut t0, stamp, rate, repeat);
        if cache.is_some()
            && !first
            && (due.is_zero() || clock.elapsed().saturating_sub(due) > Duration::from_millis(150))
        {
            // A stall or resume can reset our clock. Allow one clean pass on
            // the next loop, never retry when the cache exceeds its budget.
            cache = None;
            retry = true;
        }
        if due.is_zero() {
            next = Duration::ZERO;
            last = Duration::ZERO;
        }
        if !repeat && (due >= Duration::from_secs(30) || clock.elapsed() >= Duration::from_secs(31))
        {
            break;
        }
        if due.saturating_sub(clock.elapsed()) > Duration::from_secs(30) {
            return Err("timestamp");
        }
        let period = unsafe { sample.GetSampleDuration() }
            .unwrap_or(400_000)
            .clamp(1, 50_000_000);
        end = due + Duration::from_micros(period as u64 / 10).div_f64(rate);
        if due < next
            && (cache.is_some()
                || clock.elapsed().saturating_sub(last) < Duration::from_millis(100))
        {
            continue;
        }
        if !wait_until(clock, due, &running) {
            return Ok(());
        }
        last = clock.elapsed();
        next = if cache.is_some() {
            // Choose the first presentation timestamp in each 50ms interval.
            // A slow first pass must not bake playback jitter into the loop.
            reel::boundary(due)
        } else {
            (next + Duration::from_millis(50)).max(last + Duration::from_millis(6))
        };
        let format = unsafe { reader.GetCurrentMediaType(VIDEO) }.map_err(|_| "codec")?;
        let layout = Frame::read(&format, rotation)?;
        let buffer = unsafe { sample.ConvertToContiguousBuffer() }.map_err(|_| "decode")?;
        #[cfg(test)]
        if last < Duration::from_millis(25) {
            println!(
                "DXGI={} stride={} rows={}",
                buffer.cast::<IMFDXGIBuffer>().is_ok(),
                layout.pitch,
                layout.rows
            );
        }
        let mut push = |img: Pixmap| {
            if let Some(c) = &mut cache {
                frame(img.clone());
                if !c.add(img, due) {
                    cache = None;
                }
            } else {
                frame(img)
            }
        };
        if let Ok(surface) = buffer.cast::<IMFDXGIBuffer>() {
            #[cfg(test)]
            if std::env::var("COSKIN_DXVA").as_deref() == Ok("fault") {
                return Err("decode");
            }
            push(readback.copy(surface, layout).map_err(|_| "decode")?);
            continue;
        }
        let mut data = std::ptr::null_mut();
        let (mut cap, mut len) = (0, 0);
        unsafe { buffer.Lock(&mut data, Some(&mut cap), Some(&mut len)) }.map_err(|_| "decode")?;
        let image = if data.is_null() || len > cap {
            Err("decode")
        } else {
            // The buffer is valid and immutable until Unlock. Copy scaled BGRA
            // pixels into owned storage. No pointer crosses the thread boundary.
            layout.scale(unsafe { std::slice::from_raw_parts(data, len as usize) })
        };
        unsafe { buffer.Unlock() }.map_err(|_| "decode")?;
        push(image?);
    }
    if t0.is_some() || !running() {
        Ok(())
    } else {
        Err("decode")
    }
}
// Do not decode an entire backlog in a burst after sleep or a long stall.
fn timing(
    t0: &mut Option<(i64, Instant)>,
    stamp: i64,
    rate: f64,
    repeat: bool,
) -> (Instant, Duration) {
    let &(first, clock) = &*t0.get_or_insert_with(|| (stamp, Instant::now()));
    let due = Duration::from_micros(stamp.saturating_sub(first).max(0) as u64 / 10).div_f64(rate);
    if repeat && clock.elapsed().saturating_sub(due) > Duration::from_millis(500) {
        let now = Instant::now();
        *t0 = Some((stamp, now));
        return (now, Duration::ZERO);
    }
    (clock, due)
}

fn wait_until(clock: Instant, due: Duration, running: &impl Fn() -> bool) -> bool {
    while let Some(wait) = due.checked_sub(clock.elapsed()) {
        if !running() {
            return false;
        }
        thread::sleep(wait.min(Duration::from_millis(20)))
    }
    running()
}

fn open(
    stream: &IMFByteStream,
    ext: &str,
    device: &mut Device,
) -> windows::core::Result<IMFSourceReader> {
    unsafe {
        stream.Flush()?;
        stream.SetCurrentPosition(0)?;
        let mut head = [0u8; 128];
        let mut count = 0;
        stream.Read(&mut head, &mut count)?;
        if count != 128 || !crate::package::video_header(&head, ext) {
            return Err(windows::core::Error::from_hresult(
                windows::Win32::Foundation::E_INVALIDARG,
            ));
        }
        stream.SetCurrentPosition(0)?;
        let attrs: IMFAttributes = stream.cast()?;
        attrs.SetString(
            &MF_BYTESTREAM_CONTENT_TYPE,
            if ext == "mp4" {
                w!("video/mp4")
            } else {
                w!("video/webm")
            },
        )?;
        // Probe only stream metadata. A wrapper lets the probe reader close
        // without closing the verified temporary file used for hardware.
        let read = |stream: &IMFByteStream,
                    graphics: Option<&IMFAttributes>|
         -> windows::core::Result<_> {
            let reader = MFCreateSourceReaderFromByteStream(stream, graphics)?;
            reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)?;
            reader.SetStreamSelection(VIDEO, true)?;
            let native = reader.GetNativeMediaType(VIDEO, 0)?;
            let size = dimensions(&native).map_err(|_| {
                windows::core::Error::from_hresult(windows::Win32::Foundation::E_INVALIDARG)
            })?;
            Ok((reader, native, size))
        };
        let wrapper = (*device != Device::Software && ext == "mp4")
            .then(|| MFCreateMFByteStreamWrapper(stream).ok())
            .flatten();
        let (mut reader, native, size) = read(wrapper.as_ref().unwrap_or(stream), None)?;
        let rate = native.GetUINT64(&MF_MT_FRAME_RATE).unwrap_or_default();
        let h264 = native.GetGUID(&MF_MT_SUBTYPE).ok() == Some(MFVideoFormat_H264);
        let use_gpu = *device == Device::Hardware || (h264 && high_rate(size, rate));
        *device = Device::Software;
        if wrapper.is_some()
            && use_gpu
            && let Ok(graphics) = gpu::graphics()
        {
            *device = Device::Hardware;
            drop(reader);
            stream.SetCurrentPosition(0)?;
            reader = read(stream, Some(&graphics))?.0;
        }
        let video = MFCreateMediaType()?;
        video.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        video.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)?;
        reader.SetCurrentMediaType(VIDEO, None, &video)?;
        // Optimize the H.264 preview only. Other codecs keep their defaults.
        if *device == Device::Software && h264 {
            let _ = tune_preview(&reader, short_queue(size, rate));
        }
        Ok(reader)
    }
}

// Preserve pipeline parallelism beyond the pixel rate of UHD at 30 fps.
// Both frame dimensions have already passed dimensions(). Rates are ratios.
fn short_queue((w, h): (usize, usize), rate: u64) -> bool {
    let (num, den) = (rate >> 32, rate & 0xffff_ffff);
    num != 0 && den != 0 && (w * h) as u64 * num <= 3840 * 2160 * 30 * den
}

fn high_rate(size: (usize, usize), rate: u64) -> bool {
    rate >> 32 != 0 && rate as u32 != 0 && !short_queue(size, rate)
}

// A wide automatic worker pool retains many full-resolution pictures.
// Change only the decoder, before reading the first sample. Older readers
// and transforms may support only some of these optional settings.
fn tune_preview(reader: &IMFSourceReader, short: bool) -> windows::core::Result<()> {
    let mut transform = None;
    let mut category = windows::core::GUID::zeroed();
    unsafe {
        reader.cast::<IMFSourceReaderEx>()?.GetTransformForStream(
            VIDEO,
            0,
            Some(&mut category),
            &mut transform,
        )?;
        if let Some(decoder) = transform
            && category == MFT_CATEGORY_VIDEO_DECODER
        {
            let attrs = decoder.GetAttributes()?;
            // Two workers lose preview frames on high-rate UHD recordings.
            attrs.SetUINT32(&CODECAPI_AVDecNumWorkerThreads, 4)?;
            if short {
                attrs.SetUINT32(&MF_LOW_LATENCY, 1)?;
            }
        }
    }
    Ok(())
}

#[derive(Default, Clone, Copy)]
struct Frame {
    pitch: usize,
    rows: usize,
    x: usize,
    y: usize,
    w: usize,
    h: usize,
    rotation: u32,
    matrix: u32,
    full: bool,
}
impl Frame {
    fn read(format: &IMFMediaType, rotation: u32) -> Result<Self> {
        let (w, h) = dimensions(format)?;
        unsafe {
            if format.GetGUID(&MF_MT_SUBTYPE).ok() != Some(MFVideoFormat_NV12) {
                return Err("codec");
            }
            let mut layout = Self {
                pitch: format.GetUINT32(&MF_MT_DEFAULT_STRIDE).unwrap_or(w as u32) as usize,
                rows: h,
                w,
                h,
                rotation: format.GetUINT32(&MF_MT_VIDEO_ROTATION).unwrap_or(rotation),
                matrix: format.GetUINT32(&MF_MT_YUV_MATRIX).unwrap_or(0),
                full: format.GetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE).ok() == Some(1),
                ..Self::default()
            };
            if layout.pitch < w {
                return Err("decode");
            }
            // MFVideoArea stores two fixed-point offsets and a SIZE. Crop
            // padding without moving the chroma plane up by the crop height.
            let mut area = [0u8; 16];
            for key in [MF_MT_MINIMUM_DISPLAY_APERTURE, MF_MT_GEOMETRIC_APERTURE] {
                let mut n = 0;
                if format.GetBlob(&key, &mut area, Some(&mut n)).is_ok() && n == 16 {
                    let read = |i| u16::from_le_bytes([area[i], area[i + 1]]) as usize;
                    let (x, y, cw, ch) = (read(2), read(6), read(8), read(12));
                    if read(10) == 0
                        && read(14) == 0
                        && cw > 0
                        && ch > 0
                        && x + cw <= w
                        && y + ch <= h
                    {
                        layout.x = x;
                        layout.y = y;
                        layout.w = cw;
                        layout.h = ch;
                        break;
                    }
                }
            }
            Ok(layout)
        }
    }
    // Sample the NV12 planes directly. Never allocate a full 4K RGB copy.
    fn scale(self, bytes: &[u8]) -> Result<Pixmap> {
        let Self {
            pitch: stride,
            rows,
            w,
            h,
            x,
            y,
            matrix,
            rotation,
            full,
        } = self;
        if stride > 16384
            || rows > 8192
            || rows & 1 != 0
            || w == 0
            || h == 0
            || x + w > stride
            || y + h > rows
            || stride & 1 != 0
            || bytes.len() < stride * (rows + rows / 2)
        {
            return Err("decode");
        }
        let (y_plane, uv) = bytes.split_at(stride * rows);
        let (dw, dh) = if matches!(rotation, 90 | 270) {
            (h, w)
        } else {
            (w, h)
        };
        let ratio = dw.max(dh).max(640);
        let (width, height) = ((dw * 640 / ratio).max(1), (dh * 640 / ratio).max(1));
        let mut img = Pixmap::new(width as u32, height as u32).ok_or("size")?;
        let rgb = |v: i32| ((v + 128) >> 8).clamp(0, 255) as u8;
        let (offset, gain) = if full { (0, 256) } else { (16, 298) };
        let (rv, gu, gv, bu) = match (matrix, full) {
            (4 | 5, true) => (377, 42, 146, 482),
            (4 | 5, false) => (430, 48, 167, 548),
            (2, true) => (359, 88, 183, 454),
            (2, false) => (409, 100, 208, 516),
            (0, true) if h < 720 => (359, 88, 183, 454),
            (0, false) if h < 720 => (409, 100, 208, 516),
            (_, true) => (403, 48, 120, 475),
            (_, false) => (459, 55, 136, 541),
        };
        for (j, row) in img.data_mut().chunks_exact_mut(width * 4).enumerate() {
            let q = j * dh / height;
            for (i, pixel) in row.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                let p = i * dw / width;
                let (a, b) = match rotation {
                    90 => (q, h - 1 - p),
                    180 => (w - 1 - p, h - 1 - q),
                    270 => (w - 1 - q, p),
                    _ => (p, q),
                };
                let (sx, sy) = (x + a, y + b);
                let l = (y_plane[sy * stride + sx] as i32 - offset) * gain;
                let pos = (sy / 2) * stride + (sx & !1);
                let u = uv[pos] as i32 - 128;
                let v = uv[pos + 1] as i32 - 128;
                // Both the editor and the live Windows DIB read BGRA, like canvas::photo.
                pixel.copy_from_slice(&[
                    rgb(l + bu * u),
                    rgb(l - gu * u - gv * v),
                    rgb(l + rv * v),
                    255,
                ])
            }
        }
        Ok(img)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn video_primaries_match_the_windows_bitmap_order() {
        // Red, blue and cyan in NV12. Each sample covers a 2x2 block.
        let expected = [[0u8, 0, 255, 255], [255, 0, 0, 255], [255, 255, 0, 255]];
        for (matrix, full, [r, b, c], [ru, rv, bu, bv, cu, cv]) in [
            (2, false, [81, 41, 170], [90, 240, 240, 110, 166, 16]), // BT.601
            (1, false, [63, 32, 188], [102, 240, 240, 118, 154, 16]), // BT.709
            (1, true, [54, 18, 201], [99, 255, 255, 116, 157, 0]),
        ] {
            let frame = Frame {
                pitch: 6,
                rows: 2,
                w: 6,
                h: 2,
                matrix,
                full,
                ..Frame::default()
            };
            let bars = [r, r, b, b, c, c, r, r, b, b, c, c, ru, rv, bu, bv, cu, cv];
            let image = frame.scale(&bars).unwrap();
            for (i, bgra) in image.data().as_chunks::<4>().0.iter().enumerate() {
                // Quantized YUV coefficients can shift a channel by a level or two.
                let want = expected[i / 2 % 3];
                assert!(
                    bgra.iter().zip(want).all(|(x, y)| x.abs_diff(y) <= 2),
                    "{matrix} {full}: {bgra:?} vs {want:?}"
                );
                assert_eq!(bgra[3], 255);
            }
        }
    }

    #[test]
    fn nv12_respects_padding_and_rejects_short_buffers() {
        let bytes = [16, 235, 0, 0, 235, 16, 0, 0, 128, 128, 0, 0];
        let layout = Frame {
            pitch: 4,
            rows: 2,
            w: 2,
            h: 2,
            ..Frame::default()
        };
        let img = layout.scale(&bytes).unwrap();
        assert_eq!(&img.data()[..8], &[0, 0, 0, 255, 255, 255, 255, 255]);
        assert!(layout.scale(&bytes[..10]).is_err());
        assert!(Frame { pitch: 1, ..layout }.scale(&bytes).is_err());
        assert!(Frame { x: 3, ..layout }.scale(&bytes).is_err());
        let rotated = Frame {
            rotation: 90,
            ..layout
        }
        .scale(&bytes)
        .unwrap();
        assert_eq!(&rotated.data()[..8], &[255, 255, 255, 255, 0, 0, 0, 255]);
        let padded = [16, 235, 235, 16, 0, 0, 0, 0, 128, 128, 0, 0];
        let cropped = Frame {
            pitch: 2,
            rows: 4,
            ..layout
        }
        .scale(&padded)
        .unwrap();
        assert_eq!(img.data(), cropped.data());
    }
    #[test]
    fn odd_video_apertures_need_even_nv12_storage() {
        for (w, h) in [(1440, 931), (1287, 902), (321, 241)] {
            assert_eq!(checked_size((w as u64) << 32 | h as u64), Ok((w, h)));
        }
        for (w, h) in [(1, 3), (5, 0), (8193, 2), (4097, 2305)] {
            assert_eq!(checked_size((w as u64) << 32 | h as u64), Err("size"));
        }
        let layout = Frame {
            pitch: 4,
            rows: 4,
            w: 3,
            h: 3,
            ..Frame::default()
        };
        let mut data = [128; 24];
        data[10] = 235;
        let image = layout.scale(&data).unwrap();
        assert_eq!((image.width(), image.height()), (3, 3));
        assert_eq!(&image.data()[32..], &[255; 4]);
        assert!(layout.scale(&data[..23]).is_err());
        assert!(Frame { pitch: 3, ..layout }.scale(&data).is_err());
        assert!(Frame { rows: 3, ..layout }.scale(&data).is_err());
    }

    #[test]
    fn live_clock_recovers_from_sleep_without_fast_forward() {
        let mut t = Some((0, Instant::now() - Duration::from_secs(30)));
        assert_eq!(
            timing(&mut t, 1_000_000, 1., false).1,
            Duration::from_millis(100)
        );
        assert!(timing(&mut t, 1_000_000, 1., true).1.is_zero());
        assert_eq!(
            timing(&mut t, 1_500_000, 1., true).1,
            Duration::from_millis(50)
        );
    }
    #[test]
    fn high_rate_or_unknown_streams_keep_decoder_parallelism() {
        let uhd = (3840, 2160);
        assert!(high_rate(uhd, 60_000u64 << 32 | 1001));
        assert!(!high_rate(uhd, 25u64 << 32 | 1));
        assert!(short_queue(uhd, 30_000u64 << 32 | 1001));
        assert!(short_queue(uhd, 30u64 << 32 | 1));
        assert!(!short_queue(uhd, 60_000u64 << 32 | 1001));
        assert!(short_queue((1080, 1920), 60u64 << 32 | 1));
        for invalid in [0, 1, 30u64 << 32] {
            assert!(!high_rate(uhd, invalid));
            assert!(!short_queue(uhd, invalid))
        }
    }
    #[test]
    #[ignore = "requires a local motion fixture and the corresponding Windows codec"]
    fn real_decoder() {
        let path = std::env::var_os("COSKIN_MOVIE").unwrap();
        let t = crate::theme::Theme::from_file(std::path::Path::new(&path)).unwrap();
        let mut frames = Vec::new();
        let start = Instant::now();
        play(
            &t.source.unwrap(),
            std::env::var("COSKIN_RATE").map_or(1.0, |s| s.parse::<f64>().unwrap().clamp(0.1, 4.0)),
            false,
            || start.elapsed().as_secs() < 8,
            |p| {
                use sha2::{Digest, Sha256};
                if frames.is_empty() {
                    println!(
                        "first frame {:?} {}x{}",
                        start.elapsed(),
                        p.width(),
                        p.height()
                    );
                    println!("first pixels {:x}", Sha256::digest(p.data()));
                }
                frames.push(Sha256::digest(p.data()));
            },
        )
        .unwrap();
        let changed = frames.windows(2).filter(|v| v[0] != v[1]).count();
        println!(
            "frames={} changed={} elapsed={:?}",
            frames.len(),
            changed,
            start.elapsed()
        );
        assert!(changed >= 2);
        if let Some(count) = std::env::var_os("COSKIN_MIN_FRAMES") {
            assert!(frames.len() >= count.to_str().unwrap().parse::<usize>().unwrap())
        }
    }
}
