//! Single event loop, no browser engine. File I/O and image processing are off
//! the UI thread. Save jobs finish before the process exits.
use crate::{
    canvas::{self, Box2},
    edit::{Effect, Slider},
    export, live, motion, register, target,
    theme::{self, Result, Theme},
};
use std::{path::PathBuf, sync::Arc, thread};
use tao::{
    dpi::{LogicalSize, PhysicalPosition},
    event::{ElementState, Event, MouseButton, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    keyboard::KeyCode,
    platform::windows::WindowExtWindows,
    window::{CursorIcon, Icon, Window, WindowBuilder},
};
use windows_sys::Win32::UI::Controls::Dialogs::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Background,
    Target(usize),
    Intensity(u8),
    Region(live::Area),
    Display,
    Shelf,
    Clear,
    Return,
    Page(bool),
    Choose(usize),
    Library,
    Preview,
    Remove,
    Photo,
    Canvas,
    Accent,
    All,
    App(usize),
    Keep,
    Details,
    Prefer,
    Profile(isize),
    Tune(Slider),
    PickEffect(Effect),
    Show,
    Save,
    Setup,
    Back,
    Destination(usize),
    Switch,
    Add,
}

enum Msg {
    Layer(u64, live::Status),
    Browse(Result<Vec<crate::library::Entry>>),
    Swatches(u64, Vec<(usize, [u32; 2])>),
    Added(usize, Result<()>),
    Preview(motion::Ticket, Option<Result<()>>),
    Ready(bool, Box<Result<(Theme, Option<tiny_skia::Pixmap>)>>),
    Saved(Result<PathBuf>),
}
enum Phase {
    Idle,
    Loading,
    Saving,
    Closing,
}
// Tao suppresses duplicate physical positions, including the first move
// after re-entry. Keep the coordinates, but never hit-test outside the window.
#[derive(Default)]
struct Pointer {
    last: Option<PhysicalPosition<f64>>,
    inside: bool,
}
impl Pointer {
    fn point(&self, scale: f64) -> Option<[f32; 2]> {
        if !self.inside {
            return None;
        }
        let p = self.last?.to_logical::<f32>(scale);
        Some([p.x, p.y])
    }
}
pub struct Studio {
    pub window: Window,
    pub active: Arc<Theme>,
    pub picture: Option<tiny_skia::Pixmap>,
    pub player: Option<Arc<motion::Slot>>,
    pub frame: Option<tiny_skia::Pixmap>,
    pub running: [bool; 6],
    pub mask: u8,
    pub backgrounds: bool,
    pub destination: usize,
    pub intensity: u8,
    pub area: [live::Area; 6],
    pub live: Option<live::Session>,
    pub live_error: bool,
    generation: u64,
    pub notice: String,
    pub error: bool,
    pub folder: Option<PathBuf>,
    pub shelf: Option<crate::library::Shelf>,
    search: crate::search::Handle,
    batch: u64,
    fetching: bool,
    pub setup: Option<usize>,
    pub details: bool,
    dirty: bool,
    pub registered: u8,
    pub hover: Option<Action>,
    pub focus: Option<Action>,
    pub controls: Vec<(Action, Box2)>,
    pointer: Pointer,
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
    let mut builder = EventLoopBuilder::<Msg>::with_user_event();
    let search = crate::search::install(&mut builder);
    let events = builder.build();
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
        player: None,
        frame: None,
        running,
        mask: mask.max(1),
        backgrounds: false,
        destination: 0,
        intensity: 12,
        // Some fresh installs expose no document bounds on the welcome screen.
        area: crate::target::IDS.map(|id| match id {
            "t3" | "paseo" => live::Area::Window,
            _ => live::Area::Reading,
        }),
        live: None,
        live_error: false,
        generation: 0,
        notice: String::new(),
        error: false,
        folder: None,
        setup: None,
        shelf: None,
        batch: 0,
        fetching: false,
        search,
        details: false,
        dirty: false,
        registered: 0,
        hover: None,
        focus: None,
        pointer: Pointer::default(),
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
                } else if app.replace_ok() {
                    *flow = ControlFlow::Exit
                }
            }
            Event::LoopDestroyed => {
                app.live = None;
            }
            Event::UserEvent(Msg::Layer(gen_id, state)) => {
                if gen_id == app.generation
                    && let Some(active) = &mut app.live
                {
                    active.status = state;
                    if !matches!(state, live::Status::Error(_)) {
                        app.running[active.app] = state != live::Status::Waiting;
                    }
                    app.redraw()
                }
            }
            Event::UserEvent(Msg::Browse(data)) => {
                app.phase = Phase::Idle;
                let field = |list| {
                    crate::search::Field::create(app.window.hwnd() as _, app.search.clone())
                        .map(|f| crate::library::Shelf::new(list, f))
                };
                match data.and_then(field) {
                    Ok(book) => {
                        app.batch += 1;
                        app.shelf = Some(book)
                    }
                    Err(_) => {
                        app.error = true;
                        app.notice = "보관함을 열지 못했습니다. 테마 파일을 직접 선택하세요.".into()
                    }
                }
                app.redraw()
            }
            Event::UserEvent(Msg::Swatches(batch, colors)) => {
                app.fetching = false;
                if let Some(b) = &mut app.shelf {
                    if app.batch == batch {
                        for (i, pair) in colors {
                            b.entries[i].colors = Some(pair);
                        }
                    }
                    app.redraw()
                }
            }
            Event::WindowEvent { event, .. } => app.input(event),
            Event::RedrawRequested(_) => {
                app.filter();
                crate::layout::draw(&mut app);
                app.swatches()
            }
            Event::UserEvent(Msg::Preview(ticket, result)) => app.playback(ticket, result),
            Event::UserEvent(Msg::Ready(replacing, data)) => {
                if replacing && data.is_ok() {
                    app.dirty = false
                }
                app.ready(*data)
            }
            Event::UserEvent(Msg::Added(index, result)) => {
                if matches!(app.phase, Phase::Closing) && result.is_ok() {
                    *flow = ControlFlow::Exit
                }
                app.phase = Phase::Idle;
                app.added(index, result)
            }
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
    fn stop(&mut self) {
        self.player = None;
        self.frame = None;
    }
    fn playback(&mut self, ticket: motion::Ticket, result: Option<Result<()>>) {
        let Some(slot) = ticket.upgrade() else { return };
        if !self
            .player
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(active, &slot))
        {
            return;
        }
        if self.window.is_minimized() {
            self.stop();
        } else if let Some(done) = result {
            self.player = None;
            if let Err(reason) = done {
                self.frame = None;
                self.folder = None;
                self.error = true;
                self.notice = match reason {
                    "changed" | "entry" | "integrity" => {
                        "원본이 달라졌습니다. 파일을 다시 열어 주세요."
                    }
                    "write" => "영상을 준비하지 못했습니다. 임시 폴더를 확인하세요.",
                    "open" | "storage" => "원본 영상을 찾을 수 없습니다. 저장 위치를 확인하세요.",
                    _ => "Windows에서 이 영상을 재생할 수 없습니다. 파일과 코덱을 확인하세요.",
                }
                .into()
            }
        } else if let Ok(mut pending) = slot.lock() {
            self.frame = pending.take();
        }
        self.redraw();
    }
    pub fn busy(&self) -> bool {
        !matches!(self.phase, Phase::Idle)
    }
    fn redraw(&self) {
        self.window.request_redraw()
    }
    fn hit(&self) -> Option<Action> {
        let point = self.pointer.point(self.window.scale_factor())?;
        self.controls
            .iter()
            .find(|(_, area)| canvas::contains(*area, point))
            .map(|item| item.0)
    }
    fn swatches(&mut self) {
        let Some(b) = &self.shelf else { return };
        if self.fetching {
            return;
        }
        let page = b
            .selected
            .iter()
            .skip(b.start)
            .take(b.capacity)
            .copied()
            .filter(|i| b.entries[*i].colors.is_none())
            .map(|i| (i, b.entries[i].clone()))
            .collect::<Vec<_>>();
        if page.is_empty() {
            return;
        }
        let done = self.proxy.clone();
        let batch = self.batch;
        self.fetching = true;
        thread::spawn(move || {
            let colors = page
                .into_iter()
                .map(|(i, e)| (i, e.swatch().unwrap_or([0xe1e5ee, 0xa7afbd])))
                .collect();
            let _ = done.send_event(Msg::Swatches(batch, colors));
        });
    }
    fn filter(&mut self) {
        if self
            .shelf
            .as_mut()
            .is_some_and(crate::library::Shelf::filter)
        {
            self.clear_focus()
        }
    }
    fn input(&mut self, event: WindowEvent) {
        use WindowEvent::*;
        match event {
            Focused(live) => {
                if live {
                    if self.shelf.is_none() {
                        self.running = running();
                    }
                    if let Some(b) = &self.shelf
                        && self.focus.is_none()
                    {
                        b.field.focus()
                    }
                }
                self.hover = if live { self.hit() } else { None };
                if !live {
                    self.pressed = None;
                }
                self.shift = false;
                self.redraw()
            }
            Resized(_) | ScaleFactorChanged { .. } => {
                if self.window.is_minimized() {
                    self.stop()
                }
                self.redraw()
            }
            CursorEntered { .. } | CursorMoved { .. } => {
                self.pointer.inside = true;
                if let CursorMoved { position, .. } = event {
                    self.pointer.last = Some(position);
                    if !self.busy()
                        && let Some(Action::Tune(slider)) = self.pressed
                    {
                        self.drag(
                            slider,
                            position.to_logical::<f32>(self.window.scale_factor()).x,
                        )
                    }
                }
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
                self.pointer.inside = false;
                self.hover = None;
                self.pressed = None;
                self.redraw()
            }
            MouseInput {
                button: MouseButton::Left,
                state,
                ..
            } if !self.busy() => {
                self.filter();
                self.focus = None;
                if state == ElementState::Pressed {
                    self.pressed = self.hit();
                    if let (Some(Action::Tune(slider)), Some([x, _])) =
                        (self.pressed, self.pointer.point(self.window.scale_factor()))
                    {
                        self.drag(slider, x)
                    }
                } else if self.pressed.take() == self.hit() {
                    self.act(self.hit())
                }
                self.redraw()
            }
            MouseWheel { delta, .. } if self.shelf.is_some() => {
                let dy = match delta {
                    tao::event::MouseScrollDelta::LineDelta(_, n) => n,
                    tao::event::MouseScrollDelta::PixelDelta(p) => p.y as f32 / 60.,
                    _ => return,
                };
                if let Some(b) = &mut self.shelf {
                    if dy * b.scroll < 0. {
                        b.scroll = 0.;
                    }
                    b.scroll += dy;
                    if b.scroll.abs() >= 1. {
                        b.scroll = 0.;
                        self.page(dy < 0.)
                    }
                }
            }
            ModifiersChanged(m) => self.shift = m.shift_key(),
            KeyboardInput {
                event,
                is_synthetic: false,
                ..
            } if event.state == ElementState::Pressed && !self.busy() => {
                self.filter();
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
                    KeyCode::Escape if self.shelf.is_some() => self.act(Some(Action::Return)),
                    KeyCode::PageDown if self.shelf.is_some() => self.page(true),
                    KeyCode::PageUp if self.shelf.is_some() => self.page(false),
                    KeyCode::ArrowDown | KeyCode::ArrowUp if self.shelf.is_some() => {
                        let keys: Vec<_> = self
                            .controls
                            .iter()
                            .filter_map(|&(k, _)| matches!(k, Action::Choose(_)).then_some(k))
                            .collect();
                        let i = keys.iter().position(|k| Some(*k) == self.focus);
                        let next = if event.physical_key == KeyCode::ArrowDown {
                            i.map_or(0, |n| n + 1)
                        } else {
                            i.unwrap_or(1).saturating_sub(1)
                        };
                        self.focus = keys.get(next).copied().or(self.focus)
                    }
                    KeyCode::Enter
                        if self.shelf.is_some() && self.focus.is_none() && !event.repeat =>
                    {
                        let key = self
                            .shelf
                            .as_ref()
                            .and_then(|b| b.selected.get(b.start))
                            .copied()
                            .map(Action::Choose);
                        self.act(key)
                    }
                    KeyCode::KeyF if self.shelf.is_some() => {
                        if let Some(book) = &self.shelf {
                            book.field.focus();
                            self.focus = None
                        }
                    }
                    KeyCode::Space | KeyCode::Enter if !event.repeat => self.act(self.focus),
                    KeyCode::Escape if self.backgrounds => self.act(Some(Action::Background)),
                    KeyCode::Escape if self.player.is_some() => self.stop(),
                    KeyCode::Escape if self.setup.is_some() => self.act(Some(Action::Back)),
                    KeyCode::Escape if self.details => self.act(Some(Action::Details)),
                    KeyCode::ArrowLeft | KeyCode::ArrowRight | KeyCode::Home | KeyCode::End => {
                        if let Some(Action::Tune(slider)) = self.focus {
                            let n = slider.step(&self.active);
                            let next = match event.physical_key {
                                KeyCode::ArrowLeft => n - 1,
                                KeyCode::ArrowRight => n + 1,
                                KeyCode::Home => 0,
                                _ => slider.end(),
                            };
                            self.tune(slider, next)
                        }
                    }
                    KeyCode::Escape => self.focus = None,
                    _ => return,
                }
                if self.focus.is_some()
                    && let Some(b) = &self.shelf
                {
                    b.field.focus_list()
                }
                self.redraw();
            }
            _ => {}
        }
    }
    fn page(&mut self, forward: bool) {
        if let Some(book) = &mut self.shelf {
            book.page(forward);
            book.field.focus();
            self.clear_focus();
            self.redraw()
        }
    }
    fn drag(&mut self, slider: Slider, x: f32) {
        if let Some((_, [left, _, w, _])) = self
            .controls
            .iter()
            .find(|(a, _)| *a == Action::Tune(slider))
        {
            let progress = ((x - left - 9.) / (w - 18.).max(1.)).clamp(0., 1.);
            self.tune(slider, (progress * slider.end() as f32).round() as i32)
        }
    }
    fn tune(&mut self, slider: Slider, n: i32) {
        if !slider.inherited(&self.active) && n.clamp(0, slider.end()) == slider.step(&self.active)
        {
            return;
        }
        if matches!(slider, Slider::Speed | Slider::Position(_)) {
            self.stop();
            self.live = None;
        }
        self.dirty = true;
        slider.set(Arc::make_mut(&mut self.active), n);
        self.reset();
        self.redraw()
    }
    fn clear_focus(&mut self) {
        self.controls.clear();
        self.pressed = None;
        self.focus = None;
        self.hover = None;
    }
    fn read(&mut self, replacing: bool, job: impl FnOnce() -> Result<Theme> + Send + 'static) {
        self.stop();
        self.clear_focus();
        self.phase = Phase::Loading;
        self.error = false;
        self.notice = "테마 불러오는 중".into();
        let done = self.proxy.clone();
        thread::spawn(move || {
            let data = job().map(|t| {
                let photo = t.photo.as_ref().and_then(canvas::photo);
                (t, photo)
            });
            let _ = done.send_event(Msg::Ready(replacing, Box::new(data)));
        });
    }
    fn replace_ok(&self) -> bool {
        !self.dirty
            || rfd::MessageDialog::new()
                .set_parent(&self.window)
                .set_title("CoSkin")
                .set_description("저장하지 않은 설정이 사라집니다. 편집을 끝내시겠어요?")
                .set_buttons(rfd::MessageButtons::YesNo)
                .show()
                == rfd::MessageDialogResult::Yes
    }
    fn load(&mut self, path: Option<PathBuf>, initial: bool) {
        let replacing = path.as_ref().is_none_or(|p| {
            p.extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("coskin"))
        }) || !self.active.profiles.is_empty();
        if replacing && !self.replace_ok() {
            return;
        }

        self.details = false;
        let mut next = Theme::palette(
            &self.active.canvas,
            Some(&self.active.ink),
            Some(&self.active.accent),
        );
        if !replacing {
            next.layers = self.active.layers;
        }
        self.read(replacing, move || match path {
            Some(path) => next.with_photo(&path),
            None => theme::home().and_then(|p| Theme::load(&p)).map_err(|e| {
                if initial && matches!(e, "library" | "binding" | "disabled") {
                    "empty"
                } else {
                    e
                }
            }),
        });
    }
    fn ready(&mut self, data: Result<(Theme, Option<tiny_skia::Pixmap>)>) {
        self.phase = Phase::Idle;
        match data {
            Ok((theme, photo)) => {
                self.live = None;
                self.live_error = false;
                self.active = Arc::new(theme);
                self.picture = photo;
                self.reset();
            }
            Err("empty") => self.notice = "테마 파일, 이미지 또는 영상을 선택하세요.".into(),
            Err(e) => {
                self.error = true;
                self.notice = match e {
                    "size" => "파일이 너무 큽니다. 더 작은 파일을 선택하세요.",
                    "storage" => "이 PC의 로컬 드라이브에서 파일을 선택하세요.",
                    "changed" => "원본 파일이 변경되었습니다. 다시 열어 주세요.",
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
        self.setup = None;
        self.registered = 0;
        self.folder = None;
        self.error = false;
        if self.mask & 1 == 0
            && let Some(source) = &mut Arc::make_mut(&mut self.active).source
        {
            source.keep = false;
        }
        let keep = self.active.source.as_ref().is_some_and(|s| s.keep);
        let t = &self.active;
        self.notice = if t.source.as_ref().is_some_and(|v| v.private) && self.mask & 1 != 0 {
            if keep {
                "현재 프로필과 영상만 저장합니다. 개별 설정은 제외됩니다."
            } else {
                "현재 프로필만 저장합니다. 개별 설정과 원본은 제외됩니다."
            }
            .into()
        } else if t.profiles.len() > 1 && self.mask & 1 != 0 {
            if keep {
                format!(
                    "Codex 기본 프로필  ·  {}    /    프로필 {}개 저장",
                    t.profiles[t.preferred].name,
                    t.profiles.len()
                )
            } else {
                "다른 앱에는 지금 보는 프로필의 색과 배경이 적용됩니다.".into()
            }
        } else {
            export_notice(self.mask, keep, t.origin).into()
        }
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
        let next = Theme::palette(base, Some(&theme.ink), Some(accent));
        let changed = next.accent != *accent;
        let old = Arc::make_mut(&mut self.active);
        self.dirty = true;
        old.canvas = next.canvas;
        old.ink = next.ink;
        old.accent = next.accent;
        self.reset();
        if changed && self.active.origin != "video" && self.mask != 0 {
            self.notice = "강조색이 바탕에 묻혀 더 잘 보이는 색으로 조정했습니다.".into()
        }
    }
    pub fn region(&self) -> live::Area {
        self.area[self.destination]
    }
    fn act(&mut self, action: Option<Action>) {
        use Action::*;
        let Some(key) = action else { return };
        if !self.controls.iter().any(|(a, _)| *a == key)
            && !matches!(key, Choose(i) if self.shelf.as_ref().is_some_and(|b|b.selected.get(b.start)==Some(&i)))
        {
            return;
        }
        if matches!(key, Photo | Remove | Canvas | Accent | Save) {
            self.stop();
        }
        match key {
            Background => {
                self.stop();
                self.backgrounds = !self.backgrounds;
                self.running = running();
                self.clear_focus();
            }
            Target(i) => {
                self.destination = i;
                if let Some(active) = &self.live
                    && active.app == i
                {
                    self.intensity = active.strength()
                }
                self.live_error = false;
            }
            Region(area) => {
                if !area.supported(self.destination) {
                    return;
                }
                self.area[self.destination] = area;
                if let Some(live) = self.live.as_ref()
                    && live.app == self.destination
                {
                    live.area(area)
                }
            }
            Intensity(n) => {
                self.intensity = n;
                if let Some(active) = &self.live
                    && active.app == self.destination
                {
                    active.intensity(n)
                }
            }
            Display => {
                let previous = self.live.take();
                let stop = previous.as_ref().is_some_and(|s| {
                    s.app == self.destination && !matches!(s.status, live::Status::Error(_))
                });
                drop(previous);
                self.generation += 1;
                self.live_error = false;
                self.clear_focus();
                if !stop {
                    self.stop();
                    let done = self.proxy.clone();
                    let id = self.generation;
                    match live::start(
                        self.destination,
                        self.intensity,
                        self.region(),
                        &self.active,
                        self.picture.as_ref(),
                        move |state| {
                            let _ = done.send_event(Msg::Layer(id, state));
                        },
                    ) {
                        Ok(s) => self.live = Some(s),
                        Err(_) => self.live_error = true,
                    }
                }
            }
            Details => {
                self.details = !self.details;
                self.clear_focus();
            }
            Prefer => {
                self.dirty = true;
                let t = Arc::make_mut(&mut self.active);
                t.preferred = t.selected;
                self.reset()
            }
            Profile(delta) => {
                let old = self.active.clone();
                let index = (old.selected as isize + delta).rem_euclid(old.profiles.len() as isize)
                    as usize;
                self.read(false, move || crate::package::select(&old, index))
            }
            PickEffect(effect) if self.active.layers.effect != effect => {
                self.dirty = true;
                Arc::make_mut(&mut self.active).layers.effect = effect;
                self.reset()
            }
            Setup => {
                self.stop();
                self.choose(self.mask.trailing_zeros() as usize)
            }
            Back => {
                self.controls.clear();
                self.pressed = None;
                self.setup = None;
                self.focus = None;
                self.error = false;
                self.notice = "저장 완료".into()
            }
            Destination(index) => self.choose(index),
            Add => self.add(),
            Switch => {
                if let Some(index) = self.setup
                    && !target::switch_to(index)
                {
                    self.running = running();
                    self.notice = "앱 창을 직접 열어 주세요.".into()
                }
            }
            Preview => {
                if self.player.is_some() {
                    self.stop()
                } else if let Some(source) = self.active.source.clone() {
                    self.live = None;
                    self.frame = None;
                    if self.error {
                        self.reset()
                    }
                    let done = self.proxy.clone();
                    self.player = Some(motion::start(
                        source,
                        self.active.layers.speed,
                        false,
                        move |ticket, result| {
                            let _ = done.send_event(Msg::Preview(ticket, result));
                        },
                    ));
                }
            }
            Shelf => {
                self.stop();
                self.clear_focus();
                self.phase = Phase::Loading;
                let done = self.proxy.clone();
                thread::spawn(move || {
                    let data = theme::home().and_then(|dir| crate::library::list(&dir));
                    let _ = done.send_event(Msg::Browse(data));
                });
            }
            Clear => {
                if let Some(b) = &self.shelf {
                    b.field.clear()
                }
                self.filter();
            }
            Return => {
                self.shelf = None;
                self.clear_focus();
            }
            Page(forward) => self.page(forward),
            Choose(i) => {
                if !self.replace_ok() {
                    return;
                }
                if let Some(book) = self.shelf.take() {
                    let Some(entry) = book.entries.get(i).cloned() else {
                        return;
                    };
                    self.details = false;
                    self.read(true, move || entry.open(&theme::home()?, None))
                }
            }
            Library => {
                self.load(None, false);
                if self.busy() {
                    self.shelf = None;
                }
            }
            Remove => {
                if !self.replace_ok() {
                    return;
                }
                self.dirty = false;
                self.live = None;
                self.clear_focus();
                let theme = Arc::make_mut(&mut self.active);
                theme.anchor = [0.5; 2];
                theme.selected = 0;
                theme.preferred = 0;
                theme.profiles.clear();
                theme.layers = Default::default();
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
                        "CoSkin / Image / Video",
                        &["coskin", "png", "jpg", "jpeg", "webp", "gif", "mp4", "webm"],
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
                if self.active.source.as_ref().is_some_and(|v| v.keep)
                    && let Some((i, p)) = self
                        .active
                        .profiles
                        .iter()
                        .enumerate()
                        .find(|(i, p)| *i != self.active.selected && p.incompatible)
                {
                    self.error = true;
                    self.notice = format!(
                        "프로필 {}의 변경을 저장할 수 없습니다. 해당 설정을 확인하세요.  ·  {}",
                        i + 1,
                        p.name
                    );
                    return;
                }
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
                if self.mask & 1 != 0
                    && (self.active.profiles.is_empty()
                        || self.active.source.as_ref().is_some_and(|v| v.keep))
                {
                    self.dirty = false
                }
                self.folder = Some(dir);
                self.choose(self.mask.trailing_zeros() as usize);
            }
            Err(reason) => {
                self.error = true;
                self.notice = match reason {
                    "private" => "개별 대화 설정이 있는 테마입니다. 원본 포함을 끄고 저장하세요.",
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
    fn choose(&mut self, index: usize) {
        if index >= 6 || self.mask & (1 << index) == 0 || self.folder.is_none() {
            return;
        }
        self.pressed = None;
        self.controls.clear();
        self.setup = Some(index);
        self.error = false;
        self.notice = if self.registered & (1 << index) != 0 {
            "추가됨 · 앱에서 적용"
        } else {
            "저장 완료"
        }
        .into();
        self.focus = Some(Action::Destination(index));
    }
    fn add(&mut self) {
        let (Some(index), Some(dir)) = (self.setup, &self.folder) else {
            return;
        };
        if self.mask & (1 << index) == 0 || self.registered & (1 << index) != 0 {
            return;
        }
        if matches!(index, 0 | 4) {
            let text = if index == 0 {
                std::ffi::OsString::from(export::codex_colors(&self.active))
            } else {
                dir.join("Paseo").into_os_string()
            };
            let result = register::copy(self.window.hwnd() as _, &text);
            self.added(index, result);
        } else {
            self.phase = Phase::Saving;
            self.focus = None;
            self.notice = "테마 추가 중".into();
            self.error = false;
            let theme = self.active.clone();
            let done = self.proxy.clone();
            thread::spawn(move || {
                let result = register::add(&theme, index);
                let _ = done.send_event(Msg::Added(index, result));
            });
        }
    }
    fn added(&mut self, index: usize, result: Result<()>) {
        self.error = result.is_err();
        self.pressed = None;
        self.controls.clear();
        self.notice = match result {
            Ok(()) if index == 0 => "색상 복사 완료",
            Ok(()) if index == 4 => "경로 복사 완료",
            Ok(()) => {
                self.registered |= 1 << index;
                "추가됨 · 앱에서 적용"
            }
            Err("conflict") => "같은 이름의 파일이나 연결된 폴더가 있어 그대로 두었습니다.",
            Err("partial") => "coskin.png만 남았습니다. 테마 폴더를 확인하세요.",
            Err("pending") => {
                "Orca에서 등록을 확인하세요. 원본은 홈의 .coskin- 폴더에 남겨뒀습니다."
            }
            Err("profile") => "별도 프로필을 사용 중입니다. 저장 폴더에서 직접 추가하세요.",
            Err("missing") => "기본 설정 폴더가 없습니다. 앱을 한 번 열고 다시 시도하세요.",
            Err("clipboard") => "클립보드를 사용할 수 없습니다.",
            Err("timeout" | "verify") => "앱에서 등록 여부를 확인하세요.",
            Err("orca") => "Orca 실행 상태와 플러그인을 확인하세요.",
            Err(_) => "저장 위치와 쓰기 권한을 확인하세요.",
        }
        .into();
        self.redraw()
    }
}

fn export_notice(mask: u8, keep: bool, origin: &str) -> &'static str {
    let original = keep && mask & 1 != 0;
    let poster = origin == "poster" && mask & 0b101010 != 0;
    match (mask, original, origin) {
        (0, _, _) => "내보낼 앱을 선택하세요.",
        (_, true, "poster") if poster => {
            "Codex에는 영상이, 이미지 지원 앱에는 포스터가 저장됩니다."
        }
        (1, true, "video" | "poster") => "Codex용 .coskin에 원본 영상을 저장합니다.",
        (_, true, "video" | "poster") => {
            "Codex에만 영상을 저장합니다. 다른 앱에는 색상만 저장합니다."
        }
        (_, false, "poster") if poster || mask & 1 != 0 => "영상 대신 포스터 이미지를 저장합니다.",
        (_, false, "video" | "poster") => "선택한 앱에는 색상만 내보냅니다.",
        (_, true, _) => "Codex 파일에는 모든 프로필과 원본 미디어도 포함됩니다.",
        _ => "내보낸 뒤 앱별로 테마를 추가할 수 있습니다.",
    }
}
#[cfg(test)]
mod tests {
    use super::export_notice as notice;
    #[test]
    fn reentry_without_motion_reuses_physical_coordinates_at_current_scale() {
        let mut pointer = super::Pointer::default();
        assert_eq!(pointer.point(1.), None);
        pointer.inside = true;
        pointer.last = Some(super::PhysicalPosition::new(825., 600.));
        assert_eq!(pointer.point(1.), Some([825., 600.]));
        pointer.inside = false;
        assert_eq!(pointer.point(1.), None);
        pointer.inside = true;
        assert_eq!(pointer.point(1.5), Some([550., 400.]));
    }
    #[test]
    fn export_notice_matches_selected_apps() {
        for mask in 0..64 {
            let text = notice(mask, true, "poster");
            assert_eq!(text.contains("Codex"), mask & 1 != 0);
            assert_eq!(text.contains("포스터"), mask & 0b101010 != 0);
            assert!(!notice(mask, true, "video").contains("포스터"));
            assert!(!notice(mask, false, "poster").contains("원본 영상"));
        }
    }
}
