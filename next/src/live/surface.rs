//! Our own non-activating, click-through window. We never paint into, move,
//! capture or send input to a target. Keep it directly above that window in
//! the ordinary Z order and hide it whenever this cannot be established.
use super::region::{Area, Clip, Survey, Tracker};
use crate::{target::Target, theme::Result};
use std::{ptr::null_mut, sync::OnceLock};
use tiny_skia::Pixmap;
use windows_sys::{
    Win32::{
        Foundation::*, Graphics::Gdi::*, System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::*,
    },
    w,
};

fn crop([w, h]: [i32; 2], [width, height]: [i32; 2], anchor: [f32; 2]) -> [i32; 4] {
    let scale = (w as f64 / width as f64).min(h as f64 / height as f64);
    let x = (width as f64 * scale).round().clamp(1., w as f64) as i32;
    let y = (height as f64 * scale).round().clamp(1., h as f64) as i32;
    let offset = |max: i32, a: f32| ((max as f32 * a.clamp(0., 1.)).round() as i32).clamp(0, max);
    [offset(w - x, anchor[0]), offset(h - y, anchor[1]), x, y]
}

fn format(w: i32, h: i32) -> BITMAPINFO {
    BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        },
        ..Default::default()
    }
}

// The compositor needs a premultiplied BGRA bitmap. canvas::photo and the
// NV12 converter both produce this order. Reuse the DC between frames.
struct Buffer {
    dc: HDC,
    bitmap: HBITMAP,
    old: HGDIOBJ,
    size: SIZE,
    view: [i32; 4],
    pixels: *mut [u8; 4],
    mask: Option<Vec<u8>>,
    fade: Option<(usize, usize, Vec<u16>)>,
}
impl Buffer {
    #[cfg(test)]
    fn new(w: i32, h: i32) -> Result<Self> {
        Self::clipped(w, h, None)
    }
    fn clipped(w: i32, h: i32, clip: Option<&Clip>) -> Result<Self> {
        if w <= 0 || h <= 0 || i64::from(w) * i64::from(h) > 10_000_000 {
            return Err("size");
        }
        unsafe {
            let dc = CreateCompatibleDC(null_mut());
            if dc.is_null() {
                return Err("surface");
            }
            if SetStretchBltMode(dc, COLORONCOLOR) == 0 {
                DeleteDC(dc);
                return Err("surface");
            }
            let mut bits = null_mut();
            let bitmap =
                CreateDIBSection(dc, &format(w, h), DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            if bitmap.is_null() {
                DeleteDC(dc);
                return Err("surface");
            }
            let old = SelectObject(dc, bitmap);
            if old.is_null() {
                DeleteObject(bitmap);
                DeleteDC(dc);
                return Err("surface");
            }
            let mut buffer = Self {
                pixels: bits.cast(),
                mask: None,
                fade: None,
                dc,
                bitmap,
                old,
                size: SIZE { cx: w, cy: h },
                view: clip.map_or([0, 0, w, h], |p| p.rect),
            };
            if let Some(plan) = clip {
                let [l, t, r, b] = plan.rect;
                if bits.is_null()
                    || l < 0
                    || t < 0
                    || r > w
                    || b > h
                    || IntersectClipRect(dc, l, t, r, b) <= 1
                {
                    return Err("surface");
                }
                // Unpainted pixels must remain premultiplied transparent black.
                bits.cast::<u32>().write_bytes(0, (w * h) as usize);
                if plan.soft {
                    buffer.mask = Some(super::reading::build(w as usize, h as usize, &plan.holes));
                    return Ok(buffer);
                }
                // Fade into the protected column, keeping the outer edge solid.
                if let &[[a, top, d, bottom]] = plan.holes.as_slice()
                    && top == t
                    && bottom == b
                    && l < a
                    && a < d
                    && d < r
                {
                    let n = (((a - l).min(r - d) as f32 * 0.38).round() as usize).min(96);
                    if n >= 2 {
                        let weights = (0..n)
                            .map(|i| {
                                let f = i as f32 / (n - 1) as f32;
                                (f * f * (3. - 2. * f) * 256.).round() as u16
                            })
                            .collect();
                        buffer.fade = Some((a as usize, d as usize, weights));
                    }
                }
                for &[a, b, c, d] in &plan.holes {
                    if ExcludeClipRect(dc, a, b, c, d) <= 1 {
                        return Err("surface");
                    }
                }
            }
            Ok(buffer)
        }
    }
    fn paint(&mut self, frame: &Pixmap, anchor: [f32; 2]) -> Result<()> {
        let (w, h) = (frame.width() as i32, frame.height() as i32);
        let [l, t, r, b] = self.view;
        let (cx, cy) = (r - l, b - t);
        let [x, y, width, height] = crop([w, h], [cx, cy], anchor);
        let n = unsafe {
            StretchDIBits(
                self.dc,
                l,
                t,
                cx,
                cy,
                x,
                0,
                width,
                height,
                // Slice the top-down source by whole rows. GDI's unscaled
                // copy path can otherwise restart at row zero for a bottom crop.
                frame.data()[y as usize * w as usize * 4..].as_ptr().cast(),
                &format(w, height),
                DIB_RGB_COLORS,
                SRCCOPY,
            )
        };
        if n <= 0 {
            return Err("surface");
        }
        if self.mask.is_some() || self.fade.is_some() {
            let stride = self.size.cx as usize;
            // This thread owns the top-down DIB. Synchronize GDI before
            // touching its bytes. Scale alpha and premultiplied RGB together.
            let pixels = unsafe {
                if GdiFlush() == 0 {
                    return Err("surface");
                }
                std::slice::from_raw_parts_mut(self.pixels, stride * self.size.cy as usize)
            };
            if let Some(mask) = &self.mask {
                super::reading::apply(pixels, mask);
                return Ok(());
            }
            let Some((a, d, weights)) = &self.fade else {
                return Ok(());
            };
            for row in pixels[t as usize * stride..b as usize * stride].chunks_exact_mut(stride) {
                for (i, &f) in weights.iter().enumerate() {
                    for p in [*a - 1 - i, *d + i] {
                        let v = &mut row[p];
                        *v = v.map(|u| ((u16::from(u) * f) >> 8) as u8)
                    }
                }
            }
        }
        Ok(())
    }
}
// Illustrate the selected area using only the local preview.
pub fn preview(
    dc: HDC,
    area: [f32; 4],
    scale: f32,
    picture: &Pixmap,
    anchor: [f32; 2],
    strength: u8,
    mode: Area,
) {
    let [x, y, w, h] = area.map(|p| (p * scale).round() as i32);
    let sample = match mode {
        Area::Window => None,
        Area::Reading => {
            let cy = h / 2;
            let px = |v: f32| (scale * v).round() as i32;
            Some(Clip {
                rect: [0, 0, w, h],
                soft: true,
                holes: vec![
                    [px(14.), px(17.), px(33.), px(34.)],
                    [px(14.), px(58.), w / 5 - px(14.), px(120.)],
                    [
                        w * 3 / 5 - px(33.),
                        cy - px(60.),
                        w * 3 / 5 + px(33.),
                        cy - px(36.),
                    ],
                    [w * 27 / 100, cy - px(20.), w * 93 / 100, cy + px(66.)],
                ],
            })
        }
        Area::Sidebar => Some(Clip {
            soft: false,
            rect: [0, 0, w / 5, h],
            holes: vec![],
        }),
        Area::Margins => Some(Clip {
            soft: false,
            rect: [w / 5, 0, w, h],
            holes: vec![[w * 36 / 100, 0, w * 84 / 100, h]],
        }),
    };
    let Ok(mut buffer) = Buffer::clipped(w, h, sample.as_ref()) else {
        return;
    };
    if buffer.paint(picture, anchor).is_err() {
        return;
    }
    unsafe {
        let r = (30. * scale).round() as i32;
        let clip = CreateRoundRectRgn(x, y, x + w + 1, y + h + 1, r, r);
        if !clip.is_null() {
            SelectClipRgn(dc, clip);
            GdiAlphaBlend(
                dc,
                x,
                y,
                w,
                h,
                buffer.dc,
                0,
                0,
                w,
                h,
                blend(super::opacity(strength, mode)),
            );
            SelectClipRgn(dc, null_mut());
            DeleteObject(clip);
        }
    }
}
fn blend(alpha: u8) -> BLENDFUNCTION {
    BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: alpha,
        AlphaFormat: AC_SRC_ALPHA as u8,
    }
}
impl Drop for Buffer {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.old);
            DeleteObject(self.bitmap);
            DeleteDC(self.dc);
        }
    }
}

