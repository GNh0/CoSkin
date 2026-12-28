//! Single event loop, no browser engine. File I/O and image processing are off
//! the UI thread. Save jobs finish before the process exits.
use crate::{
    canvas::{self, Box2},
    export, target,
    theme::{self, Result, Theme},
};
use std::{path::PathBuf, sync::Arc, thread};
use tao::{
    dpi::LogicalSize,
    event::{ElementState, Event, MouseButton, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    keyboard::KeyCode,
    platform::windows::WindowExtWindows,
    window::{CursorIcon, Icon, Window, WindowBuilder},
};
use windows_sys::Win32::UI::Controls::Dialogs::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Library,
    Remove,
    Photo,
    Canvas,
    Accent,
    All,
    App(usize),
    Keep,
    Show,
    Save,
}

enum Msg {
    Ready(Result<(Theme, Option<tiny_skia::Pixmap>)>),
    Saved(Result<PathBuf>),
}
enum Phase {
    Idle,
    Loading,
    Saving,
    Closing,
}
pub struct Studio {
    pub window: Window,
    pub active: Arc<Theme>,
    pub picture: Option<tiny_skia::Pixmap>,
    pub running: [bool; 6],
    pub mask: u8,
    pub notice: String,
    pub error: bool,
    pub folder: Option<PathBuf>,
    pub hover: Option<Action>,
    pub focus: Option<Action>,
    pub controls: Vec<(Action, Box2)>,
    pointer: Option<[f32; 2]>,
    pressed: Option<Action>,
    shift: bool,
    palette: [u32; 16],
    phase: Phase,
    proxy: EventLoopProxy<Msg>,
}
fn export_name(root: PathBuf) -> Result<PathBuf> {
    for i in 1..=1000 {
        let dir = root.join(if i == 1 {
            "CoSkin".into()
        } else {
            format!("CoSkin {i}")
        });
        if !dir.try_exists().map_err(|_| "folder")? {
            return Ok(dir);
        }
    }
    Err("folder")
}
fn explorer() -> Option<PathBuf> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    let mut buf = [0u16; 512];
    let len = unsafe {
        windows_sys::Win32::System::SystemInformation::GetWindowsDirectoryW(
            buf.as_mut_ptr(),
            buf.len() as u32,
        )
    } as usize;
    if len == 0 || len >= buf.len() {
        return None;
    }
    Some(PathBuf::from(OsString::from_wide(&buf[..len])).join("explorer.exe"))
}
fn running() -> [bool; 6] {
    let mut flags = [false; 6];
    for t in target::scan() {
        flags[t.app] = true;
    }
    flags
}

pub fn open() -> Result<()> {
    let events = EventLoopBuilder::<Msg>::with_user_event().build();
    let img = image::load_from_memory(include_bytes!("../../assets/coskin-preview.png"))
        .map_err(|_| "icon")?
        .thumbnail(64, 64);
    let icon = Icon::from_rgba(img.to_rgba8().into_raw(), img.width(), img.height()).ok();
    let window = WindowBuilder::new()
        .with_title("CoSkin")
        .with_window_icon(icon)
        .with_inner_size(LogicalSize::new(940., 643.))
        .with_min_inner_size(LogicalSize::new(720., 525.))
        .with_max_inner_size(LogicalSize::new(1280., 840.))
        .build(&events)
        .map_err(|_| "window")?;
    let running = running();
    let mask = running
        .iter()
        .enumerate()
        .fold(0, |acc, (i, open)| acc | ((*open as u8) << i));
    let mut app = Studio {
        window,
        proxy: events.create_proxy(),
        active: Arc::new(Theme::palette("#1c2839", Some("#ecf2fe"), None)),
        picture: None,
        running,
        mask: mask.max(1),
        notice: String::new(),
        error: false,
        folder: None,
        hover: None,
        focus: None,
        pointer: None,
        pressed: None,
        shift: false,
        controls: Vec::new(),
        palette: [0xffffff; 16],
        phase: Phase::Idle,
    };
    app.load(None, true);
    events.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if matches!(app.phase, Phase::Saving | Phase::Closing) {
                    app.phase = Phase::Closing;
                } else {
                    *flow = ControlFlow::Exit
                }
            }
            Event::WindowEvent { event, .. } => app.input(event),
            Event::RedrawRequested(_) => crate::layout::draw(&mut app),
            Event::UserEvent(Msg::Ready(data)) => app.ready(data),
            Event::UserEvent(Msg::Saved(result)) => {
                if matches!(app.phase, Phase::Closing) && result.is_ok() {
                    *flow = ControlFlow::Exit
                }
                app.saved(result)
            }
            _ => {}
        }
    })
}

