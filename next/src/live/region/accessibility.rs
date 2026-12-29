//! Own COM and the per-window event handlers on one background MTA.
use super::{
    Area, Clip, Query, Target,
    geometry::{Role, current_viewport, intersect, resolve, role},
};
use crate::live::Wake;
use std::{
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, Ordering},
        mpsc::Receiver,
    },
    time::{Duration, Instant},
};
use windows::Win32::{Foundation::HWND, System::Com::*, UI::Accessibility::*};

pub(super) fn serve(rx: Receiver<Query>, wake: Arc<Wake>) {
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
        wake.send();
    }
    drop(client);
    if initialized {
        unsafe { CoUninitialize() }
    }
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
            for property in [
                UIA_AriaRolePropertyId,
                UIA_BoundingRectanglePropertyId,
                UIA_ControlTypePropertyId,
            ] {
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
                // Some apps expose empty, inactive documents alongside a
                // full-size client. Skip their whole subtrees, including controls.
                if job.area == Area::Reading && name == "document" {
                    let r = el.CachedBoundingRectangle()?;
                    if r.left >= r.right || r.top >= r.bottom {
                        continue;
                    }
                }
                // Side-list labels can extend far past the viewport in UIA.
                // Keep the panel rectangle but skip its clipped descendants.
                if (job.area == Area::Reading || name != "complementary")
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
                let raw = [
                    r.left.saturating_sub(x),
                    r.top.saturating_sub(y),
                    r.right.saturating_sub(x),
                    r.bottom.saturating_sub(y),
                ];
                if !in_doc && name == "document" && !current_viewport([w, h], raw) {
                    return Ok(None);
                }
                if let Some(rect) = intersect([0, 0, w, h], raw) {
                    let key = if job.area == Area::Reading && role(&name) != Role::Popup {
                        // Chromium exposes text leaves with an empty ARIA role.
                        // Do not ask for their Name or Value.
                        let ty = el.CachedControlType()?;
                        if ty == UIA_TextControlTypeId {
                            Role::Text
                        } else if [
                            UIA_ImageControlTypeId,
                            UIA_ButtonControlTypeId,
                            UIA_EditControlTypeId,
                            UIA_ComboBoxControlTypeId,
                            UIA_HyperlinkControlTypeId,
                            UIA_CheckBoxControlTypeId,
                            UIA_RadioButtonControlTypeId,
                            UIA_MenuItemControlTypeId,
                            UIA_TabItemControlTypeId,
                            UIA_SliderControlTypeId,
                            UIA_SplitButtonControlTypeId,
                            UIA_ToolBarControlTypeId,
                        ]
                        .contains(&ty)
                            || matches!(
                                name.as_str(),
                                "textbox"
                                    | "img"
                                    | "code"
                                    | "graphics-document"
                                    | "searchbox"
                                    | "button"
                                    | "heading"
                                    | "combobox"
                                    | "link"
                                    | "switch"
                                    | "tab"
                                    | "checkbox"
                                    | "radio"
                            )
                        {
                            Role::Content
                        } else {
                            continue;
                        }
                    } else {
                        role(&name)
                    };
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

impl Query {
    fn run(mut self, reader: &mut Reader) {
        if self.flag.strong_count() == 0 {
            return;
        }
        let hwnd = self.hwnd as _;
        let matches = || {
            Target::lookup(hwnd)
                .filter(|t| {
                    t.app == self.app
                        && self.area.supported(t.app)
                        && t.pid == self.pid
                        && t.created == self.created
                })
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
