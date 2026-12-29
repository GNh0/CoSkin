//! Optional layout. Ask Windows for roles, control types and rectangles only. Never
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
mod accessibility;
mod geometry;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Area {
    #[default]
    Window,
    Reading,
    Margins,
    Sidebar,
}
impl Area {
    pub fn supported(self, app: usize) -> bool {
        app == 0 || matches!(self, Self::Window | Self::Reading)
    }
}

// Client coordinates in physical pixels. Right and bottom are exclusive.
type Rect = [i32; 4];
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Clip {
    pub rect: Rect,
    pub holes: Vec<Rect>,
    pub soft: bool,
}
struct Query {
    app: usize,
    hwnd: usize,
    pid: u32,
    created: u64,
    rect: Rect,
    area: Area,
    started: Instant,
    flag: Weak<AtomicBool>,
    reply: SyncSender<Option<Clip>>,
}
// Only one reader per session. A slow provider can't block drawing or exit.
pub(super) struct Survey(SyncSender<Query>);
impl Survey {
    pub fn start(wake: Arc<super::Wake>) -> Option<Self> {
        let (tx, rx) = mpsc::sync_channel::<Query>(8);
        std::thread::Builder::new()
            .name("CoSkin layout".into())
            .spawn(move || accessibility::serve(rx, wake))
            .ok()?;
        Some(Self(tx))
    }
}

