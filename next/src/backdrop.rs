//! Claude's Backdrop accepts vector scenes only. Trace the boundaries between
//! quantized colours rather than embedding an image, a link, or untrusted SVG.
use crate::theme::{Theme, flatten};
use image::{RgbImage, imageops::FilterType};
use std::fmt::Write;

type Rgb = [u8; 3];
const LIMIT: usize = 131_072;

fn distance(a: Rgb, b: Rgb) -> i32 {
    (0..3).map(|i| (a[i] as i32 - b[i] as i32).pow(2)).sum()
}

// Start at the most distant colours, then refine the centres by their areas.
fn palette(img: &RgbImage, count: usize) -> (Vec<Rgb>, Vec<u8>) {
    let mut colors = vec![img.get_pixel(0, 0).0];
    let mut nearest = vec![i32::MAX; img.len() / 3];
    while colors.len() < count {
        let last = colors[colors.len() - 1];
        let mut far = (0, last);
        for (p, d) in img.pixels().zip(&mut nearest) {
            *d = (*d).min(distance(p.0, last));
            if *d > far.0 {
                far = (*d, p.0)
            }
        }
        if far.0 < 100 {
            break;
        }
        colors.push(far.1);
    }
    let mut cells = vec![0; nearest.len()];
    for _ in 0..3 {
        let mut bins = vec![[0u32; 4]; colors.len()];
        for (cell, p) in cells.iter_mut().zip(img.pixels()) {
            let i = (0..colors.len())
                .min_by_key(|&k| distance(p.0, colors[k]))
                .unwrap_or(0);
            *cell = i as u8 + 1;
            for (v, c) in bins[i].iter_mut().zip(p.0) {
                *v += u32::from(c)
            }
            bins[i][3] += 1;
        }
        for (color, sum) in colors.iter_mut().zip(bins) {
            if sum[3] > 0 {
                *color = [0, 1, 2].map(|j| (sum[j] / sum[3]) as u8);
            }
        }
    }
    (colors, cells)
}

fn trace(img: &RgbImage, count: usize) -> String {
    let (colors, cells) = palette(img, count);
    let (w, h) = (img.width() as usize, img.height() as usize);
    let stride = w + 1;
    // Each edge has a direction, with the region it belongs to on the right.
    // Shared edges are traversed once for each side. Zero means no edge.
    let mut edges = vec![[0u8; 4]; stride * (h + 1)];
    for (i, &c) in cells.iter().enumerate() {
        let (x, y) = (i % w, i / w);
        let v = y * stride + x;
        if y == 0 || cells[i - w] != c {
            edges[v][0] = c
        }
        if x + 1 == w || cells[i + 1] != c {
            edges[v + 1][1] = c
        }
        if y + 1 == h || cells[i + w] != c {
            edges[v + stride + 1][2] = c
        }
        if x == 0 || cells[i - 1] != c {
            edges[v + stride][3] = c
        }
    }
    let mut paths = vec![String::new(); colors.len()];
    let mut points = Vec::<[i32; 2]>::new();
    for start in 0..edges.len() {
        for dir in 0..4 {
            let c = edges[start][dir];
            if c == 0 {
                continue;
            }
            let path = &mut paths[usize::from(c - 1)];
            let (mut v, mut d) = (start, dir);
            points.clear();
            loop {
                edges[v][d] = 0;
                let next = match d {
                    0 => v + 1,
                    1 => v + stride,
                    2 => v - 1,
                    _ => v - stride,
                };
                // Join edge midpoints to soften steps. Doubled coordinates
                // keep these half-pixels exact without decimal strings.
                let p = [
                    (v % stride + next % stride) as i32,
                    (v / stride + next / stride) as i32,
                ];
                if let [.., a, b] = points.as_slice()
                    && (b[0] - a[0]) * (p[1] - b[1]) == (b[1] - a[1]) * (p[0] - b[0])
                {
                    points.pop();
                }
                points.push(p);
                v = next;
                if v == start {
                    break;
                }
                let Some(turn) = [(d + 1) % 4, d, (d + 3) % 4]
                    .into_iter()
                    .find(|&k| edges[v][k] == c)
                else {
                    return String::new();
                };
                d = turn;
            }
            for (i, [x, y]) in points.iter().enumerate() {
                let _ = write!(path, "{}{x} {y}", if i == 0 { 'M' } else { ' ' });
            }
            path.push('Z');
        }
    }
    let mut out = format!(
        r#"<g transform="scale({})" stroke-width="0.9" stroke-linejoin="round" opacity="0.32">"#,
        800. / w as f32
    );
    for ([r, g, b], path) in colors.into_iter().zip(paths) {
        if !path.is_empty() {
            let _ = write!(
                out,
                r##"<path fill="#{r:02x}{g:02x}{b:02x}" stroke="#{r:02x}{g:02x}{b:02x}" fill-rule="evenodd" d="{path}"/>"##
            );
        }
    }
    out.push_str("</g>");
    out
}

pub fn scene(t: &Theme, edge: &str) -> String {
    let bg = &t.canvas;
    let mut out = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="wash" x2="1" y2="1"><stop stop-color="{edge}"/><stop offset=".56" stop-color="{bg}"/><stop offset="1" stop-color="{edge}"/></linearGradient></defs><rect width="1600" height="1000" fill="url(#wash)"/>"##
    );
    if let Some(img) = &t.photo {
        let (w, h) = (img.width(), img.height());
        let (cw, ch) = ((h * 8 / 5).clamp(1, w), (w * 5 / 8).clamp(1, h));
        let frame = img.crop_imm(
            ((w - cw) as f32 * t.anchor[0]) as u32,
            ((h - ch) as f32 * t.anchor[1]) as u32,
            cw,
            ch,
        );
        let sample = frame.resize_exact(320, 200, FilterType::Triangle);
        for (width, count) in [(320, 28), (224, 22), (144, 16), (96, 12), (64, 10), (48, 8)] {
            let scaled = sample.thumbnail_exact(width, width * 5 / 8);
            let layer = trace(&flatten(&scaled, bg), count);
            if !layer.is_empty() && layer.len() + out.len() + 6 <= LIMIT {
                out.push_str(&layer);
                break;
            }
        }
    }
    out.push_str("</svg>");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, Rgb};
    #[test]
    fn vector_scenes_are_bounded_even_for_noise_and_thin_sources() {
        let mut theme = Theme::palette("#161622", None, None);
        for (w, h) in [(1, 1), (15, 160), (1080, 3), (640, 400)] {
            let mut n = 41u32;
            let sample = RgbImage::from_fn(w, h, |_, _| {
                n = n.wrapping_mul(1664525).wrapping_add(1013904223);
                Rgb([(n >> 8) as u8, (n >> 16) as u8, (n >> 24) as u8])
            });
            theme.photo = Some(DynamicImage::ImageRgb8(sample));
            let svg = scene(&theme, "#20273b");
            assert!(svg.len() <= LIMIT && svg.contains("<path ") && svg.ends_with("</svg>"));
            for forbidden in ["<image", "data:", "href=", "<script"] {
                assert!(!svg.contains(forbidden))
            }
        }
    }
    #[test]
    fn traces_holes_and_diagonal_neighbours() {
        let img = RgbImage::from_fn(5, 5, |x, y| {
            if (x + y) % 2 == 0 {
                Rgb([0, 0, 0])
            } else {
                Rgb([255, 255, 255])
            }
        });
        let paths = trace(&img, 8);
        assert_eq!(paths.matches('Z').count(), 25);
    }
}
