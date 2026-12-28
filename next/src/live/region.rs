//! Optional Codex layout. Ask Windows for roles and rectangles only. Never
//! read a Name, Value, window title, automation ID or conversation content.
use crate::target::Target;
use std::{
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
    },
    time::{Duration, Instant},
};
use windows::Win32::{Foundation::HWND, System::Com::*, UI::Accessibility::*};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Area {
    #[default]
    Window,
    Margins,
    Sidebar,
}

// Client coordinates in physical pixels. Right and bottom are exclusive.
type Rect = [i32; 4];
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Clip {
    pub rect: Rect,
    pub holes: Vec<Rect>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Role {
    Main,
    Side,
    Bar,
    Group,
    Content,
    Popup,
}
fn role(s: &str) -> Role {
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
fn intersect(a: Rect, b: Rect) -> Option<Rect> {
    let r = [
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ];
    (r[2] > r[0] && r[3] > r[1]).then_some(r)
}

fn resolve(area: Area, [width, height]: [i32; 2], nodes: &[(Role, Rect)]) -> Option<Clip> {
    let client = [0, 0, width, height];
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
        });
    }
    // Require a centered content column as well as a separate toolbar.
    // With a narrow/split view, no real gutter is safer than a guessed one.
    let mut top = None;
    let mut column = 0;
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
            column = column.max(e - x);
        }
    }
    let rect = intersect(client, [l + 4, top? + 4, r - 6, b - 4])?;
    let guard = (w / 110).clamp(8, 30);
    let a = l + (w - column) / 2 - guard;
    let d = r - (w - column) / 2 + guard;
    if column == 0 || a - l < 36 || r - d < 36 {
        return None;
    }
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
    })
}