const CLASS: *const u16 = w!("CoSkin.WindowTheme");
// Accessibility notifications are queued on our own UI thread and just
// wake its wait. No DLL, callbacks in another process or element data.
use windows_sys::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent};
thread_local! {
    static CHANGED:std::cell::Cell<Option<std::time::Instant>>=const {std::cell::Cell::new(None)};
}
pub(super) fn last_change() -> Option<std::time::Instant> {
    CHANGED.get()
}
struct Watch([HWINEVENTHOOK; 3]);
impl Watch {
    fn new(target: Target) -> Self {
        unsafe extern "system" fn changed(
            _: HWINEVENTHOOK,
            event: u32,
            _: HWND,
            object: i32,
            _: i32,
            _: u32,
            _: u32,
        ) {
            if event != EVENT_OBJECT_LOCATIONCHANGE || object != OBJID_WINDOW {
                CHANGED.set(Some(std::time::Instant::now()));
            }
        }
        unsafe {
            Self(
                [
                    EVENT_OBJECT_LOCATIONCHANGE,
                    EVENT_OBJECT_REORDER,
                    EVENT_SYSTEM_FOREGROUND,
                ]
                .map(|kind| {
                    SetWinEventHook(
                        kind,
                        kind,
                        null_mut(),
                        Some(changed),
                        target.pid,
                        GetWindowThreadProcessId(target.hwnd, null_mut()),
                        WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                    )
                }),
            )
        }
    }
}
impl Drop for Watch {
    fn drop(&mut self) {
        unsafe {
            for hook in self.0 {
                if !hook.is_null() {
                    UnhookWinEvent(hook);
                }
            }
        }
    }
}
pub struct Layer {
    _watch: Watch,
    pub target: Target,
    hwnd: HWND,
    buffer: Option<Buffer>,
    tracker: Option<Tracker>,
    clip: Option<Clip>,
    bounds: Option<[i32; 4]>,
    pub visible: bool,
    last_alpha: u8,
    retry_at: std::time::Instant,
}
impl Layer {
    pub fn create(target: Target) -> Result<Self> {
        static CLASS_OK: OnceLock<bool> = OnceLock::new();
        unsafe {
            let module = GetModuleHandleW(null_mut());
            if !CLASS_OK.get_or_init(|| {
                RegisterClassW(&WNDCLASSW {
                    hInstance: module,
                    lpszClassName: CLASS,
                    lpfnWndProc: Some(DefWindowProcW),
                    ..Default::default()
                }) != 0
            }) {
                return Err("window");
            }
            let hwnd = CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT,
                CLASS,
                w!("CoSkin"),
                WS_POPUP,
                0,
                0,
                0,
                0,
                null_mut(),
                null_mut(),
                module,
                null_mut(),
            );
            if hwnd.is_null() {
                return Err("window");
            }
            Ok(Self {
                _watch: Watch::new(target),
                target,
                hwnd,
                buffer: None,
                tracker: None,
                clip: None,
                bounds: None,
                visible: false,
                last_alpha: 0,
                retry_at: std::time::Instant::now(),
            })
        }
    }
    pub fn available(&self, [_, _, w, h]: [i32; 4]) -> bool {
        self.retry_at <= std::time::Instant::now()
            && i64::from(w) * i64::from(h) <= 10_000_000
            && unsafe { GetWindowLongW(self.target.hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST == 0 }
    }
    pub fn reset(&mut self) {
        self.tracker = None;
        self.hide()
    }
    pub fn select(&mut self, survey: Option<&Survey>, rect: [i32; 4], mode: Area) -> bool {
        let plan = if mode == Area::Window {
            self.tracker = None;
            None
        } else {
            let Some(clip) = survey.and_then(|s| {
                self.tracker
                    .get_or_insert_default()
                    .find(s, self.target, rect, mode)
            }) else {
                return false;
            };
            Some(clip)
        };
        if self.clip.as_ref() != plan {
            #[cfg(test)]
            println!("region {:?} {:?}", mode, plan);
            self.clip = plan.cloned();
            self.buffer = None;
            self.bounds = None;
        }
        true
    }
    pub fn defer(&mut self) {
        self.hide();
        self.retry_at = std::time::Instant::now() + std::time::Duration::from_millis(950);
    }
    pub fn hide(&mut self) {
        if self.visible {
            unsafe {
                ShowWindow(self.hwnd, SW_HIDE);
            }
            self.visible = false;
        }
        self.bounds = None;
        self.buffer = None
    }
    #[cfg(test)]
    pub fn verified(&self) -> bool {
        let mut r = RECT::default();
        unsafe {
            self.visible
                && self.adjacent()
                && IsWindowVisible(self.hwnd) != 0
                && GetWindowRect(self.hwnd, &mut r) != 0
                && self.target.geometry()
                    == Some([r.left, r.top, r.right - r.left, r.bottom - r.top])
        }
    }
    fn adjacent(&self) -> bool {
        unsafe {
            GetWindow(self.hwnd, GW_HWNDNEXT) == self.target.hwnd
                && GetWindowLongW(self.hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST == 0
        }
    }
    pub fn sync(
        &mut self,
        rect: [i32; 4],
        frame: &Pixmap,
        anchor: [f32; 2],
        alpha: u8,
        fresh: bool,
    ) -> Result<()> {
        let [x, y, w, h] = rect;
        let dst = self.target.hwnd;
        let mut pid = 0;
        unsafe {
            if GetWindowThreadProcessId(dst, &mut pid) == 0
                || pid != self.target.pid
                || GetWindowLongW(dst, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST != 0
                || IsWindow(self.hwnd) == 0
            {
                self.hide();
                return Ok(());
            }
            if self.visible && (!self.adjacent() || IsWindowVisible(self.hwnd) == 0) {
                ShowWindow(self.hwnd, SW_HIDE);
                self.visible = false;
            }
            if !self.visible && Target::lookup(dst) != Some(self.target) {
                return Ok(());
            }
            let alpha = self.tracker.as_ref().map_or(alpha, |t| t.strength(alpha));
            if self.bounds != Some(rect) || fresh || self.last_alpha != alpha {
                if self
                    .buffer
                    .as_ref()
                    .is_none_or(|b| b.size.cx != w || b.size.cy != h)
                {
                    self.buffer = None;
                    self.buffer = Some(Buffer::clipped(w, h, self.clip.as_ref())?);
                }
                let b = self.buffer.as_mut().ok_or("surface")?;
                if fresh || self.bounds.is_none_or(|r| r[2..] != rect[2..]) {
                    b.paint(frame, anchor)?;
                }
                let blend = blend(alpha);
                if UpdateLayeredWindow(
                    self.hwnd,
                    null_mut(),
                    &POINT { x, y },
                    &b.size,
                    b.dc,
                    &POINT::default(),
                    0,
                    &blend,
                    ULW_ALPHA,
                ) == 0
                {
                    return Err("surface");
                }
                self.bounds = Some(rect);
                self.last_alpha = alpha;
            }
            if !self.visible {
                // Stay below all windows that were above the application.
                let prev = GetWindow(dst, GW_HWNDPREV);
                let after = if prev.is_null()
                    || GetWindowLongW(prev, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST != 0
                {
                    HWND_TOP
                } else {
                    prev
                };
                if self.target.geometry() != Some(rect) {
                    return Ok(());
                }
                let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER;
                if SetWindowPos(self.hwnd, after, 0, 0, 0, 0, flags) == 0 || !self.adjacent() {
                    return Ok(());
                }
                self.visible = SetWindowPos(
                    self.hwnd,
                    null_mut(),
                    0,
                    0,
                    0,
                    0,
                    flags | SWP_NOZORDER | SWP_SHOWWINDOW,
                ) != 0;
                if !self.adjacent() {
                    self.hide()
                }
            }
        }
        Ok(())
    }
}
impl Drop for Layer {
    fn drop(&mut self) {
        unsafe {
            DestroyWindow(self.hwnd);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shrinking_never_combines_colours_by_bitwise_and() {
        let mut frame = Pixmap::new(20, 20).unwrap();
        for (i, pixel) in frame
            .data_mut()
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .enumerate()
        {
            let red = if i % 2 == 0 { 0x55 } else { 0xaa };
            pixel.copy_from_slice(&[0, 0, red, 255]);
        }
        let mut b = Buffer::new(10, 10).unwrap();
        b.paint(&frame, [0.5, 0.5]).unwrap();
        assert!(matches!(unsafe { GetPixel(b.dc, 5, 5) }, 0x55 | 0xaa));
    }
    #[test]
    fn top_down_pixels_match_selected_anchor() {
        let mut image = Pixmap::new(10, 30).unwrap();
        for (y, row) in image
            .data_mut()
            .as_chunks_mut::<40>()
            .0
            .iter_mut()
            .enumerate()
        {
            for p in row.as_chunks_mut::<4>().0 {
                p.copy_from_slice(&[8, 15, y as u8, 255])
            }
        }
        let mut b = Buffer::new(10, 10).unwrap();
        for (a, red) in [(0., 0), (0.5, 10), (1., 20)] {
            b.paint(&image, [0.5, a]).unwrap();
            assert_eq!(unsafe { GetPixel(b.dc, 0, 0) }, 8 << 16 | 15 << 8 | red);
        }
    }
    #[test]
    fn left_and_right_edges_survive_scaling() {
        let mut image = Pixmap::new(30, 10).unwrap();
        for row in image.data_mut().as_chunks_mut::<120>().0 {
            for (x, p) in row.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                p.copy_from_slice(&[8, 15, x as u8, 255])
            }
        }
        for d in [10, 20] {
            let mut b = Buffer::new(d, d).unwrap();
            for (a, red) in [(0., 0), (0.5, 10), (1., 20)] {
                b.paint(&image, [a, 0.5]).unwrap();
                assert_eq!(unsafe { GetPixel(b.dc, 0, 0) }, 8 << 16 | 15 << 8 | red);
            }
        }
    }
    #[test]
    fn cover_keeps_anchor_inside_odd_and_thin_images() {
        assert_eq!(crop([800, 400], [300, 300], [0.5, 0.5]), [200, 0, 400, 400]);
        assert_eq!(crop([400, 800], [300, 300], [0., 1.]), [0, 400, 400, 400]);
        for shape in [[1, 57], [127, 1], [319, 147], [2160, 3840]] {
            for size in [[420, 1100], [3270, 280], [830, 674]] {
                for k in [0., 0.5, 1.] {
                    let [x, y, w, h] = crop(shape, size, [k; 2]);
                    assert!(
                        x >= 0
                            && y >= 0
                            && w > 0
                            && h > 0
                            && x + w <= shape[0]
                            && y + h <= shape[1]
                    )
                }
            }
        }
    }

    #[test]
    fn margin_falloff_is_symmetric_and_preserves_premultiplication() {
        let clip = Clip {
            soft: false,
            rect: [5, 0, 205, 8],
            holes: vec![[70, 0, 140, 8]],
        };
        let mut b = Buffer::clipped(210, 8, Some(&clip)).unwrap();
        let mut source = Pixmap::new(14, 15).unwrap();
        for pixel in source.data_mut().as_chunks_mut::<4>().0 {
            pixel.copy_from_slice(&[126, 64, 0, 128]);
        }
        for _ in 0..3 {
            b.paint(&source, [0.5, 0.5]).unwrap();
            let row = unsafe { std::slice::from_raw_parts(b.pixels, 210) };
            assert_eq!(row[5], [126, 64, 0, 128]);
            assert_eq!(row[204], row[5]);
            assert_eq!(row[69], [0; 4]);
            assert_eq!(row[140], [0; 4]);
            assert!(row[69..141].iter().all(|p| *p == [0; 4]));
            assert!(row[58][3] > 0 && row[58][3] < 128);
            for i in 5..70 {
                assert_eq!(row[i], row[209 - i]);
                assert!(row[i][0] <= row[i][3]);
                assert!(row[i + 1][3] <= row[i][3])
            }
        }
    }
    #[test]
    fn hidden_pixels_keep_zero_alpha_between_frames() {
        let plan = Clip {
            soft: false,
            rect: [1, 2, 20, 20],
            holes: vec![[6, 2, 16, 20], [1, 5, 4, 9]],
        };
        let mut b = Buffer::clipped(21, 22, Some(&plan)).unwrap();
        for size in [5, 19, 46] {
            let mut source = Pixmap::new(size, size).unwrap();
            source.data_mut().fill(255);
            b.paint(&source, [0.5, 0.5]).unwrap();
            let mut bitmap = BITMAP::default();
            let pixels = unsafe {
                assert_ne!(GdiFlush(), 0);
                assert_ne!(
                    GetObjectW(
                        b.bitmap,
                        size_of::<BITMAP>() as i32,
                        (&raw mut bitmap).cast()
                    ),
                    0
                );
                assert!(!bitmap.bmBits.is_null());
                std::slice::from_raw_parts(bitmap.bmBits.cast::<u32>(), 21 * 22)
            };
            for (i, &value) in pixels.iter().enumerate() {
                let (x, y) = (i % 21, i / 21);
                let inside = (1..20).contains(&x)
                    && (2..20).contains(&y)
                    && !(6..16).contains(&x)
                    && !(x < 4 && (5..9).contains(&y));
                assert_eq!(
                    value,
                    if inside { u32::MAX } else { 0 },
                    "at {x},{y} size={size}"
                );
            }
        }
    }
}
