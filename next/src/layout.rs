//! Layout coordinates are device-independent. The same bounds drive keyboard
//! focus, mouse hit tests and rendering, including after a monitor change.
mod background;
mod settings;
mod setup;
mod shelf;
use crate::{
    canvas::{Box2, Canvas, rgb},
    studio::{Action, Studio},
    target,
};
use tao::platform::windows::WindowExtWindows;
use windows_sys::Win32::Graphics::Gdi::{DT_CENTER, DT_LEFT, DT_PATH_ELLIPSIS, DT_RIGHT};

const PAPER: u32 = 0xf3f5f9;
const INK: u32 = 0x202432;
const MUTED: u32 = 0x606979;
const LINE: u32 = 0xdfe3eb;
const INDIGO: u32 = 0x414fa1;
const WHITE: u32 = 0xffffff;

fn inset([x, y, w, h]: Box2, n: f32) -> Box2 {
    [x + n, y + n, w - 2. * n, h - 2. * n]
}
fn checkbox(c: &mut Canvas, x: f32, mid: f32, chosen: bool) {
    let area = [x, mid - 9., 18., 18.];
    c.fill(area, 5., if chosen { INDIGO } else { 0xa7afbd }, 255);
    if chosen {
        c.stroke(
            &[[x + 4., mid], [x + 8., mid + 4.], [x + 14., mid - 4.]],
            2.,
            WHITE,
        );
    } else {
        c.fill(inset(area, 1.), 4., WHITE, 255);
    }
}
fn control(c: &mut Canvas, s: &mut Studio, key: Action, area: Box2) -> bool {
    if s.busy() || (key == Action::Save && s.mask == 0) {
        return false;
    }
    s.controls.push((key, area));
    if s.focus == Some(key) {
        c.fill(inset(area, -2.), 9., 0x8496e1, 255);
        c.fill(area, 7., WHITE, 255);
    }
    if s.hover == Some(key) {
        c.fill(area, 7., 0xe6eaf7, 255);
        return true;
    }
    false
}
fn button(c: &mut Canvas, s: &mut Studio, key: Action, area: Box2, text: &str) {
    let hot = control(c, s, key, area);
    if matches!(
        key,
        Action::Save | Action::Add | Action::Switch | Action::Display
    ) {
        let bg = if (s.mask == 0 && key != Action::Display) || s.busy() {
            0x858ba9
        } else if hot {
            0x303e86
        } else {
            INDIGO
        };
        c.fill(area, 10., bg, 255);
        c.text(area, text, WHITE, 14, true, DT_CENTER)
    } else {
        c.text(area, text, INDIGO, 13, true, DT_CENTER)
    }
}
fn preview(c: &mut Canvas, s: &Studio, area: Box2) {
    let [x, y, w, h] = area;
    let bg = rgb(&s.active.canvas);
    let ink = rgb(&s.active.ink);
    let accent = rgb(&s.active.accent);
    c.fill(area, 15., bg, 255);
    if !s.backgrounds
        && let Some(photo) = s
            .frame
            .as_ref()
            .or_else(|| s.picture.as_ref().filter(|_| s.mask & 0b101011 != 0))
    {
        c.cover(area, photo, s.active.anchor, s.active.layers, bg)
    }
    if s.player.is_some() || s.frame.is_some() {
        let compact = w < 412. || h < 205.;
        let width = if compact { 60. } else { 104. };
        let area = [x + 6., y + h - 31., width, 24.];
        let label = if s.player.is_none() {
            if compact {
                "종료"
            } else {
                "미리보기 종료"
            }
        } else if s.frame.is_none() {
            if compact {
                "준비 중"
            } else {
                "영상 준비 중"
            }
        } else if compact {
            "무음"
        } else {
            "미리보기 · 무음"
        };
        c.fill(area, 12., bg, 215);
        c.text(area, label, ink, 12, false, DT_CENTER)
    }
    let rail = (w * 0.2).round();
    let cx = x + (w + rail) * 0.5;
    c.fill([x + rail, y, 1., h], 0., ink, 40);
    c.fill([x + 15., y + 18., 17., 14.], 3., ink, 224);
    c.fill([x + 16.6, y + 19.5, 14., 11.], 2., bg, 255);
    c.fill([x + 21., y + 19., 1.5, 12.], 0., ink, 236);
    for (i, factor) in [0.77, 1., 0.92, 0.63].into_iter().enumerate() {
        c.fill(
            [x + 15., y + 58. + 19. * i as f32, (rail - 29.) * factor, 5.],
            2.5,
            if i == 0 { accent } else { ink },
            if i == 0 { 235 } else { 84 },
        );
    }
    let top = y + h * 0.5 - 20.;
    c.text(
        [x + rail, top - 46., w - rail, 32.],
        "새 대화",
        ink,
        19,
        true,
        DT_CENTER,
    );
    let width = (w - rail)
        * if s.backgrounds && s.region() == crate::live::Area::Margins {
            0.57
        } else {
            0.82
        };
    let prompt = [cx - width / 2., top, width, 86.];
    c.fill(prompt, 15., ink, 56);
    c.fill(
        inset(prompt, 1.),
        14.,
        bg,
        (255. * s.active.layers.alpha(3)).round() as u8,
    );
    c.text(
        [prompt[0] + 15., top + 12., width - 30., 20.],
        "메시지를 입력하세요",
        ink,
        12,
        false,
        DT_LEFT,
    );
    let px = prompt[0] + 20.;
    let py = top + 62.;
    c.stroke(&[[px - 5., py], [px + 5., py]], 1.4, ink);
    c.stroke(&[[px, py - 5.], [px, py + 5.]], 1.4, ink);
    let send = cx + width / 2. - 24.;
    c.fill([send - 12., py - 12., 24., 24.], 12., accent, 255);
    c.stroke(&[[send, py + 5.], [send, py - 5.]], 1.6, bg);
    c.stroke(
        &[[send - 4., py - 1.], [send, py - 5.], [send + 4., py - 1.]],
        1.6,
        bg,
    );
}
fn colors(c: &mut Canvas, s: &mut Studio, area: Box2, key: Action, label: &str, value: &str) {
    let [x, y, w, h] = area;
    c.text([x, y - 27., w, 21.], label, MUTED, 13, false, DT_LEFT);
    let hot = control(c, s, key, area);
    c.fill(area, 9., if hot { INDIGO } else { 0xd3d9e5 }, 255);
    c.fill(inset(area, 1.), 8., WHITE, 255);
    c.fill([x + 11., y + 8., h - 16., h - 16.], 6., rgb(value), 255);
    c.text(
        [x + 44., y, w - 62., h],
        &value.to_ascii_uppercase(),
        INK,
        14,
        true,
        DT_LEFT,
    );
    c.stroke(
        &[
            [x + w - 22., y + 19.],
            [x + w - 18., y + 23.],
            [x + w - 14., y + 19.],
        ],
        1.35,
        MUTED,
    );
}
pub fn draw(s: &mut Studio) {
    let size = s.window.inner_size();
    let scale = s.window.scale_factor() as f32;
    let Some(mut c) = Canvas::create(size.width, size.height, scale) else {
        return;
    };
    let (w, h) = (size.width as f32 / scale, size.height as f32 / scale);
    if w < 400. || h < 340. {
        return;
    }
    let split = (w * 0.55).round();
    let pad = if w < 812. || h < 590. { 21. } else { 32. };
    let foot = if h < 600. { 72. } else { 88. };
    let bottom = h - foot;
    let left = split - 2. * pad;
    let right = w - split - 2. * pad;
    let rx = split + pad;
    s.controls.clear();
    if s.shelf.is_some() {
        let area = shelf::draw(&mut c, s, [w, h, pad, foot]);
        c.present(s.window.hwnd() as _);
        if let Some(book) = &mut s.shelf {
            book.field.layout(area, scale)
        }
        return;
    }
    if s.backgrounds {
        let area = background::draw(&mut c, s, [w, h, pad, foot]);
        c.present_with(s.window.hwnd() as _, |dc| {
            if let Some(image) = background::image(s) {
                crate::live::preview(
                    dc,
                    area,
                    scale,
                    image,
                    s.active.anchor,
                    s.intensity,
                    s.region(),
                )
            }
        });
        return;
    }
    if let Some(index) = s.setup {
        setup::draw(&mut c, s, index, [w, h, pad, foot]);
        c.present(s.window.hwnd() as _);
        return;
    }
    c.fill([0., 0., split, bottom], 0., PAPER, 255);
    c.fill([split, 0., 1., bottom], 0., LINE, 255);
    c.text(
        [pad, pad, left - 96., 34.],
        "테마 편집",
        INK,
        20,
        true,
        DT_LEFT,
    );
    button(
        &mut c,
        s,
        Action::Shelf,
        [split - pad - 106., pad, 106., 34.],
        "테마 보관함",
    );
    let top = pad + 54.;
    let video = matches!(s.active.origin, "video" | "poster");
    let standalone = s
        .active
        .source
        .as_ref()
        .is_some_and(|source| source.standalone());
    let restricted = s.active.source.as_ref().is_some_and(|v| v.private) && !standalone;
    if video {
        let area = [split - pad - 245., pad, 126., 34.];
        let playing = s.player.is_some();
        let hot = control(&mut c, s, Action::Preview, area);
        c.fill(area, 9., if hot { 0xdbe1f5 } else { 0xe5eaf8 }, 255);
        let [x, y, _, _] = area;
        if playing {
            c.fill([x + 18., y + 12., 10., 10.], 2., INDIGO, 255)
        } else {
            c.stroke(
                &[
                    [x + 14., y + 12.],
                    [x + 22., y + 17.],
                    [x + 14., y + 22.],
                    [x + 14., y + 12.],
                ],
                1.8,
                INDIGO,
            );
        }
        c.text(
            [x + 27., y, 93., 34.],
            if playing {
                "미리보기 중지"
            } else {
                "미리보기 재생"
            },
            INDIGO,
            13,
            true,
            DT_CENTER,
        );
    }
    let color_y = bottom - pad - 42.;
    let package = s.active.source.is_some();
    let media_y = color_y - 79. - if package { 64. } else { 0. };
    preview(&mut c, s, [pad, top, left, media_y - top - 15.]);
    let keep = s.active.source.as_ref().is_some_and(|s| s.keep);
    let source = match s.active.origin {
        _ if !s.active.filename.is_empty() => &s.active.filename,
        "image" => "현재 테마의 배경",
        "poster" => "영상 미리보기",
        "video" => "현재 테마의 영상",
        _ => "색상만 사용",
    };
    c.text(
        [pad, media_y, left - 172., 34.],
        source,
        MUTED,
        13,
        false,
        DT_LEFT,
    );
    if package || s.picture.is_some() || s.active.origin == "video" {
        button(
            &mut c,
            s,
            Action::Remove,
            [split - pad - 166., media_y, 50., 34.],
            "제거",
        )
    }
    let file = [split - pad - 111., media_y, 111., 34.];
    let hot = control(&mut c, s, Action::Photo, file);
    c.fill(file, 8., if hot { INDIGO } else { 0xd3d9e5 }, 255);
    c.fill(inset(file, 1.), 7., WHITE, 255);
    let [fx, fy, _, _] = file;
    c.stroke(&[[fx + 12., fy + 17.], [fx + 24., fy + 17.]], 1.5, INK);
    c.stroke(&[[fx + 18., fy + 11.], [fx + 18., fy + 23.]], 1.5, INK);
    c.text(
        [fx + 30., fy, 73., 34.],
        "파일 선택",
        INK,
        13,
        true,
        DT_CENTER,
    );
    if package {
        let y = media_y + 43.;
        let rect = [pad, y, left, 56.];
        let enabled = s.mask & 1 != 0 && !restricted;
        c.fill(rect, 9., if keep { 0xdde4f8 } else { WHITE }, 255);
        if enabled {
            control(&mut c, s, Action::Keep, rect);
            checkbox(&mut c, pad + 12., y + 28., keep);
        } else {
            c.fill([pad + 12., y + 19., 18., 18.], 5., LINE, 255);
        }
        c.text(
            [pad + 41., y + 6., left - 49., 21.],
            if restricted {
                "현재 프로필만 저장"
            } else if standalone {
                "Codex 테마에 원본 영상 포함"
            } else {
                "Codex에 모든 프로필과 원본 포함"
            },
            if enabled { INK } else { MUTED },
            13,
            true,
            DT_LEFT,
        );
        let detail = if restricted {
            "개별 대화 설정과 원본은 제외됩니다."
        } else if !enabled {
            "Codex를 선택하면 사용할 수 있습니다."
        } else if standalone {
            if keep {
                "원본 영상을 테마에 함께 저장합니다."
            } else if s.active.origin == "poster" {
                "끄면 포스터 이미지만 저장합니다."
            } else {
                "선택하면 영상도 함께 저장합니다."
            }
        } else if keep {
            "사용하지 않은 프로필과 미디어도 포함됩니다."
        } else {
            "끄면 지금 보는 프로필만 정적으로 저장합니다."
        };
        c.text(
            [pad + 41., y + 28., left - 49., 20.],
            detail,
            MUTED,
            12,
            false,
            DT_LEFT,
        );
    }
    let col = (left - 14.) / 2.;
    let active = s.active.clone();
    colors(
        &mut c,
        s,
        [pad, color_y, col, 42.],
        Action::Canvas,
        "바탕색",
        &active.canvas,
    );
    colors(
        &mut c,
        s,
        [pad + col + 14., color_y, col, 42.],
        Action::Accent,
        "강조색",
        &active.accent,
    );

    let top = settings::header(&mut c, s, [rx, pad, right, 0.], keep && !standalone);
    if s.details {
        settings::draw(&mut c, s, [rx, top, right, bottom - pad - top], video)
    } else {
        button(
            &mut c,
            s,
            Action::All,
            [w - pad - 85., pad, 85., 34.],
            if s.mask == 63 {
                "모두 해제"
            } else {
                "모두 선택"
            },
        );
        let row = (bottom - pad - top) / 6.;
        let photo = s.picture.is_some();
        for (i, app) in target::APPS.iter().enumerate() {
            let y = top + i as f32 * row;
            let mid = (y + row / 2.).round();
            let chosen = s.mask & (1 << i) != 0;
            c.fill([rx, y, right, 1.], 0., LINE, 255);
            control(&mut c, s, Action::App(i), [rx, y + 3., right, row - 6.]);
            let x = rx + 5.;
            checkbox(&mut c, x, mid, chosen);
            let title = if i == 1 { "Claude Code" } else { app };
            c.text(
                [rx + 37., mid - 21., right - 122., 23.],
                title,
                if chosen { INK } else { MUTED },
                16,
                true,
                DT_LEFT,
            );
            let desc = match i {
                0 if keep && !standalone => "모든 프로필과 원본 미디어",
                0 if keep && video => "원본 영상과 테마 설정",
                0 if keep => "원본 프로필과 미디어",
                0 if photo => "앱 색상과 배경 이미지",
                1 if photo => "Code 탭에 그림 배경",
                1 => "Code 탭에 색상 배경",
                3 if photo => "앱 색상과 대화 배경",
                5 if photo => "앱 색상과 홈·대화 배경",
                _ => "색상만",
            };
            c.text(
                [rx + 37., mid + 2., right - 96., 19.],
                desc,
                MUTED,
                12,
                false,
                DT_LEFT,
            );
            if s.running[i] {
                c.fill([rx + right - 58., mid - 3.5, 7., 7.], 3.5, 0x16815c, 255);
                c.text(
                    [rx + right - 48., mid - 13., 44., 26.],
                    "실행 중",
                    MUTED,
                    12,
                    false,
                    DT_RIGHT,
                );
            } else {
                c.text(
                    [rx + right - 72., mid - 13., 68., 26.],
                    "실행 안 함",
                    MUTED,
                    12,
                    false,
                    DT_RIGHT,
                );
            }
        }
        c.fill([rx, top + row * 6., right, 1.], 0., LINE, 255);
    }
    c.fill([0., bottom, w, 1.], 0., LINE, 255);
    let background = video || s.picture.is_some();
    let extra = if background { 122. } else { 0. };
    if let Some(dir) = s.folder.as_ref().filter(|_| !s.busy()) {
        let width = w - 2. * pad - 324. - extra;
        c.text(
            [pad, bottom + foot / 2. - 23., width, 22.],
            &s.notice,
            INK,
            13,
            true,
            DT_LEFT,
        );
        c.text(
            [pad, bottom + foot / 2., width, 22.],
            &dir.to_string_lossy(),
            MUTED,
            12,
            false,
            DT_LEFT | DT_PATH_ELLIPSIS,
        );
        button(
            &mut c,
            s,
            Action::Setup,
            [w - pad - 300. - extra, bottom + foot / 2. - 18., 118., 36.],
            "앱에서 사용하기",
        )
    } else {
        let color = if s.error { 0x9a3443 } else { MUTED };
        c.text(
            [pad, bottom, w - 2. * pad - 186. - extra, foot],
            &s.notice,
            color,
            13,
            false,
            DT_LEFT,
        );
    }
    let label = if s.busy() {
        "처리 중".into()
    } else if s.mask == 0 {
        "테마 내보내기".into()
    } else {
        format!("앱 {}개에 내보내기", s.mask.count_ones())
    };
    button(
        &mut c,
        s,
        Action::Save,
        [w - pad - 164., bottom + foot / 2. - 22., 164., 44.],
        &label,
    );
    if background {
        let rect = [w - pad - 288., bottom + foot / 2. - 22., 112., 44.];
        let status = s.live.as_ref().map(|l| l.status);
        let text = match status {
            Some(crate::live::Status::Error(_)) => "배경 확인",
            Some(crate::live::Status::Showing(_)) => "배경 표시 중",
            Some(_) => "배경 대기 중",
            None => "실시간 배경",
        };
        c.fill(
            rect,
            10.,
            if status.is_some() { 0xe1e8fa } else { PAPER },
            255,
        );
        button(&mut c, s, Action::Background, rect, text)
    }
    c.present(s.window.hwnd() as _);
}