// Changes are hints only. Read no properties or identifiers on callback
// threads and retain no provider objects outside the survey's MTA.
#[windows::core::implement(IUIAutomationStructureChangedEventHandler)]
struct Changed(Weak<AtomicBool>);
impl IUIAutomationStructureChangedEventHandler_Impl for Changed_Impl {
    fn HandleStructureChangedEvent(
        &self,
        _: windows::core::Ref<IUIAutomationElement>,
        _: StructureChangeType,
        _: *const SAFEARRAY,
    ) -> windows::core::Result<()> {
        if let Some(flag) = self.0.upgrade() {
            flag.store(true, Ordering::Release);
        }
        Ok(())
    }
}
struct Watch {
    ui: IUIAutomation2,
    root: IUIAutomationElement,
    callback: IUIAutomationStructureChangedEventHandler,
}
impl Drop for Watch {
    fn drop(&mut self) {
        unsafe {
            let _ = self
                .ui
                .RemoveStructureChangedEventHandler(&self.root, &self.callback);
        }
    }
}
struct Registration {
    flag: Weak<AtomicBool>,
    watch: Option<Watch>,
    attempted: Instant,
}
struct Reader {
    ui: IUIAutomation2,
    cache: IUIAutomationCacheRequest,
    watches: Vec<Registration>,
}
impl Reader {
    fn init() -> windows::core::Result<Self> {
        unsafe {
            let ui: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
            ui.SetConnectionTimeout(700)?;
            ui.SetTransactionTimeout(750)?;
            let request = ui.CreateCacheRequest()?;
            request.SetAutomationElementMode(AutomationElementMode_None)?;
            request.SetTreeScope(TreeScope_Subtree)?;
            request.SetTreeFilter(&ui.CreateTrueCondition()?)?;
            for property in [UIA_AriaRolePropertyId, UIA_BoundingRectanglePropertyId] {
                request.AddProperty(property)?;
            }
            Ok(Self {
                ui,
                cache: request,
                watches: vec![],
            })
        }
    }
    fn listen(&self, job: &Query) -> windows::core::Result<Watch> {
        let callback: IUIAutomationStructureChangedEventHandler = Changed(job.flag.clone()).into();
        unsafe {
            let root = self.ui.ElementFromHandle(HWND(job.hwnd as _))?;
            self.ui
                .AddStructureChangedEventHandler(&root, TreeScope_Subtree, None, &callback)?;
            Ok(Watch {
                ui: self.ui.clone(),
                root,
                callback,
            })
        }
    }
    // Unsupported providers still get polling. Retry after startup races.
    fn watch(&mut self, job: &Query) {
        self.watches.retain(|w| {
            w.flag.strong_count() > 0
                && (w.watch.is_some() || w.attempted.elapsed() < Duration::from_secs(20))
        });
        if !self.watches.iter().any(|w| w.flag.ptr_eq(&job.flag)) {
            self.watches.push(Registration {
                flag: job.flag.clone(),
                watch: self.listen(job).ok(),
                attempted: Instant::now(),
            });
        }
    }
    fn read(&self, job: &Query) -> windows::core::Result<Option<Clip>> {
        let hwnd = job.hwnd as _;
        let [x, y, w, h] = job.rect;
        let mut pending = vec![(
            unsafe { self.ui.ElementFromHandleBuildCache(HWND(hwnd), &self.cache) }?,
            false,
        )];
        let mut nodes = Vec::new();
        let mut limit = 24_000;
        while let Some((el, in_doc)) = pending.pop() {
            unsafe {
                // Chromium's window and accessibility hosts can cover the entire
                // client and have no role. Only the document owns page controls.
                let name = el.CachedAriaRole()?.to_string();
                let inside = in_doc || name == "document";
                // Side-list labels can extend far past the viewport in UIA.
                // Keep the panel rectangle but skip its clipped descendants.
                if name != "complementary"
                    && let Ok(children) = el.GetCachedChildren()
                {
                    let n = children.Length()?;
                    if n < 0 || n > limit {
                        return Ok(None);
                    }
                    limit -= n;
                    for i in 0..n {
                        pending.push((children.GetElement(i)?, inside))
                    }
                }
                if !inside && role(&name) != Role::Popup {
                    continue;
                }
                let r = el.CachedBoundingRectangle()?;
                if let Some(rect) = intersect(
                    [0, 0, w, h],
                    [
                        r.left.saturating_sub(x),
                        r.top.saturating_sub(y),
                        r.right.saturating_sub(x),
                        r.bottom.saturating_sub(y),
                    ],
                ) {
                    let key = role(&name);
                    nodes.push((key, rect));
                }
            }
        }
        #[cfg(test)]
        println!(
            "pane scan {} ms, {} rectangles",
            job.started.elapsed().as_millis(),
            nodes.len()
        );
        Ok(resolve(job.area, [w, h], &nodes))
    }
}

struct Query {
    hwnd: usize,
    pid: u32,
    created: u64,
    rect: Rect,
    area: Area,
    started: Instant,
    flag: Weak<AtomicBool>,
    reply: SyncSender<Option<Clip>>,
}
impl Query {
    fn run(mut self, reader: &mut Reader) {
        if self.flag.strong_count() == 0 {
            return;
        }
        let hwnd = self.hwnd as _;
        let matches = || {
            Target::lookup(hwnd)
                .filter(|t| t.app == 0 && t.pid == self.pid && t.created == self.created)
                .and_then(|t| t.geometry())
        };
        let Some(rect) = matches().filter(|r| r[2..] == self.rect[2..]) else {
            let _ = self.reply.send(None);
            return;
        };
        if self.started.elapsed() >= Duration::from_millis(950) {
            return;
        }
        self.rect = rect;
        reader.watch(&self);
        let result = reader.read(&self);
        match matches() {
            // Dropping a stale or timed-out request preserves the prior
            // client-relative clip only until its original 3s deadline.
            Some(now) if now[2..] == rect[2..] => {
                if now != rect
                    || result
                        .as_ref()
                        .is_err_and(|e| e.code().0 as u32 == UIA_E_TIMEOUT)
                {
                    return;
                }
                let _ = self.reply.send(result.unwrap_or_default());
            }
            _ => {
                let _ = self.reply.send(None);
            }
        }
    }
}
// Only one reader per session. A slow provider can't block drawing or exit.
pub(super) struct Survey(SyncSender<Query>);
impl Survey {
    pub fn start() -> Option<Self> {
        let (tx, rx) = mpsc::sync_channel::<Query>(8);
        std::thread::Builder::new()
            .name("CoSkin layout".into())
            .spawn(move || {
                let mut initialized = false;
                let mut client = None;
                for query in rx {
                    if !initialized {
                        initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
                    }
                    if initialized && client.is_none() {
                        client = Reader::init().ok()
                    }
                    if let Some(reader) = client.as_mut() {
                        query.run(reader);
                    } else {
                        let _ = query.reply.send(None);
                    }
                }
                drop(client);
                if initialized {
                    unsafe { CoUninitialize() }
                }
            })
            .ok()?;
        Some(Self(tx))
    }
}

