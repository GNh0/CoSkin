//! A separate screen keeps the temporary background independent of file export.
use super::*;
use crate::live::{Area, Status};

pub(super) fn image(s: &Studio) -> Option<&tiny_skia::Pixmap> {
    s.live
        .as_ref()
        .and_then(|l| l.poster.get())
        .or(s.picture.as_ref())
}

pub(super) fn draw(c: &mut Canvas, s: &mut Studio, [w, h, pad, foot]: Box2) -> Box2 {
    let bottom = h - foot;
    let split = (w * 0.32).round();
    let left = split - pad * 2.;
    let x = split + pad;
    let right = w - pad - x;
    let pick = s.destination;
    let chosen = target::APPS[pick];
    c.fill([0., 0., split, bottom], 0., PAPER, 255);
    c.fill([split, 0., 1., bottom], 0., LINE, 255);
    c.text([pad, pad, left, 36.], "실시간 배경", INK, 21, true, DT_LEFT);
    let row = ((bottom - pad * 2. - 56.) / 6.).min(72.);
    for (i, name) in target::APPS.into_iter().enumerate() {
        let y = pad + 55. + i as f32 * row;
        let rect = [pad - 5., y, left + 10., row - 6.];
        let hot = control(c, s, Action::Target(i), rect);
        let mid = y + row / 2. - 3.;
        let selected = i == pick;
        if selected {
            c.fill(rect, 10., if hot { 0xdce2fa } else { 0xe4e8f9 }, 255);
            c.fill([pad + 3., mid - 12., 3., 24.], 1.5, INDIGO, 255)
        }
        c.text(
            [pad + 16., mid - 14., left - 42., 28.],
            name,
            if selected { INDIGO } else { INK },
            15,
            selected,
            DT_LEFT,
        );
        let cx = split - pad - 12.;
        if let Some(active) = &s.live
            && active.app == i
        {
            let status = match active.status {
                Status::Error(_) => "오류",
                Status::Showing(_) => "켜짐",
                _ => "대기",
            };
            c.text(
                [cx - 25., mid - 13., 32., 26.],
                status,
                INDIGO,
                13,
                true,
                DT_RIGHT,
            )
        } else if s.running[i] {
            c.fill([cx - 3.5, mid - 3.5, 7., 7.], 3.5, 0x177858, 255)
        } else {
            c.fill([cx - 3., mid - 3., 6., 6.], 3., 0xb8bfd0, 255)
        }
    }
    c.text([x, pad, 126., 35.], chosen, INK, 21, true, DT_LEFT);
    let source = if image(s).is_none() {
        "표시할 때 첫 장면을 불러옵니다"
    } else if !s.active.filename.is_empty() {
        &s.active.filename
    } else if s.live.as_ref().is_some_and(|l| l.poster.get().is_some()) {
        "영상 첫 장면"
    } else {
        "현재 테마"
    };
    let title = if pick == 0 { 82. } else { 128. };
    c.text(
        [x + title, pad, right - title - 113., 35.],
        &format!("배경 · {source}"),
        MUTED,
        13,
        false,
        DT_LEFT,
    );
    button(
        c,
        s,
        Action::Background,
        [w - pad - 105., pad, 105., 35.],
        "← 편집으로",
    );
    let y = bottom - pad - 77.;
    let height = y - pad - 66. - 49.;
    let area = [x, pad + 51., right, height];
    preview(c, s, area);
    let label = if w < 812. { 72. } else { 83. };
    let area_mode = s.region();
    let intensity = s.intensity;
    let mut options = |row: f32, caption: &str, values: &[(Action, &str, bool)]| {
        let col = (right - label + 4.) / values.len() as f32 - 4.;
        c.text([x, row, label, 37.], caption, INK, 14, true, DT_LEFT);
        for (i, (action, text, selected)) in values.iter().copied().enumerate() {
            let rect = [x + label + (col + 4.) * i as f32, row, col, 37.];
            let hover = control(c, s, action, rect);
            c.fill(
                rect,
                9.,
                if selected {
                    0xe5e9f9
                } else if hover {
                    0xe4e9f4
                } else {
                    PAPER
                },
                255,
            );
            if selected {
                c.fill([rect[0] + 8., row + 12., 3., 13.], 1.5, INDIGO, 255);
            }
            c.text(
                rect,
                text,
                if selected { INDIGO } else { INK },
                if col < 96. { 13 } else { 14 },
                selected,
                DT_CENTER,
            )
        }
    };
    let modes = [
        (Area::Reading, "자동 농도"),
        (Area::Window, "창 전체"),
        (Area::Margins, "대화 여백"),
        (Area::Sidebar, "사이드바"),
    ]
    .map(|(a, t)| (Action::Region(a), t, a == area_mode));
    options(
        y - 49.,
        "표시 방식",
        &modes[..if pick == 0 { 4 } else { 2 }],
    );
    let reading = area_mode == Area::Reading;
    let levels = if reading {
        [(6, "옅게  18%"), (12, "보통  30%"), (18, "진하게  42%")]
    } else {
        [(6, "옅게  6%"), (12, "보통  12%"), (18, "진하게  18%")]
    };
    options(
        y,
        if reading {
            "빈 곳 농도"
        } else {
            "배경 농도"
        },
        &levels.map(|(n, t)| (Action::Intensity(n), t, n == intensity)),
    );
    c.text(
        [x, y + 52., right, 24.],
        match area_mode {
            Area::Reading => "인식한 글자와 입력창 주변은 농도를 낮춥니다.",
            Area::Window => "글자 위에도 배경이 비칩니다. 읽기 어려우면 농도를 낮추세요.",
            Area::Margins => "대화 양옆에만 표시합니다. 여백이 좁으면 잠시 숨깁니다.",
            Area::Sidebar => "사이드바에만 표시합니다. 글자 위에도 배경이 비칩니다.",
        },
        MUTED,
        13,
        false,
        DT_LEFT,
    );
    c.fill([0., bottom, w, 1.], 0., LINE, 255);
    let current = s.live.as_ref().map(|l| (l.app, l.status));
    let failure = s.live_error || matches!(current, Some((_, Status::Error(_))));
    let label = match current {
        _ if failure => "다시 시도",
        Some((i, _)) if i == pick => "배경 끄기",
        Some(_) => "표시할 앱 변경",
        None => "창에 표시",
    };
    let message = if failure {
        match current {
            Some((_, Status::Error("changed" | "entry" | "integrity"))) => {
                "원본이 달라졌습니다. 파일을 다시 열어 주세요.".into()
            }
            _ => "배경을 표시할 수 없습니다. 파일과 재생 형식을 확인하세요.".into(),
        }
    } else if let Some((i, state)) = current {
        let name = target::APPS[i];
        match state {
            Status::Locating => match s.area[i] {
                Area::Reading => {
                    "글자 위치를 확인 중입니다. 표시가 안 되면 창 전체를 선택하세요.".into()
                }
                Area::Margins => "대화 여백을 찾는 중입니다. 창을 넓혀 보세요.".into(),
                _ => "사이드바를 찾는 중입니다. 사이드바를 열어 주세요.".into(),
            },
            Status::Waiting => format!("{name} 실행 대기 중"),
            Status::Suspended => format!("{name} 창 크기와 맨 위 고정 설정을 확인하세요."),
            Status::Loading => format!("{name} 배경을 준비하는 중"),
            Status::Showing(n) => format!("{name} 창 {n}개에 표시 중"),
            _ => format!("{name} 창을 다시 열면 표시합니다."),
        }
    } else if s.running[pick] {
        format!("{chosen}의 열린 창에만 표시합니다.")
    } else {
        format!("{chosen} 실행 시 자동으로 표시합니다.")
    };
    c.text(
        [pad, bottom - 11., w - pad * 2. - 180., foot],
        &message,
        if failure { 0x9a3443 } else { INK },
        14,
        true,
        DT_LEFT,
    );
    c.text(
        [pad, bottom + 11., w - pad * 2. - 180., foot],
        if area_mode == Area::Window {
            "앱 설정은 그대로 유지되며 CoSkin을 종료하면 배경이 꺼집니다."
        } else {
            "Windows에서 요소의 종류와 위치만 확인합니다. 내용은 읽지 않습니다."
        },
        MUTED,
        12,
        false,
        DT_LEFT,
    );
    button(
        c,
        s,
        Action::Display,
        [w - pad - 160., bottom + foot / 2. - 22., 160., 44.],
        label,
    );
    area
}
