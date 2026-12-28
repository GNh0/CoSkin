//! Draw only our own client area. No timer, capture, or layer on another app.
use image::DynamicImage;
use std::{collections::HashMap, ptr::null_mut};
use tiny_skia::{
    Color, FillRule, FilterQuality, LineCap, Mask, Paint, PathBuilder, Pixmap, PixmapPaint, Rect,
    Stroke, Transform,
};
use windows_sys::Win32::{
    Foundation::{HWND, RECT},
    Graphics::Gdi::*,
};

pub type Box2 = [f32; 4];
pub fn contains([x, y, w, h]: Box2, [px, py]: [f32; 2]) -> bool {
    x <= px && px < x + w && y <= py && py < y + h
}
pub fn rgb(color: &str) -> u32 {
    u32::from_str_radix(color.trim_start_matches('#'), 16).unwrap_or_default()
}
pub fn bgr(n: u32) -> u32 {
    (n & 255) << 16 | n & 0xff00 | n >> 16
}
fn path([x, y, w, h]: Box2, r: f32) -> Option<tiny_skia::Path> {
    if w <= 0. || h <= 0. {
        return None;
    }
    if r == 0. {
        return Some(tiny_skia::PathBuilder::from_rect(Rect::from_xywh(
            x, y, w, h,
        )?));
    }
    let r = r.min(w / 2.).min(h / 2.);
    let a = x + w;
    let b = y + h;
    let mut p = PathBuilder::new();
    p.move_to(x + r, y);
    p.line_to(a - r, y);
    p.quad_to(a, y, a, y + r);
    p.line_to(a, b - r);
    p.quad_to(a, b, a - r, b);
    p.line_to(x + r, b);
    p.quad_to(x, b, x, b - r);
    p.line_to(x, y + r);
    p.quad_to(x, y, x + r, y);
    p.close();
    p.finish()
}
fn paint(color: u32, a: u8) -> Paint<'static> {
    let mut p = Paint::default();
    let [b, g, r, _] = color.to_le_bytes();
    // The DIB consumes BGRA, so swap red/blue at the input.
    p.set_color_rgba8(b, g, r, a);
    p
}
pub fn photo(image: &DynamicImage) -> Option<Pixmap> {
    let mut im = image.thumbnail(1120, 820).into_rgba8();
    let size = tiny_skia::IntSize::from_wh(im.width(), im.height())?;
    for pixel in im.pixels_mut() {
        pixel.0.swap(0, 2);
        let a = pixel[3] as u16;
        for c in &mut pixel.0[..3] {
            *c = (*c as u16 * a / 255) as u8
        }
    }
    Pixmap::from_vec(im.into_raw(), size)
}