#[derive(Default)]
pub(super) struct Tracker {
    flag: Arc<AtomicBool>,
    mode: Option<(Area, i32, i32)>,
    failures: u8,
    last_hint: Option<Instant>,
    next: Option<Instant>,
    pending: Option<Receiver<Option<Clip>>>,
    started: Option<Instant>,
    sample: Option<(Instant, Clip)>,
}
impl Tracker {
    // React promptly to an isolated change. While text streams, do not
    // let repeated notifications turn into two full UIA tree reads per second.
    fn allow_hint(&self) -> bool {
        let burst = self
            .last_hint
            .is_some_and(|t| t.elapsed() < Duration::from_secs(2));
        let delay = match (burst, self.failures) {
            (false, _) => 520,
            (true, 0 | 1) => 1250,
            (true, _) => 2000,
        };
        self.started
            .is_none_or(|t| t.elapsed() >= Duration::from_millis(delay))
    }
    pub fn find(
        &mut self,
        survey: &Survey,
        target: Target,
        rect: Rect,
        area: Area,
    ) -> Option<&Clip> {
        let key = Some((area, rect[2], rect[3]));
        if self.mode != key {
            *self = Self {
                mode: key,
                flag: self.flag.clone(),
                ..Self::default()
            };
        }
        if let Some(rx) = &self.pending {
            match rx.try_recv() {
                Ok(result) => {
                    self.pending = None;
                    if self.sample.is_some() != result.is_some() {
                        self.last_hint = None;
                    }
                    self.sample = result.zip(self.started).map(|(c, t)| (t, c));
                    let delay = if self.sample.is_some() {
                        self.failures = 0;
                        1500
                    } else {
                        self.failures = self.failures.saturating_add(1);
                        match self.failures {
                            1 => 500,
                            2 => 1000,
                            3 => 2000,
                            _ => 5000,
                        }
                    };
                    self.next = Some(Instant::now() + Duration::from_millis(delay));
                }
                Err(mpsc::TryRecvError::Empty) => {}
                _ => {
                    self.pending = None;
                }
            }
        }
        let due = self.next.is_none_or(|t| Instant::now() >= t);
        let hint = super::surface::last_change();
        let refresh = hint
            .zip(self.started)
            .is_some_and(|(h, s)| h > s && h.elapsed() >= Duration::from_millis(160));
        let changed = self.flag.load(Ordering::Acquire);
        if self.pending.is_none() && (due || (refresh || changed) && self.allow_hint()) {
            self.flag.store(false, Ordering::Release);
            if !due {
                self.last_hint = Some(Instant::now());
                #[cfg(test)]
                println!("structure hint");
            }
            let (reply, rx) = mpsc::sync_channel(1);
            let started = Instant::now();
            self.started = Some(started);
            self.next = Some(started + Duration::from_millis(650));
            if survey
                .0
                .try_send(Query {
                    hwnd: target.hwnd as usize,
                    pid: target.pid,
                    created: target.created,
                    rect,
                    area,
                    started,
                    flag: Arc::downgrade(&self.flag),
                    reply,
                })
                .is_ok()
            {
                self.pending = Some(rx)
            }
        }
        self.sample
            .as_ref()
            .filter(|(t, _)| t.elapsed() < Duration::from_secs(3))
            .map(|v| &v.1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const WINDOW: [i32; 2] = [1680, 1091];
    const PAGE: [(Role, Rect); 5] = [
        (Role::Side, [0, 36, 353, 1091]),
        (Role::Main, [353, 36, 1680, 1091]),
        (Role::Bar, [359, 36, 1667, 82]),
        (Role::Group, [633, 0, 1401, 1091]),
        (Role::Content, [370, 511, 406, 662]),
    ];

    #[test]
    fn margins_exclude_header_column_and_timeline() {
        let p = resolve(Area::Margins, WINDOW, &PAGE).unwrap();
        let included = |x: i32, y: i32| {
            let hit = |[l, t, r, b]: Rect| x >= l && y >= t && x < r && y < b;
            hit(p.rect) && !p.holes.iter().copied().any(hit)
        };
        assert!(included(432, 340) && included(1530, 370));
        for (x, y) in [
            (22, 330),
            (354, 80),
            (392, 612),
            (660, 1080),
            (1383, 446),
            (1680, 400),
        ] {
            assert!(!included(x, y))
        }
        assert_eq!(
            resolve(Area::Sidebar, WINDOW, &PAGE).unwrap().rect,
            PAGE[0].1
        );
        let mut duplicate = PAGE.to_vec();
        duplicate.reverse();
        duplicate.extend(PAGE);
        assert_eq!(resolve(Area::Margins, WINDOW, &duplicate), Some(p))
    }
    #[test]
    fn missing_ambiguous_or_obstructed_never_falls_back_to_full_window() {
        for i in 1..4 {
            let mut partial = PAGE.to_vec();
            partial.remove(i);
            assert!(resolve(Area::Margins, WINDOW, &partial).is_none());
        }
        assert!(resolve(Area::Sidebar, WINDOW, &PAGE[1..]).is_none());
        for (k, r) in [
            (Role::Popup, [160, 120, 880, 720]),
            (Role::Main, [960, 36, 1680, 1091]),
            (Role::Content, [353, 36, 1680, 1091]),
        ] {
            let mut moved = PAGE.to_vec();
            moved.push((k, r));
            assert!(resolve(Area::Margins, WINDOW, &moved).is_none())
        }
    }
    #[test]
    fn overlapping_inspector_and_sidebar_never_receive_the_margin() {
        let mut page = PAGE.to_vec();
        page.push((Role::Side, [1480, 36, 1680, 1091]));
        let c = resolve(Area::Margins, WINDOW, &page).unwrap();
        assert!(c.rect[2] <= 1480);
        page.push((Role::Side, [353, 36, 650, 1091]));
        assert!(resolve(Area::Margins, WINDOW, &page).is_none())
    }
    #[test]
    fn failed_layout_uses_backoff_until_valid_again() {
        let target = Target {
            app: 0,
            hwnd: std::ptr::null_mut(),
            pid: 10,
            created: 42,
        };
        let (tx, rx) = mpsc::sync_channel(4);
        let survey = Survey(tx);
        let mut tracker = Tracker::default();
        let query = |t: &mut Tracker| {
            t.find(&survey, target, [0, 0, 1680, 1091], Area::Margins)
                .is_some()
        };
        for min_delay in [500, 1000, 2000, 5000, 5000] {
            tracker.next = None;
            assert!(!query(&mut tracker));
            rx.try_recv().unwrap().reply.send(None).unwrap();
            let start = Instant::now();
            assert!(!query(&mut tracker));
            assert!(
                tracker.next.unwrap().duration_since(start) >= Duration::from_millis(min_delay)
            );
            assert!(rx.try_recv().is_err());
        }
        tracker.next = None;
        assert!(!query(&mut tracker));
        rx.try_recv()
            .unwrap()
            .reply
            .send(resolve(Area::Margins, WINDOW, &PAGE))
            .unwrap();
        assert!(query(&mut tracker));
        assert_eq!(tracker.failures, 0);
    }
    #[test]
    fn repeated_structure_hints_cannot_override_the_retry_budget() {
        let mut t = Tracker {
            started: Some(Instant::now() - Duration::from_millis(800)),
            ..Tracker::default()
        };
        assert!(t.allow_hint());
        t.last_hint = Some(Instant::now());
        assert!(!t.allow_hint());
        t.started = Some(Instant::now() - Duration::from_millis(1400));
        assert!(t.allow_hint());
        t.failures = 2;
        assert!(!t.allow_hint());
        t.last_hint = Some(Instant::now() - Duration::from_secs(3));
        assert!(t.allow_hint());
    }
    #[test]
    fn layout_change_interrupts_backoff_once_and_drops_with_window() {
        let target = Target {
            app: 0,
            hwnd: std::ptr::null_mut(),
            pid: 10,
            created: 42,
        };
        let (tx, rx) = mpsc::sync_channel(2);
        let survey = Survey(tx);
        let mut tracker = Tracker::default();
        let check = |t: &mut Tracker| {
            assert!(
                t.find(&survey, target, [0, 0, 1680, 1091], Area::Margins)
                    .is_none()
            );
        };
        check(&mut tracker);
        let first = rx.try_recv().unwrap();
        first.reply.send(None).unwrap();
        check(&mut tracker);
        tracker.next = Some(Instant::now() + Duration::from_secs(5));
        tracker.flag.store(true, Ordering::Release);
        check(&mut tracker);
        assert!(rx.try_recv().is_err());
        tracker.started = Some(Instant::now() - Duration::from_secs(1));
        check(&mut tracker);
        let query = rx.try_recv().unwrap();
        assert!(first.flag.ptr_eq(&query.flag));
        assert!(!tracker.flag.load(Ordering::Acquire));
        check(&mut tracker);
        assert!(rx.try_recv().is_err());
        drop(tracker);
        assert!(query.flag.upgrade().is_none());
    }
    #[test]
    fn resize_or_mode_change_discards_old_replies() {
        let target = Target {
            app: 0,
            hwnd: std::ptr::null_mut(),
            created: 1,
            pid: 42,
        };
        let (tx, rx) = mpsc::sync_channel(4);
        let survey = Survey(tx);
        let mut track = Tracker::default();
        let first = [0, 0, 1680, 1091];
        let second = [0, 0, 1650, 1050];
        assert!(track.find(&survey, target, first, Area::Margins).is_none());
        let old = rx.try_recv().unwrap();
        assert!(track.find(&survey, target, second, Area::Margins).is_none());
        assert!(
            old.reply
                .send(resolve(Area::Margins, WINDOW, &PAGE))
                .is_err()
        );
        let next = rx.try_recv().unwrap();
        assert!(track.find(&survey, target, second, Area::Sidebar).is_none());
        assert!(next.reply.send(None).is_err());
        rx.try_recv()
            .unwrap()
            .reply
            .send(resolve(Area::Sidebar, WINDOW, &PAGE))
            .unwrap();
        assert!(track.find(&survey, target, second, Area::Sidebar).is_some());
        assert!(
            track
                .find(&survey, target, [45, 60, 1650, 1050], Area::Sidebar)
                .is_some()
        );
        assert!(rx.try_recv().is_err());
        track.sample.as_mut().unwrap().0 = Instant::now() - Duration::from_secs(5);
        assert!(track.find(&survey, target, second, Area::Sidebar).is_none());
    }
}
