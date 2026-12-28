//! Export destinations, app-specific actions and remaining steps.
use super::*;

pub(super) fn draw(c: &mut Canvas, s: &mut Studio, index: usize, [w, h, pad, foot]: Box2) {
    use crate::register::LABELS;
    let done = s.registered & (1 << index) != 0;
    let split = (w * 0.32).round();
    let left = split - 2. * pad;
    let end = h - foot;
    let rx = split + pad;
    let right = w - rx - pad;
    let small = h < 590.;
    c.fill([0., 0., split, end], 0., PAPER, 255);
    c.fill([split, 0., 1., end], 0., LINE, 255);
    c.text([pad, pad, left, 32.], "내보낸 앱", INK, 19, true, DT_LEFT);
    let row = ((end - pad * 2. - 54.) / 6.).min(62.);
    let mut y = pad + 50.;
    for (i, name) in target::APPS.iter().enumerate() {
        if s.mask & (1 << i) == 0 {
            continue;
        }
        let area = [pad - 6., y, left + 12., row - 6.];
        let hot = control(c, s, Action::Destination(i), area);
        let selected = i == index;
        if selected {
            c.fill(area, 9., if hot { 0xdbe2f9 } else { 0xe1e6f8 }, 255);
            c.fill([pad + 3., y + 10., 3., row - 26.], 1.5, INDIGO, 255)
        }
        c.text(
            [pad + 14., y, left - 74., row - 6.],
            if i == 1 { "Claude Code" } else { name },
            if selected { INDIGO } else { INK },
            14,
            selected,
            DT_LEFT,
        );
        let registered = s.registered & (1 << i) != 0;
        c.text(
            [split - pad - 62., y, 59., row - 6.],
            if registered {
                "추가됨"
            } else if s.running[i] {
                "실행 중"
            } else {
                ""
            },
            if registered { 0x146844 } else { MUTED },
            12,
            registered,
            DT_RIGHT,
        );
        y += row;
    }
    let name = if index == 1 {
        "Claude Code"
    } else {
        target::APPS[index]
    };
    c.text([rx, pad, right - 96., 34.], name, INK, 23, true, DT_LEFT);
    for (i, color) in [&s.active.canvas, &s.active.ink, &s.active.accent]
        .iter()
        .enumerate()
    {
        let rect = [w - pad - 84. + 30. * i as f32, pad + 5., 23., 23.];
        c.fill(rect, 7., LINE, 255);
        c.fill(inset(rect, 1.), 6., rgb(color), 255)
    }
    let (intro, steps, location) = match index {
        0 => (
            "색상 가져오기",
            [
                "아래에서 색상을 복사하세요.",
                "Codex의 모양 설정에서 테마 가져오기를 여세요.",
                "복사한 내용을 붙여넣고 적용하세요.",
            ],
            "배경과 효과를 쓰려면 정식판에서 Codex/CoSkin.coskin을 여세요.",
        ),
        1 => (
            "Code 탭의 로컬 세션 배경",
            [
                "‘Claude에 추가’를 눌러 명령과 배경 코드를 등록하세요.",
                "Claude의 Code 탭에서 새 로컬 세션을 여세요.",
                "/coskin으로 적용하고 /coskin-off로 해제하세요.",
            ],
            "적용하면 현재 세션의 테마를 교체합니다. 해제 시 기본값으로 돌아갑니다.",
        ),
        2 => (
            "앱 색상",
            [
                "Orca를 실행하고 아래 ‘Orca에 추가’를 누르세요.",
                "Orca에서 설정을 열고 모양으로 이동하세요.",
                "앱 테마 목록에서 CoSkin을 선택하세요.",
            ],
            "색상 데이터만 담겨 있으며 추가 권한이 필요하지 않습니다.",
        ),
        3 => (
            "로컬 서버용 테마",
            [
                "‘T3 Code에 추가’를 눌러 기본 서버에 저장하세요.",
                "T3 Code에서 설정을 열고 모양으로 이동하세요.",
                "환경 테마 목록에서 CoSkin을 선택하세요.",
            ],
            "서버가 다르면 저장 폴더의 T3 파일을 해당 서버에서 사용하세요.",
        ),
        4 => (
            "로컬 플러그인",
            [
                "아래에서 Paseo 폴더의 경로를 복사하세요.",
                "Paseo의 플러그인 설정에서 로컬 폴더를 추가하세요.",
                "코드와 권한을 확인한 뒤 모양에서 CoSkin을 선택하세요.",
            ],
            "색상 등록 코드가 들어 있습니다. 허용 여부는 Paseo에서 결정하세요.",
        ),
        _ => (
            "데스크톱 테마",
            [
                "‘Antigravity에 추가’를 눌러 테마를 등록하세요.",
                "Antigravity에서 설정을 열고 모양을 선택하세요.",
                "현재 모드의 테마 목록에서 CoSkin을 선택하세요.",
            ],
            "앱에서 플러그인을 끈 경우 먼저 활성화하세요.",
        ),
    };
    c.text(
        [rx, pad + 37., right, 23.],
        intro,
        MUTED,
        14,
        false,
        DT_LEFT,
    );
    let step_height = if small { 51. } else { 62. };
    for (i, line) in steps.iter().enumerate() {
        let top = pad + if small { 79. } else { 96. } + step_height * i as f32;
        let badge = [rx, top, 26., 26.];
        let complete = done && i == 0;
        let current = i == usize::from(done);
        if complete {
            c.fill(badge, 13., 0xe2f5eb, 255);
            c.stroke(
                &[
                    [rx + 7., top + 13.],
                    [rx + 11., top + 17.],
                    [rx + 19., top + 9.],
                ],
                2.,
                0x156745,
            )
        } else {
            c.fill(badge, 13., if current { INDIGO } else { 0xe9edf9 }, 255);
            c.text(
                badge,
                &(i + 1).to_string(),
                if current { WHITE } else { INDIGO },
                13,
                true,
                DT_CENTER,
            );
        }
        c.text(
            [rx + 36., top - 2., right - 36., 30.],
            if complete {
                "테마를 추가했습니다. 앱에서 적용해 주세요."
            } else {
                line
            },
            if complete { 0x156745 } else { INK },
            13,
            current,
            DT_LEFT,
        );
    }
    let note = if s.error {
        &s.notice
    } else if done {
        match index {
            1 => "새 세션에 /coskin을 입력하세요. /coskin-off로 해제할 수 있습니다.",
            2 => "설정 › 모양 › 앱 테마에서 CoSkin을 선택하세요.",
            3 => "기본 서버의 설정 › 모양 › 환경 테마에서 CoSkin을 선택하세요.",
            _ => "모양에서 CoSkin을 선택하세요. 목록에 없으면 플러그인을 확인하세요.",
        }
    } else {
        location
    };
    let title = if s.error {
        "확인이 필요합니다"
    } else if done {
        "다음 단계"
    } else {
        "참고"
    };
    let card = [rx, end - pad - 92., right, 92.];
    c.fill(card, 12., if s.error { 0xfdeeee } else { PAPER }, 255);
    let color = if s.error { 0x982d3a } else { MUTED };
    c.text(
        [rx + 16., card[1] + 9., right - 32., 22.],
        title,
        color,
        13,
        true,
        DT_LEFT,
    );
    c.text(
        [rx + 16., card[1] + 31., right - 32., 22.],
        note,
        color,
        12,
        false,
        DT_LEFT,
    );
    let path = match index {
        1 => r"%USERPROFILE%\.claude\skills\coskin",
        2 => "Orca  ·  local.coskin",
        3 => r"%USERPROFILE%\.t3\userdata\themes\coskin.json",
        4 => "Paseo/paseo-plugin.json",
        5 => r"%USERPROFILE%\.gemini\config\plugins\coskin",
        _ => "Codex/theme.txt",
    };
    c.text(
        [rx + 16., card[1] + 55., right - 32., 24.],
        path,
        INDIGO,
        12,
        true,
        DT_LEFT,
    );
    c.fill([0., end, w, 1.], 0., LINE, 255);
    let center = end + foot / 2.;
    button(
        c,
        s,
        Action::Back,
        [pad - 5., center - 17., 77., 34.],
        "편집으로",
    );
    button(
        c,
        s,
        Action::Show,
        [w - pad - 290., center - 18., 108., 36.],
        "저장 폴더 열기",
    );
    if let Some(dir) = &s.folder {
        c.text(
            [pad + 90., center - 22., w - 2. * pad - 400., 21.],
            if s.error {
                "저장한 파일은 유지됩니다"
            } else {
                &s.notice
            },
            INK,
            13,
            true,
            DT_LEFT,
        );
        c.text(
            [pad + 90., center, w - 2. * pad - 400., 22.],
            &std::path::Path::new(dir.file_name().unwrap_or_default())
                .join(crate::register::FOLDERS[index])
                .to_string_lossy(),
            MUTED,
            12,
            false,
            DT_LEFT | DT_PATH_ELLIPSIS,
        )
    }
    let action = [w - pad - 169., center - 22., 169., 44.];
    if done {
        if s.running[index] {
            button(
                c,
                s,
                Action::Switch,
                action,
                &format!("{} 창으로", target::APPS[index]),
            )
        } else {
            c.text(action, "앱을 열어 적용하세요", MUTED, 13, true, DT_CENTER)
        }
    } else {
        button(
            c,
            s,
            Action::Add,
            action,
            if s.busy() {
                "추가 중"
            } else {
                LABELS[index]
            },
        )
    }
}
