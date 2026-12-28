//! Keep the native EDIT control for text selection, paste and Windows IME input.
//! Only route navigation keys from our own search box to our own window.
use crate::{canvas::Box2, theme::Result};
use std::{cell::Cell, ptr::null_mut, rc::Rc};
use tao::{event_loop::EventLoopBuilder, platform::windows::EventLoopBuilderExtWindows};
use windows_sys::{
    Win32::{
        Foundation::HWND,
        Graphics::Gdi::*,
        UI::{
            Input::{Ime::*, KeyboardAndMouse::*},
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::*,
        },
    },
    w,
};

pub type Handle = Rc<Cell<HWND>>;
pub fn install<T: 'static>(events: &mut EventLoopBuilder<T>) -> Handle {
    let handle: Handle = Rc::new(Cell::new(null_mut()));
    let edit = handle.clone();
    events.with_msg_hook(move |ptr| {
        if edit.get().is_null() {
            return false;
        }
        // Tao passes a borrowed MSG for the duration of this callback.
        unsafe {
            let msg = &*ptr.cast::<MSG>();
            if msg.hwnd != edit.get()
                || msg.message != WM_KEYDOWN
                || !matches!(
                    msg.wParam as u16,
                    VK_ESCAPE | VK_RETURN | VK_TAB | VK_NEXT | VK_PRIOR | VK_DOWN | VK_UP
                )
            {
                return false;
            }
            let ime = ImmGetContext(msg.hwnd);
            if !ime.is_null() {
                let composing = ImmGetCompositionStringW(ime, GCS_COMPSTR, null_mut(), 0) > 0;
                ImmReleaseContext(msg.hwnd, ime);
                if composing {
                    return false;
                }
            }
            let parent = GetParent(msg.hwnd);
            PostMessageW(parent, WM_KEYDOWN, msg.wParam, msg.lParam) != 0
        }
    });
    handle
}

// Synchronous edits (including paste and IME commits) need not leave a
// queued input event for Tao. Invalidate the parent on EN_CHANGE without
// polling or retaining a pointer to the Rust application.
unsafe extern "system" fn changed(
    parent: HWND,
    msg: u32,
    w: usize,
    l: isize,
    id: usize,
    _: usize,
) -> isize {
    unsafe {
        if msg == WM_COMMAND && l as usize == id && (w >> 16) as u32 == EN_CHANGE {
            InvalidateRect(parent, null_mut(), 0);
        }
        if msg == WM_NCDESTROY {
            RemoveWindowSubclass(parent, Some(changed), id);
        }
        DefSubclassProc(parent, msg, w, l)
    }
}

pub struct Field {
    handle: Handle,
    font: HFONT,
    height: i32,
}
impl Field {
    pub fn create(parent: HWND, handle: Handle) -> Result<Self> {
        unsafe {
            let child = CreateWindowExW(
                0,
                w!("EDIT"),
                w!(""),
                WS_CHILD | WS_TABSTOP | ES_AUTOHSCROLL as u32,
                0,
                0,
                1,
                1,
                parent,
                null_mut(),
                null_mut(),
                null_mut(),
            );
            if child.is_null() {
                return Err("input");
            }
            if SetWindowSubclass(parent, Some(changed), child as usize, 0) == 0 {
                DestroyWindow(child);
                return Err("input");
            }
            handle.set(child);
            SendMessageW(child, 0xc5, 120, 0); // EM_SETLIMITTEXT
            SendMessageW(child, 0x1501, 1, w!("이름이나 그룹, 태그 검색") as isize); // EM_SETCUEBANNER
            Ok(Self {
                handle,
                font: null_mut(),
                height: 0,
            })
        }
    }
    pub fn focus_list(&self) {
        unsafe {
            let edit = self.handle.get();
            if GetFocus() == edit {
                SetFocus(GetParent(edit));
            }
        }
    }
    pub fn clear(&self) {
        unsafe {
            SetWindowTextW(self.handle.get(), w!(""));
        }
        self.focus()
    }
    pub fn focus(&self) {
        unsafe {
            SetFocus(self.handle.get());
        }
    }
    pub fn text(&self) -> String {
        let mut buf = [0u16; 121];
        let len = unsafe { GetWindowTextW(self.handle.get(), buf.as_mut_ptr(), buf.len() as i32) };
        String::from_utf16_lossy(&buf[..len as usize])
    }
    pub fn layout(&mut self, rect: Box2, scale: f32) {
        let [x, y, w, h] = rect.map(|v| (v * scale).round() as i32);
        let child = self.handle.get();
        let new = self.height == 0;
        unsafe {
            if self.height != h {
                let font = CreateFontW(
                    -(15. * scale).round().max(1.) as i32,
                    0,
                    0,
                    0,
                    400,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET as u32,
                    0,
                    0,
                    CLEARTYPE_QUALITY as u32,
                    0,
                    w!("Malgun Gothic"),
                );
                SendMessageW(child, WM_SETFONT, font as usize, 0);
                if !self.font.is_null() {
                    DeleteObject(self.font);
                }
                self.font = font;
                self.height = h;
            }
            SetWindowPos(
                child,
                null_mut(),
                x,
                y,
                w,
                h,
                SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOZORDER,
            );
            if new {
                SetFocus(child);
            }
            InvalidateRect(child, null_mut(), 1);
        }
    }
}
impl Drop for Field {
    fn drop(&mut self) {
        unsafe {
            let edit = self.handle.replace(null_mut());
            if IsWindow(edit) != 0 {
                if GetFocus() == edit {
                    SetFocus(GetParent(edit));
                }
                RemoveWindowSubclass(GetParent(edit), Some(changed), edit as usize);
                DestroyWindow(edit);
            }
            if !self.font.is_null() {
                DeleteObject(self.font);
            }
        }
    }
}
