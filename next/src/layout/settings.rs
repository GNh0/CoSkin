use super::*;
use crate::edit::{Effect, Slider};

pub fn header(c: &mut Canvas, s: &mut Studio, [x, y, w, _]: Box2, keep: bool) -> f32 {
    let t = s.active.clone();
    let mut top = y + 48.;
    for (i, text) in ["내보낼 앱", "세부 설정"].into_iter().enumerate() {
        let area = [x + 95. * i as f32, y, 88., 36.];
        let active = s.details == (i == 1);
        if active {
            c.fill([area[0] + 4., y + 36., 80., 2.5], 1., INDIGO, 255)
        } else {
            control(c, s, Action::Details, area);
        }
        c.text(
            area,
            text,
            if active { INDIGO } else { MUTED },
            16,
            true,
            DT_CENTER,
        )
    }
    let count = t.profiles.len();
    if count > 1 {
        c.fill([x, top, w, 42.], 10., PAPER, 255);
        for delta in [-1, 1] {
            let left = if delta == -1 { x + 4. } else { x + w - 38. };
            let area = [left, top + 4., 34., 34.];
            control(c, s, Action::Profile(delta), area);
            let (cx, cy, d) = (left + 17., top + 21., delta as f32 * 2.5);
            c.stroke(
                &[[cx - d, cy - 5.], [cx + d, cy], [cx - d, cy + 5.]],
                1.6,
                INDIGO,
            );
        }
        let badge = if keep && t.selected != t.preferred {
            c.fill([x + w - 121., top + 4., 80., 34.], 8., WHITE, 255);
            button(
                c,
                s,
                Action::Prefer,
                [x + w - 121., top + 4., 80., 34.],
                "기본으로",
            );
            83.
        } else if keep {
            let a = [x + w - 91., top + 8., 48., 26.];
            c.fill(a, 7., 0xdfe6fa, 255);
            c.text(a, "기본", INDIGO, 12, true, DT_CENTER);
            53.
        } else {
            0.
        };
        c.text(
            [x + 41., top, 49., 42.],
            &format!("{}/{}", t.selected + 1, count),
            MUTED,
            12,
            false,
            DT_LEFT,
        );
        c.text(
            [x + 86., top, w - 128. - badge, 42.],
            &t.profiles[t.selected].name,
            INK,
            14,
            true,
            DT_LEFT,
        );
        top += 54.;
    }
    top
}

pub fn draw(c: &mut Canvas, s: &mut Studio, [x, y, w, h]: Box2, video: bool) {
    let t = s.active.clone();
    let mut top = y;
    let media = video || t.photo.is_some();
    let main = t.layers.media == 1;
    let mut rows = vec![];
    if media && !main {
        rows.push((Slider::Opacity(0), "배경"))
    }
    rows.extend([
        (
            Slider::Opacity(1),
            if main { "대화 배경" } else { "대화창" },
        ),
        (Slider::Opacity(2), "사이드바"),
        (Slider::Opacity(3), "입력창"),
    ]);
    if media {
        rows.extend([
            (Slider::Position(0), "가로 위치"),
            (Slider::Position(1), "세로 위치"),
        ])
    }
    if video {
        rows.push((Slider::Speed, "재생 속도"))
    }
    let len = rows.len() as f32;
    let dy = ((h - 106. - if media { 18. } else { 0. }) / len).min(45.);
    c.text([x, top, w, 22.], "Codex 불투명도", MUTED, 12, true, DT_LEFT);
    top += 24.;
    for (i, (key, label)) in rows.into_iter().enumerate() {
        if key == Slider::Position(0) {
            c.text(
                [x, top + dy * i as f32, w, 18.],
                if video {
                    "배경 위치와 영상"
                } else {
                    "배경 위치"
                },
                MUTED,
                12,
                true,
                DT_LEFT,
            );
            top += 18.
        }
        let mid = top + dy * (i as f32 + 0.5);
        let n = key.step(&t);
        let value = if key.inherited(&t) {
            "기본".into()
        } else if matches!(key, Slider::Position(_)) && n == 50 {
            "가운데".into()
        } else if key == Slider::Speed {
            format!("{:.1}×", t.layers.speed)
        } else {
            format!("{n}%")
        };
        c.text([x, mid - 13., 76., 26.], label, INK, 13, false, DT_LEFT);
        c.text(
            [x + w - 46., mid - 13., 46., 26.],
            &value,
            INDIGO,
            13,
            true,
            DT_RIGHT,
        );
        let area = [x + 76., mid - 12., w - 126., 24.];
        let hot = control(c, s, Action::Tune(key), area);
        let width = area[2] - 18.;
        let offset = n as f32 / key.end() as f32 * width;
        let x = area[0] + 9.;
        c.fill([x, mid - 2., width, 4.], 2., LINE, 255);
        c.fill(
            [x, mid - 2., offset, 4.],
            2.,
            if key.inherited(&t) { LINE } else { INDIGO },
            255,
        );
        c.fill([x + offset - 7., mid - 7., 14., 14.], 7., INDIGO, 255);
        if !hot {
            c.fill([x + offset - 4.5, mid - 4.5, 9., 9.], 4.5, WHITE, 255)
        }
    }
    let y = (top + dy * len + 10.).min(y + h - 70.);
    c.text(
        [x, y, w, 20.],
        "Codex 대화 목록 · 마우스를 올릴 때",
        MUTED,
        12,
        true,
        DT_LEFT,
    );
    c.fill([x, y + 28., w, 41.], 10., PAPER, 255);
    let col = (w - 6.) / 4.;
    for (i, e) in Effect::CHOICES.into_iter().enumerate() {
        let area = [x + 4. + i as f32 * col, y + 32., col - 2., 33.];
        control(c, s, Action::PickEffect(e), area);
        let active = t.layers.effect == e;
        if active {
            c.fill(area, 7., INDIGO, 255)
        }
        c.text(
            area,
            ["원래대로", "없음", "페이드", "이동"][i],
            if active { WHITE } else { INK },
            13,
            active,
            DT_CENTER,
        )
    }
}
