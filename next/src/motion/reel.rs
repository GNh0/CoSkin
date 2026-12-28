//! Lossless in-memory rewind for short UHD backgrounds. Store only scheduled
//! scaled frames, never the original video. Discard incomplete loops.
use super::{Duration, Instant, Pixmap, Result, wait_until};
use flate2::{Compression, read::DeflateDecoder, write::DeflateEncoder};
use std::io::{Read, Write};
use windows::Win32::{
    Media::MediaFoundation::*, System::Com::StructuredStorage::PropVariantToUInt64,
};
const MAX: usize = 80 * 1024 * 1024;
const LIMIT: Duration = Duration::from_secs(18);

pub(super) fn boundary(due: Duration) -> Duration {
    Duration::from_millis((due.as_millis() as u64 / 50 + 1) * 50)
}
pub(super) fn short(reader: &IMFSourceReader, speed: f64) -> bool {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut mem = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    unsafe {
        if GlobalMemoryStatusEx(&mut mem) == 0 || mem.ullAvailPhys < 1024 * 1024 * 1024 {
            return false;
        }
        let Ok(v) =
            reader.GetPresentationAttribute(MF_SOURCE_READER_MEDIASOURCE.0 as u32, &MF_PD_DURATION)
        else {
            return false;
        };
        PropVariantToUInt64(&v).is_ok_and(|ticks| {
            ticks > 0 && (ticks as f64) <= LIMIT.as_secs_f64() * 10_000_000. * speed
        })
    }
}

#[derive(Default)]
pub(super) struct Reel {
    packets: Vec<(Duration, Box<[u8]>)>,
    last: Option<Pixmap>,
    total: usize,
    planes: Vec<u8>,
}

impl Reel {
    pub fn add(&mut self, img: Pixmap, due: Duration) -> bool {
        if due > LIMIT
            || self.packets.len() >= 360
            || self.packets.last().is_some_and(|(d, _)| *d >= due)
        {
            return false;
        }
        if self
            .last
            .as_ref()
            .is_some_and(|l| l.width() != img.width() || l.height() != img.height())
        {
            return false;
        }
        if self.last.is_none() {
            self.last = Pixmap::new(img.width(), img.height());
        }
        let Some(last) = &mut self.last else {
            return false;
        };
        // The input is opaque BGRA. Predict each channel from the last frame
        // and encode B and R relative to G, all modulo 256 and reversible.
        let pixels = img.data().len() / 4;
        self.planes.resize(pixels * 3, 0);
        let (green, channels) = self.planes.split_at_mut(pixels);
        let (blue, red) = channels.split_at_mut(pixels);
        for (i, (v, p)) in img
            .data()
            .as_chunks::<4>()
            .0
            .iter()
            .zip(last.data().as_chunks::<4>().0)
            .enumerate()
        {
            if v[3] != 255 {
                return false;
            }
            let g = v[1].wrapping_sub(p[1]);
            green[i] = g;
            blue[i] = v[0].wrapping_sub(p[0]).wrapping_sub(g);
            red[i] = v[2].wrapping_sub(p[2]).wrapping_sub(g);
        }
        let mut enc = DeflateEncoder::new(Vec::with_capacity(120_000), Compression::fast());
        if enc.write_all(&self.planes).is_err() {
            return false;
        }
        let Ok(packet) = enc.finish() else {
            return false;
        };
        self.total += packet.len();
        if self.total > MAX {
            #[cfg(test)]
            println!("over budget {}", self.packets.len());
            return false;
        }
        self.packets.push((due, packet.into_boxed_slice()));
        self.last = Some(img);
        true
    }
    pub fn replay(
        self,
        end: Duration,
        running: impl Fn() -> bool,
        mut frame: impl FnMut(Pixmap),
    ) -> Result<()> {
        let mut img = self.last.ok_or("decode")?;
        let pixels = img.data().len() / 4;
        let mut scratch = self.planes;
        #[cfg(test)]
        println!(
            "loop cache {} frames, {} bytes",
            self.packets.len(),
            self.total
        );
        while running() {
            img.data_mut().fill(0);
            let mut clock = Instant::now();
            for (due, packet) in &self.packets {
                if !running() {
                    return Ok(());
                }
                let mut dec = DeflateDecoder::new(packet.as_ref());
                dec.read_exact(&mut scratch).map_err(|_| "decode")?;
                let (green, channels) = scratch.split_at(pixels);
                let (blue, red) = channels.split_at(pixels);
                for (i, p) in img.data_mut().as_chunks_mut::<4>().0.iter_mut().enumerate() {
                    p[0] = p[0].wrapping_add(green[i]).wrapping_add(blue[i]);
                    p[1] = p[1].wrapping_add(green[i]);
                    p[2] = p[2].wrapping_add(green[i]).wrapping_add(red[i]);
                    p[3] = 255;
                }
                if clock.elapsed().saturating_sub(*due) > Duration::from_millis(500) {
                    clock = Instant::now()
                        .checked_sub(*due)
                        .unwrap_or_else(Instant::now);
                }
                if !wait_until(clock, *due, &running) {
                    return Ok(());
                }
                frame(img.clone());
            }
            if !wait_until(clock, end.max(Duration::from_millis(50)), &running) {
                return Ok(());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    #[test]
    fn output_follows_media_timestamps_despite_first_pass_delay() {
        for fps in [25, 30, 60] {
            let mut next = Duration::ZERO;
            let mut frames = 0;
            for i in 0..fps {
                let due = Duration::from_micros(1_000_000 * i / fps);
                if due >= next {
                    next = boundary(due);
                    frames += 1;
                }
            }
            assert_eq!(frames, 20)
        }
    }
    #[test]
    fn loops_recover_every_bgra_byte_and_cancel() {
        let mut reel = Reel::default();
        let mut originals = Vec::new();
        for i in 0..4 {
            let mut image = Pixmap::new(17, 9).unwrap();
            for (j, p) in image
                .data_mut()
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .enumerate()
            {
                let v = (i * 157 + j * 63) as u8;
                *p = [v, 255 - v, v.rotate_left(3), 255]
            }
            assert!(reel.add(image.clone(), Duration::from_millis(i as u64)));
            originals.push(image);
        }
        let index = Cell::new(0usize);
        reel.replay(
            Duration::from_millis(4),
            || index.get() < 8,
            |img| {
                assert_eq!(img.data(), originals[index.get() % 4].data());
                index.set(index.get() + 1);
            },
        )
        .unwrap();
        assert_eq!(index.get(), 8)
    }
    #[test]
    fn incomplete_or_expensive_loops_stay_in_the_decoder() {
        let mut img = Pixmap::new(1, 1).unwrap();
        assert!(!Reel::default().add(img.clone(), Duration::ZERO));
        img.data_mut()[3] = 255;
        assert!(!Reel::default().add(img.clone(), LIMIT + Duration::from_secs(1)));
        let mut reel = Reel::default();
        assert!(reel.add(img.clone(), Duration::ZERO));
        assert!(!reel.add(img.clone(), Duration::ZERO));
        reel.total = MAX;
        assert!(!reel.add(img.clone(), Duration::from_millis(45)));
    }
}
