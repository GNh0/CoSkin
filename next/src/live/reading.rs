//! Attenuate the photo around UI controls without sampling the target's pixels.
//! A coarse distance field is rebuilt only when control bounds change.
const CELL: usize = 4;

pub(super) fn build(width: usize, height: usize, controls: &[[i32; 4]]) -> Vec<u8> {
    // Four corner updates per rectangle keep overlapping panes linear in the
    // number of controls and the grid size. Callers bound the list to 4096.
    let stride = width.div_ceil(CELL) + 2;
    let len = stride * (height.div_ceil(CELL) + 2);
    let mut counts = vec![0i16; len];
    for &[l, t, r, b] in controls {
        let x = l.max(0) as usize / CELL;
        let y = t.max(0) as usize / CELL;
        let end = (r.max(0) as usize).min(width).div_ceil(CELL);
        let bottom = (b.max(0) as usize).min(height).div_ceil(CELL);
        if x >= end || y >= bottom {
            continue;
        }
        counts[y * stride + x] += 1;
        counts[y * stride + end] -= 1;
        counts[bottom * stride + x] -= 1;
        counts[bottom * stride + end] += 1;
    }
    let mut d = vec![255u8; len];
    let mut active = vec![0i16; stride];
    for (delta, row) in counts.chunks_exact(stride).zip(d.chunks_exact_mut(stride)) {
        let mut depth = 0;
        for ((edge, n), v) in delta.iter().zip(&mut active).zip(row) {
            *n += edge;
            depth += *n;
            if depth > 0 {
                *v = 0
            }
        }
    }
    // Approximate Euclidean distances with 3:4 orthogonal/diagonal steps.
    for i in 0..len {
        let x = i % stride;
        if x > 0 {
            d[i] = d[i].min(d[i - 1].saturating_add(3))
        }
        if i >= stride {
            d[i] = d[i].min(d[i - stride].saturating_add(3));
            if x > 0 {
                d[i] = d[i].min(d[i - stride - 1].saturating_add(4))
            }
            if x + 1 < stride {
                d[i] = d[i].min(d[i - stride + 1].saturating_add(4))
            }
        }
    }
    for i in (0..len).rev() {
        let x = i % stride;
        if x + 1 < stride {
            d[i] = d[i].min(d[i + 1].saturating_add(3))
        }
        if i + stride < len {
            d[i] = d[i].min(d[i + stride].saturating_add(3));
            if x > 0 {
                d[i] = d[i].min(d[i + stride - 1].saturating_add(4))
            }
            if x + 1 < stride {
                d[i] = d[i].min(d[i + stride + 1].saturating_add(4))
            }
        }
    }
    let radius = (width.min(height) / 6).clamp(48, 112) as f32;
    for v in &mut d {
        let f = ((f32::from(*v) / 3. - 1.) * CELL as f32 / radius).clamp(0., 1.);
        *v = (63. + 192. * f * f * (3. - 2. * f)).round() as u8;
    }
    // Interpolate once per layout. No feathering work or allocations on
    // consecutive video frames except scaling premultiplied BGRA by the map.
    let mut mask = Vec::with_capacity(width * height);
    let mut row = vec![0u16; stride];
    for y in 0..height {
        let line = (y / CELL) * stride;
        let weight = (y % CELL) as u16;
        for (x, cell) in row.iter_mut().enumerate() {
            *cell = u16::from(d[line + x]) * (CELL as u16 - weight)
                + u16::from(d[line + x + stride]) * weight
        }
        for pair in row.windows(2).take(width.div_ceil(CELL)) {
            for i in 0..CELL as u16 {
                let m = pair[0] * (CELL as u16 - i) + pair[1] * i;
                mask.push((m / (CELL * CELL) as u16) as u8);
            }
        }
        mask.truncate((y + 1) * width);
    }
    mask
}

pub(super) fn apply(pixels: &mut [[u8; 4]], mask: &[u8]) {
    debug_assert_eq!(pixels.len(), mask.len());
    const L: u32 = 0x00ff00ff;
    for (p, &k) in pixels.iter_mut().zip(mask) {
        let v = u32::from_ne_bytes(*p);
        let f = u32::from(k) + 1;
        *p = ((((v & L) * f) >> 8 & L) | (((v >> 8 & L) * f) & !L)).to_ne_bytes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn attenuates_controls_and_keeps_blank_areas_clear() {
        let (w, h) = (511, 289);
        let rect = [145, 126, 378, 208];
        let mask = build(w, h, &[rect, [170, 150, 315, 178]]);
        assert_eq!(mask, build(w, h, &[rect]));
        assert_eq!(mask.len(), w * h);
        for y in 126..208 {
            assert!(mask[y * w + 145..y * w + 378].iter().all(|v| *v == 63));
        }
        assert_eq!(mask[0], 255);
        let ramp = &mask[144 * w..144 * w + 146];
        assert!(ramp.windows(2).all(|p| p[0] >= p[1] && p[0] - p[1] < 18));
        let mut pixels = vec![[111, 218, 184, 238]; w * h];
        apply(&mut pixels, &mask);
        for (p, k) in pixels.iter().zip(mask) {
            assert_eq!(
                *p,
                [111u8, 218, 184, 238].map(|n| ((u16::from(n) * (u16::from(k) + 1)) >> 8) as u8)
            )
        }
    }

    #[test]
    fn narrow_panels_and_duplicate_rectangles_are_bounded() {
        for (w, h) in [(1, 1), (6, 11), (19, 7), (718, 603)] {
            let v = build(w, h, &vec![[-50, -5, w as i32, h as i32]; 4096]);
            assert!(v.iter().all(|&c| c == 63));
            assert_eq!(v.len(), w * h)
        }
    }
}
