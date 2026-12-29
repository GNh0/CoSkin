//! Pure layout rules. All bounds are in physical client pixels.
use super::{Area, Clip, Rect};
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Role {
    Main,
    Side,
    Bar,
    Group,
    Text,
    Content,
    Popup,
}
pub(super) fn role(s: &str) -> Role {
    match s {
        "main" => Role::Main,
        "complementary" => Role::Side,
        "toolbar" => Role::Bar,
        "dialog" | "alertdialog" | "menu" | "listbox" => Role::Popup,
        "document" | "application" | "region" | "group" | "generic" | "presentation" | "none" => {
            Role::Group
        }
        _ => Role::Content,
    }
}
pub(super) fn intersect(a: Rect, b: Rect) -> Option<Rect> {
    let r = [
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ];
    (r[2] > r[0] && r[3] > r[1]).then_some(r)
}

pub(super) fn resolve(
    area: Area,
    [width, height]: [i32; 2],
    nodes: &[(Role, Rect)],
) -> Option<Clip> {
    let client = [0, 0, width, height];
    if area == Area::Reading {
        // Empty Chromium documents can precede the first real layout.
        // Never show the high-strength background on an unverified page.
        // Wait for more than a header or a sidebar. A custom-drawn canvas
        // with no real text geometry is not evidence of an empty page.
        let mut text = false;
        let mut controls = Vec::new();
        for &(kind, rect) in nodes {
            // A listbox may be the permanent project tree (Orca). Lower
            // the strength behind it or a dialog, leaving other areas intact.
            if matches!(kind, Role::Content | Role::Text | Role::Popup)
                && let Some([x, y, r, b]) = intersect(client, rect)
                && r - x >= 3
                && b - y >= 3
            {
                text |= kind == Role::Text
                    && r - x >= 10
                    && y > height / 10
                    && b < height * 97 / 100
                    && x + r > width * 2 / 3
                    && x + r < width * 5 / 3;
                controls.push([x, y, r, b]);
            }
        }
        controls.sort_unstable();
        controls.dedup();
        if !text || !(3..=4096).contains(&controls.len()) {
            return None;
        }
        return Some(Clip {
            rect: client,
            holes: controls,
            soft: true,
        });
    }
    let mut mains = nodes
        .iter()
        .filter(|(role, _)| *role == Role::Main)
        .map(|v| v.1);
    let main = mains.next()?;
    let [l, t, r, b] = main;
    let (w, h) = (r - l, b - t);
    if mains.any(|v| v != main)
        || w < 300
        || h < height / 2
        || nodes.iter().any(|(k, _)| *k == Role::Popup)
    {
        return None;
    }
    if area == Area::Sidebar {
        let mut sides = nodes.iter().filter(|(k, [x, y, e, z])| {
            *k == Role::Side
                && *x < width / 12
                && (l - e).abs() <= 5
                && e - x >= 100
                && z - y >= height / 2
                && (t - y).abs() <= 8
        });
        let pane = sides.next()?.1;
        if sides.any(|v| v.1 != pane) {
            return None;
        }
        return Some(Clip {
            rect: pane,
            holes: vec![],
            soft: false,
        });
    }
    // Require a centered content column as well as a separate toolbar.
    // With a narrow/split view, no real gutter is safer than a guessed one.
    let mut top = None;
    let mut gutter = None;
    for &(k, [x, y, e, z]) in nodes {
        if k == Role::Bar
            && y >= t - 4
            && y < t + h / 5
            && z < t + h / 3
            && e - x >= w / 2
            && x >= l - 4
            && e <= r + 4
        {
            top = Some(top.unwrap_or(t).max(z));
        }
        if k == Role::Group
            && z - y >= h / 3
            && x >= l
            && e <= r
            && (x + e - l - r).abs() <= w / 22
            && e - x >= w / 4
            && e - x < w * 97 / 100
        {
            // A nearly centered column may still be offset by more than
            // the guard. Both strips must clear every observed column edge.
            gutter = Some(gutter.unwrap_or(w).min(x - l).min(r - e));
        }
    }
    let rect = intersect(client, [l + 4, top? + 4, r - 6, b - 4])?;
    let margin = gutter? - (w / 110).clamp(8, 30);
    if margin < 36 {
        return None;
    }
    let (a, d) = (l + margin, r - margin);
    // Use uninterrupted strips even while scrolling. A label extending
    // beyond the center or a floating timeline must not leave a patchwork
    // of rectangular holes in the photo.
    let mut spans = vec![(a, d)];
    for &(k, [x, y, e, z]) in nodes {
        if matches!(k, Role::Content | Role::Bar | Role::Side)
            && (x < a || e > d)
            && let Some([start, _, end, _]) = intersect(rect, [x - 6, y - 4, e + 6, z + 4])
        {
            spans.push((start, end))
        }
    }
    spans.sort_unstable();
    let mut left = (0, 0);
    let mut right = (0, 0);
    let mut cursor = rect[0];
    spans.push((rect[2], rect[2]));
    for (x, end) in spans {
        let best = if x <= a { &mut left } else { &mut right };
        if x - cursor > best.1 - best.0 {
            *best = (cursor, x)
        }
        cursor = cursor.max(end);
    }
    if left.1 - left.0 < 30 || right.1 - right.0 < 30 {
        return None;
    }
    Some(Clip {
        rect: [left.0, rect[1], right.1, rect[3]],
        holes: vec![[left.1, rect[1], right.0, rect[3]]],
        soft: false,
    })
}

// Check the *unclipped* bounds on every read. During rapid resizing the
// accessibility tree can be several layouts behind the client, even on retry.
pub(super) fn current_viewport([w, h]: [i32; 2], document: Rect) -> bool {
    document
        .into_iter()
        .zip([0, 0, w, h])
        .all(|(a, b)| a.abs_diff(b) <= 2)
}
