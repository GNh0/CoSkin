//! A separate screen keeps the temporary background independent of file export.
use super::*;
use crate::live::Status;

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
    c.text([x, pad, right - 133., 35.], chosen, INK, 22, true, DT_LEFT);
    button(
        c,
        s,
        Action::Background,
        [w - pad - 105., pad, 105., 35.],
        "← 편집으로",
    );
    let y = bottom - pad - 132.;
    let area = [x, pad + 51., right, y - pad - 64.];
    preview(c, s, area);
    let source = if image(s).is_none() {
        "표시를 시작하면 영상 첫 장면이 보입니다"
    } else if !s.active.filename.is_empty() {
        &s.active.filename
    } else if s.live.as_ref().is_some_and(|l| l.poster.get().is_some()) {
        "영상 첫 장면"
    } else {
        "현재 테마"
    };
    c.text(
        [x + 82., y, right - 82., 25.],
        source,
        MUTED,
        13,
        false,
        DT_RIGHT,
    );
    c.text([x, y, right, 25.], "배경 농도", INK, 14, true, DT_LEFT);
    let gap = 5.;
    let col = (right - gap * 2.) / 3.;
    for (i, (n, text)) in [(6u8, "옅게  6%"), (12, "보통  12%"), (18, "진하게  18%")]
        .into_iter()
        .enumerate()
    {
        let area = [x + (col + gap) * i as f32, y + 31., col, 38.];
        let selected = n == s.intensity;
        if selected {
            c.fill(area, 9., 0xe5e9f9, 255)
        } else {
            c.fill(area, 9., PAPER, 255)
        }
        control(c, s, Action::Intensity(n), area);
        c.text(
            area,
            text,
            if selected { INDIGO } else { MUTED },
            14,
            true,
            DT_CENTER,
        )
    }
    c.text(
        [x, y + 79., right, 24.],
        "글자 위에도 배경이 겹칩니다. 읽기 어려우면 농도를 낮추세요.",
        MUTED,
        13,
        false,
        DT_LEFT,
    );
    c.text(
        [x, y + 102., right, 24.],
        "앱 설정은 바뀌지 않습니다. CoSkin을 종료하면 배경이 꺼집니다.",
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
        [pad, bottom, w - pad * 2. - 180., foot],
        &message,
        if failure { 0x9a3443 } else { INK },
        14,
        true,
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