impl Studio {
    pub fn busy(&self) -> bool {
        !matches!(self.phase, Phase::Idle)
    }
    fn redraw(&self) {
        self.window.request_redraw()
    }
    fn hit(&self) -> Option<Action> {
        let point = self.pointer?;
        self.controls
            .iter()
            .find(|(_, area)| canvas::contains(*area, point))
            .map(|item| item.0)
    }
    fn input(&mut self, event: WindowEvent) {
        use WindowEvent::*;
        match event {
            Focused(live) => {
                if live {
                    self.running = running();
                }
                self.hover = if live { self.hit() } else { None };
                if !live {
                    self.pressed = None;
                }
                self.shift = false;
                self.redraw()
            }
            Resized(_) | ScaleFactorChanged { .. } => self.redraw(),
            CursorMoved { position, .. } => {
                let pos = position.to_logical::<f32>(self.window.scale_factor());
                self.pointer = Some([pos.x, pos.y]);
                let hover = self.hit();
                if hover != self.hover {
                    self.hover = hover;
                    self.window.set_cursor_icon(if hover.is_some() {
                        CursorIcon::Hand
                    } else {
                        CursorIcon::Default
                    });
                    self.redraw()
                }
            }
            CursorLeft { .. } => {
                self.pointer = None;
                self.hover = None;
                self.pressed = None;
                self.redraw()
            }
            MouseInput {
                button: MouseButton::Left,
                state,
                ..
            } if !self.busy() => {
                self.focus = None;
                if state == ElementState::Pressed {
                    self.pressed = self.hit()
                } else if self.pressed.take() == self.hit() {
                    self.act(self.hit())
                }
                self.redraw()
            }
            ModifiersChanged(m) => self.shift = m.shift_key(),
            KeyboardInput {
                event,
                is_synthetic: false,
                ..
            } if event.state == ElementState::Pressed && !self.busy() => {
                match event.physical_key {
                    KeyCode::Tab if !self.controls.is_empty() => {
                        let len = self.controls.len();
                        let prev = self
                            .controls
                            .iter()
                            .position(|(key, _)| Some(*key) == self.focus);
                        let index = if self.shift {
                            (prev.unwrap_or(0) + len - 1) % len
                        } else {
                            prev.map_or(0, |i| (i + 1) % len)
                        };
                        self.focus = Some(self.controls[index].0);
                    }
                    KeyCode::Space | KeyCode::Enter if !event.repeat => self.act(self.focus),
                    KeyCode::Escape => self.focus = None,
                    _ => return,
                }
                self.redraw();
            }
            _ => {}
        }
    }
    fn load(&mut self, path: Option<PathBuf>, initial: bool) {
        self.phase = Phase::Loading;
        self.folder = None;
        self.error = false;
        self.notice = "테마 불러오는 중".into();
        let done = self.proxy.clone();
        let next = Theme::palette(
            &self.active.canvas,
            Some(&self.active.ink),
            Some(&self.active.accent),
        );
        thread::spawn(move || {
            let data = match path {
                Some(path) => next.with_photo(&path),
                None => theme::home().and_then(|p| Theme::load(&p)).map_err(|e| {
                    if initial && matches!(e, "library" | "binding" | "disabled") {
                        "empty"
                    } else {
                        e
                    }
                }),
            }
            .map(|t| {
                let photo = t.photo.as_ref().and_then(canvas::photo);
                (t, photo)
            });
            let _ = done.send_event(Msg::Ready(data));
        });
    }
    fn ready(&mut self, data: Result<(Theme, Option<tiny_skia::Pixmap>)>) {
        self.phase = Phase::Idle;
        match data {
            Ok((theme, photo)) => {
                self.active = Arc::new(theme);
                self.picture = photo;
                self.reset();
            }
            Err("empty") => self.notice = ".coskin 파일이나 이미지를 선택할 수 있습니다.".into(),
            Err(e) => {
                self.error = true;
                self.notice = match e {
                    "size" => "파일이 너무 큽니다. 더 작은 파일을 선택하세요.",
                    "storage" => "이 PC의 로컬 드라이브에서 파일을 선택하세요.",
                    "integrity" => "원본과 다른 파일입니다. 다른 테마를 선택하세요.",
                    "revision" => "선택한 테마의 버전 파일을 찾을 수 없습니다.",
                    "media" | "open" => "배경 파일을 열 수 없습니다. 저장 위치를 확인하세요.",
                    "disabled" | "binding" | "library" => {
                        "현재 테마가 없습니다. 파일을 선택해 주세요."
                    }
                    _ => "불러오지 못했습니다. 다른 파일을 선택해 주세요.",
                }
                .into()
            }
        }
        self.redraw()
    }
    fn reset(&mut self) {
        self.folder = None;
        self.error = false;
        if self.mask & 1 == 0
            && let Some(source) = &mut Arc::make_mut(&mut self.active).source
        {
            source.keep = false;
        }
        let keep = self.active.source.as_ref().is_some_and(|s| s.keep);
        self.notice = if self.mask == 0 {
            "내보낼 앱을 선택하세요."
        } else if self.active.origin == "missing" {
            match (keep, self.mask) {
                (true, 1) => "Codex용 .coskin에 원본 영상을 저장합니다.",
                (true, _) => "Codex에만 영상이 저장됩니다. 다른 앱에는 색상만 저장됩니다.",
                (false, _) => "영상은 제외하고 색상만 저장합니다.",
            }
        } else if keep {
            "Codex 파일에는 모든 프로필과 원본 미디어도 포함됩니다."
        } else if self.active.origin == "poster" {
            "영상 대신 미리보기 이미지를 사용합니다."
        } else {
            "저장한 파일을 각 앱에서 불러오세요."
        }
        .into()
    }
    fn color(&mut self, bg: bool) {
        let theme = &self.active;
        let start = if bg { &theme.canvas } else { &theme.accent };
        let mut c = CHOOSECOLORW {
            lStructSize: std::mem::size_of::<CHOOSECOLORW>() as u32,
            hwndOwner: self.window.hwnd() as _,
            rgbResult: canvas::bgr(canvas::rgb(start)),
            lpCustColors: self.palette.as_mut_ptr(),
            Flags: CC_RGBINIT | CC_FULLOPEN,
            ..Default::default()
        };
        // ChooseColor is synchronous. The custom colours array stays alive.
        if unsafe { ChooseColorW(&mut c) } == 0 {
            return;
        }
        let color = format!("#{:06x}", canvas::bgr(c.rgbResult));
        let (base, accent) = if bg {
            (&color, &theme.accent)
        } else {
            (&theme.canvas, &color)
        };
        let mut next = Theme::palette(base, Some(&theme.ink), Some(accent));
        let changed = next.accent != *accent;
        let old = Arc::make_mut(&mut self.active);
        next.photo = old.photo.take();
        next.anchor = old.anchor;
        next.origin = old.origin;
        next.source = old.source.take();
        next.filename = std::mem::take(&mut old.filename);
        *old = next;
        self.reset();
        if changed && self.active.origin != "missing" && self.mask != 0 {
            self.notice = "강조색이 바탕에 묻혀 더 잘 보이는 색으로 조정했습니다.".into()
        }
    }
    fn act(&mut self, action: Option<Action>) {
        use Action::*;
        let Some(key) = action else { return };
        if !self.controls.iter().any(|(a, _)| *a == key) {
            return;
        }
        match key {
            Library => self.load(None, false),
            Remove => {
                let theme = Arc::make_mut(&mut self.active);
                theme.photo = None;
                theme.source = None;
                theme.filename.clear();
                theme.origin = "palette";
                self.picture = None;
                self.reset()
            }
            Photo => {
                if let Some(file) = rfd::FileDialog::new()
                    .set_parent(&self.window)
                    .add_filter(
                        "CoSkin / Image",
                        &["coskin", "png", "jpg", "jpeg", "webp", "gif"],
                    )
                    .pick_file()
                {
                    self.load(Some(file), false)
                }
            }
            Canvas | Accent => self.color(key == Canvas),
            All => {
                self.mask = if self.mask == 63 { 0 } else { 63 };
                self.reset()
            }
            App(i) => {
                self.mask ^= 1 << i;
                self.reset()
            }
            Keep => {
                if let Some(source) = &mut Arc::make_mut(&mut self.active).source {
                    source.keep = !source.keep;
                }
                self.reset()
            }
            Save if self.mask != 0 => {
                let Some(root) = rfd::FileDialog::new()
                    .set_parent(&self.window)
                    .set_title("테마를 저장할 폴더 선택")
                    .pick_folder()
                else {
                    return;
                };
                self.phase = Phase::Saving;
                self.error = false;
                self.notice = "테마 저장 중".into();
                let active = self.active.clone();
                let mask = self.mask;
                let done = self.proxy.clone();
                thread::spawn(move || {
                    let result = export_name(root).and_then(|dir| {
                        export::bundle(&active, &dir, mask)?;
                        Ok(dir)
                    });
                    let _ = done.send_event(Msg::Saved(result));
                });
            }
            Show => {
                if let (Some(dir), Some(exe)) = (&self.folder, explorer()) {
                    use std::os::windows::process::CommandExt;
                    if dir.is_dir() {
                        let mut quoted = std::ffi::OsString::from("\"");
                        quoted.push(dir);
                        quoted.push("\"");
                        let _ = std::process::Command::new(exe).raw_arg(quoted).spawn();
                    }
                }
            }
            _ => {}
        }
    }
    fn saved(&mut self, result: Result<PathBuf>) {
        self.phase = Phase::Idle;
        self.reset();
        match result {
            Ok(dir) => {
                self.notice = "저장 완료".into();
                self.folder = Some(dir)
            }
            Err(reason) => {
                self.error = true;
                self.notice = match reason {
                    "unmapped" => {
                        "원본에 새 색을 적용할 수 없습니다. 원본 포함을 끄고 다시 저장하세요."
                    }
                    "changed" => "원본이 변경됐습니다. 파일을 다시 열어 주세요.",
                    "open" | "storage" => {
                        "원본 파일을 열 수 없습니다. 파일 위치와 드라이브 연결을 확인하세요."
                    }
                    "locked" => {
                        "저장 폴더에 접근할 수 없습니다. 사용 중인 앱과 쓰기 권한을 확인하세요."
                    }
                    "integrity" | "entry" | "files" | "archive" => {
                        "원본 파일을 확인할 수 없어 저장을 중단했습니다."
                    }
                    "size" => "저장할 테마가 용량 제한을 넘었습니다.",
                    _ => "저장하지 못했습니다. 다른 폴더를 선택하세요.",
                }
                .into()
            }
        }
        self.redraw()
    }
}