#[derive(Default)]
pub(super) struct Tracker {
    flag: Arc<AtomicBool>,
    mode: Option<(Area, i32, i32)>,
    failures: u8,
    confirmed: bool,
    dimmed: bool,
    clear_since: Option<Instant>,
    last_hint: Option<Instant>,
    resized: bool,
    next: Option<Instant>,
    pending: Option<Receiver<Option<Clip>>>,
    started: Option<Instant>,
    sample: Option<(Instant, Clip)>,
}
impl Tracker {
    pub fn strength(&self, alpha: u8) -> u8 {
        if self.dimmed {
            return alpha.min(15);
        }
        match self.clear_since {
            Some(t) if t.elapsed().as_millis() < 240 => {
                let t = t.elapsed().as_millis().min(240) as u16;
                (15 + (alpha.saturating_sub(15) as u16) * t / 240) as u8
            }
            _ => alpha,
        }
    }
    fn backoff(&mut self) {
        self.failures = self.failures.saturating_add(1);
        let delay = match self.failures {
            1 => 500,
            2 => 1000,
            3 => 2000,
            _ => 5000,
        };
        self.next = Some(Instant::now() + Duration::from_millis(delay));
    }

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
            // Drop any old clip immediately. A pure move keeps client-relative bounds.
            *self = Self {
                mode: key,
                resized: self.mode.is_some_and(|(_, w, h)| [w, h] != rect[2..]),
                flag: self.flag.clone(),
                ..Self::default()
            };
        }
        if let Some(rx) = &self.pending {
            match rx.try_recv() {
                Ok(result) => {
                    self.pending = None;
                    if area == Area::Reading {
                        if result.is_none() {
                            self.confirmed = false;
                        } else if !self.confirmed {
                            self.confirmed = true;
                            self.next = Some(Instant::now() + Duration::from_millis(100));
                            return None;
                        } else if self.dimmed {
                            self.dimmed = false;
                            self.clear_since = Some(Instant::now());
                        }
                    }
                    // A single fast retry for an incomplete resize. Permanent
                    // failures and unsupported layouts still use the normal backoff.
                    if std::mem::take(&mut self.resized) && result.is_none() {
                        self.next = Some(Instant::now() + Duration::from_millis(175));
                        return None;
                    }
                    if self.sample.is_some() != result.is_some() {
                        self.last_hint = None;
                    }
                    self.sample = result.zip(self.started).map(|(c, t)| (t, c));
                    if self.sample.is_some() {
                        self.failures = 0;
                        self.next = Some(Instant::now() + Duration::from_millis(1500));
                    } else {
                        self.backoff();
                    }
                }
                Err(mpsc::TryRecvError::Empty) => {}
                Err(mpsc::TryRecvError::Disconnected) => {
                    // The worker timed out or the window moved during a read.
                    // Keep the previous clip's expiry. Retry from completion,
                    // not from when the slow request started.
                    self.pending = None;
                    if area == Area::Reading {
                        self.dimmed = true;
                        self.confirmed = false;
                        self.sample = None;
                    }
                    self.started = Some(Instant::now());
                    self.backoff();
                }
            }
        }
        let due = self.next.is_none_or(|t| Instant::now() >= t);
        let hint = super::surface::last_change();
        let refresh = hint
            .zip(self.started)
            .is_some_and(|(h, s)| h > s && h.elapsed() >= Duration::from_millis(160));
        let changed = self.flag.load(Ordering::Acquire);
        // Keep the previous frame legible while a changed layout is in
        // flight. Periodic probes do not dim a stationary background.
        if area == Area::Reading && (changed || refresh) {
            self.dimmed = true;
        }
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
                    app: target.app,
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
    use super::geometry::{Role, current_viewport, resolve};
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
    fn reading_preserves_controls_including_persistent_listboxes() {
        let mut nodes = vec![
            (Role::Popup, [40, 193, 314, 1078]),
            (Role::Text, [591, 946, 1313, 994]),
            (Role::Content, [100, 10, 230, 68]),
            (Role::Content, [1100, 300, 2000, 350]),
        ];
        let mut buttons = nodes.clone();
        buttons[1].0 = Role::Content;
        assert!(resolve(Area::Reading, WINDOW, &buttons).is_none());
        buttons[1] = (Role::Text, [400, 3, 600, 40]);
        assert!(resolve(Area::Reading, WINDOW, &buttons).is_none());
        let clip = resolve(Area::Reading, WINDOW, &nodes).unwrap();
        assert!(clip.soft && clip.holes.contains(&nodes[0].1));
        assert!(clip.holes.contains(&[1100, 300, 1680, 350]));
        nodes.push(nodes[2]);
        nodes.reverse();
        assert_eq!(Some(clip), resolve(Area::Reading, WINDOW, &nodes));
        assert!(resolve(Area::Reading, WINDOW, &nodes[..2]).is_none());
        for app in 1..6 {
            assert!(Area::Reading.supported(app));
            assert!(!Area::Margins.supported(app) && !Area::Sidebar.supported(app));
        }
    }
    #[test]
    fn reading_waits_for_two_samples_and_dims_as_soon_as_layout_changes() {
        let (tx, rx) = mpsc::sync_channel(3);
        let survey = Survey(tx);
        let target = Target {
            app: 2,
            hwnd: std::ptr::null_mut(),
            pid: 11,
            created: 42,
        };
        let mut t = Tracker::default();
        let get = |t: &mut Tracker| {
            t.find(&survey, target, [0, 0, 1680, 1091], Area::Reading)
                .is_some()
        };
        let clip = Clip {
            rect: [0, 0, 1680, 1091],
            holes: vec![[501, 497, 980, 587]],
            soft: true,
        };
        assert!(!get(&mut t));
        let first = rx.try_recv().unwrap();
        assert_eq!(first.app, 2);
        first.reply.send(Some(clip.clone())).unwrap();
        assert!(!get(&mut t));
        t.next = None;
        assert!(!get(&mut t));
        rx.try_recv()
            .unwrap()
            .reply
            .send(Some(clip.clone()))
            .unwrap();
        assert!(get(&mut t));
        assert_eq!(t.strength(80), 80);
        t.flag.store(true, Ordering::Release);
        assert!(get(&mut t));
        assert_eq!(t.strength(80), 15);
        t.next = None;
        assert!(get(&mut t));
        rx.try_recv().unwrap().reply.send(Some(clip)).unwrap();
        assert!(get(&mut t));
        t.clear_since = Some(Instant::now() - Duration::from_millis(300));
        assert_eq!(t.strength(80), 80);
        t.next = None;
        assert!(get(&mut t));
        drop(rx.try_recv().unwrap());
        assert!(!get(&mut t));
        assert!(!t.confirmed);
    }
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
    fn margins_respect_actual_column_edges_even_when_slightly_off_center() {
        let mut nodes = PAGE.to_vec();
        for offset in -30..=29 {
            let (l, r) = (633 + offset, 1401 + offset);
            nodes[3].1 = [l, 87, r, 1091];
            let c = resolve(Area::Margins, WINDOW, &nodes).unwrap();
            let [a, _, b, _] = c.holes[0];
            assert!(a <= l - 12 && b >= r + 12, "{offset} {c:?}");
        }
        // A second candidate can be narrower yet extend past the wider group's edge.
        nodes.push((Role::Group, [610, 100, 1370, 1091]));
        let first = resolve(Area::Margins, WINDOW, &nodes).unwrap();
        nodes.reverse();
        assert_eq!(resolve(Area::Margins, WINDOW, &nodes).unwrap(), first);
        assert!(first.holes[0][0] <= 598 && first.holes[0][2] >= 1442);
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
    fn document_must_match_the_current_viewport_on_every_attempt() {
        for old in [1200, 1720, 1722, 1720, 1830] {
            assert!(!current_viewport([1725, 874], [0, 0, old, 874]));
        }
        assert!(!current_viewport([1725, 874], [0, 0, 1725, 900]));
        assert!(!current_viewport([1725, 874], [14, 0, 1739, 874]));
        assert!(current_viewport([1725, 874], [1, 0, 1724, 875]));
        assert!(current_viewport([1725, 874], [0, 0, 1725, 874]));
    }
    #[test]
    fn timeout_backs_off_from_completion_without_extending_last_good_clip() {
        let (tx, rx) = mpsc::sync_channel(2);
        let survey = Survey(tx);
        let target = Target {
            app: 0,
            hwnd: std::ptr::null_mut(),
            pid: 10,
            created: 42,
        };
        let mut t = Tracker::default();
        let find = |t: &mut Tracker| {
            t.find(&survey, target, [0, 0, 1680, 1091], Area::Margins)
                .is_some()
        };
        assert!(!find(&mut t));
        rx.try_recv()
            .unwrap()
            .reply
            .send(resolve(Area::Margins, WINDOW, &PAGE))
            .unwrap();
        assert!(find(&mut t));
        let stamp = t.sample.as_ref().unwrap().0;
        for delay in [500, 1000, 2000, 5000] {
            t.next = None;
            find(&mut t);
            drop(rx.try_recv().unwrap());
            t.started = Some(Instant::now() - Duration::from_secs(1));
            t.next = Some(Instant::now() - Duration::from_millis(300));
            t.flag.store(true, Ordering::Release);
            let completed = Instant::now();
            assert!(find(&mut t));
            assert!(t.next.unwrap().duration_since(completed) >= Duration::from_millis(delay));
            assert!(rx.try_recv().is_err());
            assert_eq!(t.sample.as_ref().unwrap().0, stamp);
        }
        t.sample.as_mut().unwrap().0 = Instant::now() - Duration::from_secs(4);
        assert!(!find(&mut t));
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
        let stale = rx.try_recv().unwrap();
        stale.reply.send(None).unwrap();
        assert!(track.find(&survey, target, second, Area::Margins).is_none());
        assert!(rx.try_recv().is_err());
        assert_eq!(track.failures, 0);
        track.flag.store(true, Ordering::Release);
        assert!(track.find(&survey, target, second, Area::Margins).is_none());
        assert!(rx.try_recv().is_err());
        track.next = None;
        assert!(track.find(&survey, target, second, Area::Margins).is_none());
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
