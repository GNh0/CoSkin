//! Desktop window backgrounds are local, temporary and opt-in. No access to
//! the app's renderer, input stream, private settings or conversation text.
mod reading;
mod region;
mod surface;
use crate::{
    motion,
    package::Source,
    target,
    theme::{Result, Theme},
};
pub use region::Area;
use std::{
    ptr::null_mut,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicU8, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use surface::Layer;
pub use surface::preview;
use tiny_skia::Pixmap;
use windows_sys::Win32::{Foundation::*, System::Threading::*, UI::WindowsAndMessaging::*};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Waiting,
    Paused,
    Suspended,
    Locating,
    Loading,
    Showing(usize),
    Error(&'static str),
}

pub struct Session {
    pub app: usize,
    pub poster: Arc<OnceLock<Pixmap>>,
    alpha: Arc<AtomicU8>,
    area: Arc<AtomicU8>,
    pub status: Status,
    cancel: Arc<AtomicBool>,
    wake: Arc<Wake>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Session {
    pub fn strength(&self) -> u8 {
        self.alpha.load(Ordering::Acquire)
    }
    pub fn area(&self, area: Area) {
        if area.supported(self.app) {
            self.area.store(area as u8, Ordering::Release);
            self.wake.send();
        }
    }
    pub fn intensity(&self, percent: u8) {
        self.alpha.store(percent, Ordering::Release);
        self.wake.send();
    }
}
fn opacity(percent: u8, area: Area) -> u8 {
    if area == Area::Reading {
        return ((2 * u16::from(percent.clamp(6, 18)) + 6) * 255 / 100) as u8;
    }
    (u16::from(percent.clamp(4, 24)) * 255 / 100) as u8
}
impl Drop for Session {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
        self.wake.send();
        if let Some(job) = self.worker.take() {
            let _ = job.join();
        }
    }
}

// One coalescing signal for all movie frames and cancellation. Its handle
// lives as long as the last decoder callback, independent of thread IDs.
struct Wake(usize);
impl Wake {
    fn new() -> Result<Self> {
        let h = unsafe { CreateEventW(null_mut(), 0, 0, null_mut()) };
        if h.is_null() {
            return Err("event");
        }
        Ok(Self(h as usize))
    }
    fn send(&self) {
        unsafe {
            SetEvent(self.0 as HANDLE);
        }
    }
    fn wait(&self, timeout: u32) -> Result<()> {
        unsafe {
            if MsgWaitForMultipleObjectsEx(
                1,
                &(self.0 as HANDLE),
                timeout,
                QS_ALLINPUT,
                MWMO_INPUTAVAILABLE,
            ) == WAIT_FAILED
            {
                return Err("event");
            }
            let mut m = MSG::default();
            for _ in 0..96 {
                if PeekMessageW(&mut m, null_mut(), 0, 0, PM_REMOVE) == 0 {
                    break;
                }
                if m.message == WM_QUIT {
                    return Err("window");
                }
                DispatchMessageW(&m);
            }
        }
        Ok(())
    }
}
struct Scene {
    app: usize,
    alpha: Arc<AtomicU8>,
    area: Arc<AtomicU8>,
    anchor: [f32; 2],
    speed: f64,
    movie: Option<Source>,
    frame: Option<Pixmap>,
    poster: Arc<OnceLock<Pixmap>>,
    cancel: Arc<AtomicBool>,
    wake: Arc<Wake>,
}

pub fn start(
    app: usize,
    strength: u8,
    area: Area,
    t: &Theme,
    image: Option<&Pixmap>,
    notify: impl Fn(Status) + Send + 'static,
) -> Result<Session> {
    if !area.supported(app) || app >= target::APPS.len() || !(4..=24).contains(&strength) {
        return Err("settings");
    }
    let movie = matches!(t.origin, "video" | "poster")
        .then(|| t.source.clone())
        .flatten();
    if movie.is_none() && image.is_none() {
        return Err("media");
    }
    let wake = Arc::new(Wake::new()?);
    let cancel = Arc::new(AtomicBool::new(false));
    let alpha = Arc::new(AtomicU8::new(strength));
    let poster = Arc::new(OnceLock::new());
    let area = Arc::new(AtomicU8::new(area as u8));
    let scene = Scene {
        area: area.clone(),
        poster: poster.clone(),
        app,
        alpha: alpha.clone(),
        anchor: t.anchor,
        speed: t.layers.speed,
        frame: if movie.is_some() {
            None
        } else {
            image.cloned()
        },
        movie,
        cancel: cancel.clone(),
        wake: wake.clone(),
    };
    let worker = thread::Builder::new()
        .name("CoSkin windows".into())
        .spawn(move || {
            if let Err(e) = scene.run(&notify) {
                notify(Status::Error(e))
            }
        })
        .map_err(|_| "thread")?;
    Ok(Session {
        poster,
        app,
        alpha,
        area,
        cancel,
        wake,
        status: Status::Waiting,
        worker: Some(worker),
    })
}

impl Scene {
    fn run(mut self, notify: &impl Fn(Status)) -> Result<()> {
        let mut layers: Vec<Layer> = Vec::new();
        let mut survey = None;
        let mut lost_since = None;
        let mut scan_at = Instant::now();
        let mut player = None;
        let mut last = None;
        let mut applied = 0u8;
        let mut unavailable = false;
        let mut failure = None;
        let (tx, rx) = std::sync::mpsc::channel();
        #[cfg(test)]
        let mut record = Trace::new();
        while !self.cancel.load(Ordering::Acquire) {
            if Instant::now() >= scan_at {
                let targets: Vec<_> = target::scan()
                    .into_iter()
                    .filter(|t| t.app == self.app)
                    .take(8)
                    .collect();
                layers.retain(|layer| targets.contains(&layer.target));
                unavailable = false;
                for target in targets {
                    if !layers.iter().any(|l| l.target == target) {
                        match Layer::create(target) {
                            Ok(layer) => layers.push(layer),
                            Err(_) => unavailable = true,
                        }
                    }
                }
                scan_at = Instant::now() + Duration::from_millis(1100);
            }
            let area = match self.area.load(Ordering::Acquire) {
                x if x == Area::Reading as u8 => Area::Reading,
                x if x == Area::Margins as u8 => Area::Margins,
                x if x == Area::Sidebar as u8 => Area::Sidebar,
                _ => Area::Window,
            };
            if area == Area::Window || layers.is_empty() {
                survey = None;
            }
            let mut locating = false;
            let mut ready = false;
            let mut blocked = unavailable;
            let mut visible = 0;
            let mut fresh = false;
            if let Some(e) = failure.take() {
                return Err(e);
            }
            if let Some(slot) = &player {
                let slot: &Arc<motion::Slot> = slot;
                if let Some(img) = slot.lock().map_err(|_| "decode")?.take() {
                    self.poster.get_or_init(|| img.clone());
                    self.frame = Some(img);
                    fresh = true;
                }
            }
            let alpha = opacity(self.alpha.load(Ordering::Acquire), area);
            for layer in &mut layers {
                let Some(rect) = layer.target.geometry() else {
                    layer.reset();
                    continue;
                };
                if !layer.available(rect) {
                    layer.reset();
                    blocked = true;
                    continue;
                }
                if area != Area::Window && survey.is_none() {
                    survey = Some(region::Survey::start(self.wake.clone()).ok_or("layout")?);
                }
                if !layer.select(survey.as_ref(), rect, area) {
                    layer.hide();
                    locating = true;
                    continue;
                }
                if let Some(frame) = &self.frame {
                    if layer
                        .sync(rect, frame, self.anchor, alpha, fresh || alpha != applied)
                        .is_err()
                    {
                        layer.defer();
                        blocked = true;
                        continue;
                    }
                    if layer.visible {
                        visible += 1;
                    } else {
                        blocked = true;
                    }
                }
                ready = true;
            }
            applied = alpha;
            if !ready && !locating {
                survey = None;
            }
            if !ready {
                let since = *lost_since.get_or_insert_with(Instant::now);
                if (!locating || since.elapsed() >= Duration::from_secs(5))
                    && player.take().is_some()
                {
                    self.frame = None
                }
            } else {
                lost_since = None;
            }
            if ready
                && let Some(source) = &self.movie
                && player.is_none()
            {
                let wake = self.wake.clone();
                let done = tx.clone();
                player = Some(motion::start(
                    source.clone(),
                    self.speed,
                    true,
                    move |ticket, result| {
                        if let Some(value) = result {
                            let _ = done.send((ticket, value));
                        }
                        wake.send();
                    },
                ))
            }
            while let Ok((ticket, result)) = rx.try_recv() {
                if let Some(current) = player.as_ref()
                    && ticket.ptr_eq(&Arc::downgrade(current))
                {
                    failure = Some(result.err().unwrap_or("decode"));
                }
            }
            let state = if visible == 0 && locating {
                Status::Locating
            } else if visible == 0 && blocked {
                Status::Suspended
            } else if layers.is_empty() {
                Status::Waiting
            } else if !ready {
                Status::Paused
            } else if visible > 0 {
                Status::Showing(visible)
            } else {
                Status::Loading
            };
            if last != Some(state) {
                notify(state);
                last = Some(state)
            }
            #[cfg(test)]
            if fresh {
                record.advance(
                    self.frame.as_ref(),
                    layers.iter().filter(|l| l.verified()).count(),
                )
            }
            self.wake.wait(if layers.is_empty() {
                1100
            } else if ready {
                65
            } else {
                260
            })?
        }
        Ok(())
    }
}

#[cfg(test)]
struct Trace {
    start: Instant,
    stamp: Instant,
    last: Option<u64>,
    changed: u64,
    missed: u64,
    peak: u128,
    frames: u64,
}
#[cfg(test)]
impl Trace {
    fn new() -> Self {
        Self {
            start: Instant::now(),
            stamp: Instant::now(),
            last: None,
            changed: 0,
            missed: 0,
            peak: 0,
            frames: 0,
        }
    }
    fn advance(&mut self, frame: Option<&Pixmap>, visible: usize) {
        // The warm interval may have ended after we received a new frame.
        let Some(frame) = frame else { return };
        let frames = self.frames + 1;
        let now = Instant::now();
        let sample = frame
            .data()
            .iter()
            .step_by(503)
            .fold(0u64, |sum, x| sum.rotate_left(5) ^ *x as u64);
        self.changed += u64::from(self.last.is_some_and(|n| n != sample));
        self.last = Some(sample);
        self.missed += u64::from(visible == 0);
        if frames == 1 {
            self.start = now
        } else {
            self.peak = self.peak.max((now - self.stamp).as_millis());
        }
        self.stamp = now;
        self.frames = frames;
        if frames == 1 || frames.is_multiple_of(100) {
            self.flush()
        }
    }
    fn flush(&self) {
        println!(
            "live ms={} frames={} changed={} missing={} gap={}",
            (self.stamp - self.start).as_millis(),
            self.frames,
            self.changed,
            self.missed,
            self.peak
        )
    }
}
#[cfg(test)]
impl Drop for Trace {
    fn drop(&mut self) {
        self.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trace_handles_decoder_release_on_the_same_tick_as_a_new_frame() {
        let mut trace = Trace::new();
        let frame = Pixmap::new(2, 2).unwrap();
        trace.advance(Some(&frame), 1);
        trace.advance(None, 0);
        assert_eq!((trace.frames, trace.missed), (1, 0));
        trace.advance(Some(&frame), 0);
        trace.advance(Some(&frame), 1);
        assert_eq!((trace.frames, trace.missed), (3, 1));
    }
    #[test]
    #[ignore = "explicit local app and media required"]
    fn real_window() {
        use std::env;
        let app = env::var("COSKIN_WINDOW").unwrap();
        let id = target::IDS.iter().position(|s| *s == app).unwrap();
        assert!(
            target::scan()
                .iter()
                .any(|t| t.app == id && t.geometry().is_some())
        );
        let path = env::var_os("COSKIN_MOVIE").unwrap();
        let t = if path == "current" {
            Theme::load(&crate::theme::home().unwrap()).unwrap()
        } else {
            Theme::from_file(std::path::Path::new(&path)).unwrap()
        };
        let (tx, rx) = std::sync::mpsc::channel();
        let start_at = Instant::now();
        let image = t.photo.as_ref().and_then(crate::canvas::photo);
        let area = match env::var("COSKIN_AREA").as_deref() {
            Ok("reading") => Area::Reading,
            Ok("margins") => Area::Margins,
            Ok("sidebar") => Area::Sidebar,
            Err(_) | Ok("window") => Area::Window,
            _ => panic!("unknown area"),
        };
        let session = start(id, 6, area, &t, image.as_ref(), move |e| {
            println!("{:?} {e:?}", start_at.elapsed());
            tx.send(e).unwrap()
        })
        .unwrap();
        let seconds = env::var("COSKIN_SECONDS").unwrap().parse::<u64>().unwrap();
        thread::sleep(Duration::from_secs(seconds));
        drop(session);
        let history = rx.iter().collect::<Vec<_>>();
        assert!(
            history.iter().any(|s| matches!(s, Status::Showing(_))),
            "{history:?}"
        );
        assert!(
            history.iter().all(|s| !matches!(s, Status::Error(_))),
            "{history:?}"
        )
    }
}
