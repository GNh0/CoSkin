//! Our own non-activating, click-through window. We never paint into, move,
//! capture or send input to a target. Keep it directly above that window in
//! the ordinary Z order and hide it whenever this cannot be established.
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
}
impl Buffer {
    fn new(w: i32, h: i32) -> Result<Self> {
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
            let bitmap = CreateDIBSection(
                dc,
                &format(w, h),
                DIB_RGB_COLORS,
                &mut null_mut(),
                null_mut(),
                0,
            );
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
            Ok(Self {
                dc,
                bitmap,
                old,
                size: SIZE { cx: w, cy: h },
            })
        }
    }
    fn paint(&self, frame: &Pixmap, anchor: [f32; 2]) -> Result<()> {
        let (w, h) = (frame.width() as i32, frame.height() as i32);
        let SIZE { cx, cy } = self.size;
        let [x, y, width, height] = crop([w, h], [cx, cy], anchor);
        let n = unsafe {
            StretchDIBits(
                self.dc,
                0,
                0,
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
        if n <= 0 { Err("surface") } else { Ok(()) }
    }
}
// Blend over the text as well, using the same crop and opacity as the window.
pub fn preview(
    dc: HDC,
    area: [f32; 4],
    scale: f32,
    picture: &Pixmap,
    anchor: [f32; 2],
    strength: u8,
) {
    let [x, y, w, h] = area.map(|p| (p * scale).round() as i32);
    let Ok(buffer) = Buffer::new(w, h) else {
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
                blend(super::opacity(strength)),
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
struct Watch([HWINEVENTHOOK; 2]);
impl Watch {
    fn new(target: Target) -> Self {
        unsafe extern "system" fn changed(
            _: HWINEVENTHOOK,
            _: u32,
            _: HWND,
            _: i32,
            _: i32,
            _: u32,
            _: u32,
        ) {
        }
        unsafe {
            Self(
                [EVENT_OBJECT_LOCATIONCHANGE, EVENT_SYSTEM_FOREGROUND].map(|kind| {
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
    bounds: Option<[i32; 4]>,
    pub visible: bool,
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
                bounds: None,
                visible: false,
                retry_at: std::time::Instant::now(),
            })
        }
    }
    pub fn available(&self, [_, _, w, h]: [i32; 4]) -> bool {
        self.retry_at <= std::time::Instant::now()
            && i64::from(w) * i64::from(h) <= 10_000_000
            && unsafe { GetWindowLongW(self.target.hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST == 0 }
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
            if self.bounds != Some(rect) || fresh {
                if self
                    .buffer
                    .as_ref()
                    .is_none_or(|b| b.size.cx != w || b.size.cy != h)
                {
                    self.buffer = None;
                    self.buffer = Some(Buffer::new(w, h)?);
                }
                let b = self.buffer.as_ref().ok_or("surface")?;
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
        let b = Buffer::new(10, 10).unwrap();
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
        let b = Buffer::new(10, 10).unwrap();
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
            let b = Buffer::new(d, d).unwrap();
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
}