struct Label {
    area: Box2,
    s: String,
    color: u32,
    size: i32,
    bold: bool,
    align: u32,
}
pub struct Canvas {
    surface: Pixmap,
    scale: f32,
    labels: Vec<Label>,
}
impl Canvas {
    pub fn create(w: u32, h: u32, scale: f32) -> Option<Self> {
        if w as u64 * h as u64 > 20_000_000 {
            return None;
        }
        let mut surface = Pixmap::new(w, h)?;
        surface.fill(Color::WHITE);
        Some(Self {
            surface,
            scale,
            labels: vec![],
        })
    }
    fn transform(&self) -> Transform {
        Transform::from_scale(self.scale, self.scale)
    }
    pub fn fill(&mut self, area: Box2, r: f32, color: u32, a: u8) {
        if let Some(p) = path(area, r) {
            let t = self.transform();
            self.surface
                .fill_path(&p, &paint(color, a), FillRule::Winding, t, None);
        }
    }
    pub fn stroke(&mut self, points: &[[f32; 2]], width: f32, color: u32) {
        let mut builder = PathBuilder::new();
        for (i, &[x, y]) in points.iter().enumerate() {
            if i == 0 {
                builder.move_to(x, y)
            } else {
                builder.line_to(x, y)
            }
        }
        if let Some(p) = builder.finish() {
            let brush = Stroke {
                width,
                line_cap: LineCap::Round,
                ..Default::default()
            };
            let t = self.transform();
            self.surface
                .stroke_path(&p, &paint(color, 255), &brush, t, None);
        }
    }
    pub fn cover(
        &mut self,
        [x, y, w, h]: Box2,
        img: &Pixmap,
        anchor: [f32; 2],
        layers: crate::edit::Layers,
        bg: u32,
    ) {
        let Some(shape) = path([x, y, w, h], 15.) else {
            return;
        };
        let Some(mut mask) = Mask::new(self.surface.width(), self.surface.height()) else {
            return;
        };
        mask.fill_path(&shape, FillRule::Winding, true, self.transform());
        let s = (w / img.width() as f32).max(h / img.height() as f32);
        let a = x + (w - s * img.width() as f32) * anchor[0];
        let b = y + (h - s * img.height() as f32) * anchor[1];
        let t = Transform::from_row(s, 0., 0., s, a, b).post_scale(self.scale, self.scale);
        self.surface.draw_pixmap(
            0,
            0,
            img.as_ref(),
            &PixmapPaint {
                opacity: layers.alpha(layers.media) as f32,
                quality: FilterQuality::Bilinear,
                ..Default::default()
            },
            t,
            Some(&mask),
        );
        let rail = (w * 0.2).round();
        for (x, w, opacity) in [
            (
                x,
                rail,
                if layers.media == 1 {
                    1.
                } else {
                    layers.alpha(2)
                },
            ),
            (
                x + rail,
                w - rail,
                if layers.media == 1 {
                    0.
                } else {
                    layers.alpha(1)
                },
            ),
        ] {
            if opacity > 0.
                && let Some(rect) = Rect::from_xywh(x, y, w, h)
            {
                self.surface.fill_rect(
                    rect,
                    &paint(bg, (255. * opacity).round() as u8),
                    self.transform(),
                    Some(&mask),
                );
            }
        }
    }
    pub fn text(&mut self, area: Box2, s: &str, color: u32, size: i32, bold: bool, align: u32) {
        // DrawTextW can still read the first WCHAR when cchText is zero.
        if s.is_empty() || area[2] <= 0. || area[3] <= 0. {
            return;
        }
        self.labels.push(Label {
            area,
            s: s.into(),
            color,
            size,
            bold,
            align,
        })
    }
    pub fn present(self, hwnd: HWND) {
        self.present_with(hwnd, |_| {})
    }
    pub fn present_with(self, hwnd: HWND, finish: impl FnOnce(HDC)) {
        let (w, h) = (self.surface.width(), self.surface.height());
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w as i32,
                biHeight: -(h as i32),
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut fonts = HashMap::new();
        // The only HWND accepted is the live window on this event thread.
        // All selected GDI objects are restored before the DC is released.
        unsafe {
            let target = GetDC(hwnd);
            if target.is_null() {
                return;
            }
            let dc = CreateCompatibleDC(target);
            let bitmap = CreateCompatibleBitmap(target, w as i32, h as i32);
            if !dc.is_null() && !bitmap.is_null() {
                let old = SelectObject(dc, bitmap);
                SetDIBitsToDevice(
                    dc,
                    0,
                    0,
                    w,
                    h,
                    0,
                    0,
                    0,
                    h,
                    self.surface.data().as_ptr().cast(),
                    &info,
                    DIB_RGB_COLORS,
                );
                SetBkMode(dc, TRANSPARENT as i32);
                let px = |v: f32| (v * self.scale).round() as i32;
                for l in self.labels {
                    let [x, y, width, height] = l.area;
                    let mut rect = RECT {
                        left: px(x),
                        top: px(y),
                        right: px(x + width),
                        bottom: px(y + height),
                    };
                    let hangul = !l.s.is_ascii();
                    let font = *fonts.entry((l.size, l.bold, hangul)).or_insert_with(|| {
                        CreateFontW(
                            -px(l.size as f32),
                            0,
                            0,
                            0,
                            if l.bold { 650 } else { 400 },
                            0,
                            0,
                            0,
                            DEFAULT_CHARSET as u32,
                            0,
                            0,
                            CLEARTYPE_QUALITY as u32,
                            0,
                            if hangul {
                                windows_sys::w!("Malgun Gothic")
                            } else {
                                windows_sys::w!("Segoe UI")
                            },
                        )
                    });
                    let previous = if font.is_null() {
                        null_mut()
                    } else {
                        SelectObject(dc, font)
                    };
                    SetTextColor(dc, bgr(l.color));
                    let wide: Vec<u16> = l.s.encode_utf16().chain(Some(0)).collect();
                    DrawTextW(
                        dc,
                        wide.as_ptr(),
                        (wide.len() - 1) as i32,
                        &mut rect,
                        l.align | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX | DT_END_ELLIPSIS,
                    );
                    if !previous.is_null() {
                        SelectObject(dc, previous);
                    }
                }
                finish(dc);
                BitBlt(target, 0, 0, w as i32, h as i32, dc, 0, 0, SRCCOPY);
                SelectObject(dc, old);
            }
            if !dc.is_null() {
                DeleteDC(dc);
            }
            if !bitmap.is_null() {
                DeleteObject(bitmap);
            }
            for font in fonts.into_values() {
                if !font.is_null() {
                    DeleteObject(font);
                }
            }
            ReleaseDC(hwnd, target);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn omitted_status_labels_never_reach_draw_text() {
        let mut canvas = Canvas::create(96, 40, 1.).unwrap();
        for (status, width) in [("", 80.), ("실행 중", 0.), ("추가됨", 72.)] {
            canvas.text([2., 2., width, 28.], status, 0, 13, false, DT_LEFT);
        }
        assert_eq!(canvas.labels.len(), 1);
        assert_eq!(canvas.labels[0].s, "추가됨");
    }
}
