//! Match app windows by executable + package, never by title or conversation text.
use std::{ffi::OsString, mem::zeroed, os::windows::ffi::OsStringExt, path::Path};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::{Dwm::*, Gdi::ClientToScreen},
    System::Threading::*,
    UI::{Input::KeyboardAndMouse::IsWindowEnabled, WindowsAndMessaging::*},
};

pub const APPS: [&str; 6] = ["Codex", "Claude", "Orca", "T3 Code", "Paseo", "Antigravity"];
pub const IDS: [&str; 6] = ["codex", "claude", "orca", "t3", "paseo", "antigravity"];

fn identify(file: &Path) -> Option<usize> {
    let name = file.file_name()?.to_str()?.to_ascii_lowercase();
    let dir = file.parent()?;
    let folder = dir.file_name()?.to_str()?.to_ascii_lowercase();
    let package = dir.parent()?.file_name()?.to_str()?.to_ascii_lowercase();
    let packaged = |prefix: &str, end: &str| {
        folder == "app" && package.starts_with(prefix) && package.ends_with(end)
    };
    Some(match name.as_str() {
        "chatgpt.exe" | "codex.exe" if packaged("openai.codex_", "__2p2nqsd0c76g0") => 0,
        "claude.exe"
            if packaged("claude_", "__pzs8sxrjxfjjc")
                || folder.starts_with("app-") && package == "claude" =>
        {
            1
        }
        "orca.exe" if folder == "orca" => 2,
        "t3 code (beta).exe" | "t3 code.exe" | "t3code.exe" => 3,
        "paseo.exe" => 4,
        "antigravity.exe" if folder == "antigravity" => 5,
        _ => return None,
    })
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct Target {
    pub app: usize,
    pub hwnd: HWND,
    pub pid: u32,
    pub created: u64,
}

impl Target {
    pub fn lookup(hwnd: HWND) -> Option<Self> {
        unsafe {
            if hwnd.is_null()
                || IsWindowVisible(hwnd) == 0
                || !GetWindow(hwnd, GW_OWNER).is_null()
                || GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)
                    != 0
            {
                return None;
            }
            let mut class = [0u16; 64];
            let n = GetClassNameW(hwnd, class.as_mut_ptr(), 64);
            if n <= 0
                || !class[..n as usize]
                    .iter()
                    .copied()
                    .eq("Chrome_WidgetWin_1".encode_utf16())
            {
                return None;
            }
            let mut pid = 0;
            if GetWindowThreadProcessId(hwnd, &mut pid) == 0 || pid == std::process::id() {
                return None;
            }
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut path = [0u16; 1024];
            let mut len = path.len() as u32;
            let (mut start, mut exit, mut kernel, mut user) =
                (zeroed::<FILETIME>(), zeroed(), zeroed(), zeroed());
            let ok = QueryFullProcessImageNameW(handle, 0, path.as_mut_ptr(), &mut len) != 0
                && GetProcessTimes(handle, &mut start, &mut exit, &mut kernel, &mut user) != 0;
            CloseHandle(handle);
            if !ok {
                return None;
            }
            let app = identify(Path::new(&OsString::from_wide(&path[..len as usize])))?;
            Some(Target {
                app,
                hwnd,
                pid,
                created: (start.dwHighDateTime as u64) << 32 | start.dwLowDateTime as u64,
            })
        }
    }
    pub fn geometry(&self) -> Option<[i32; 4]> {
        unsafe {
            let h = self.hwnd;
            let mut hidden = 0u32;
            let mut p = POINT::default();
            let mut r = RECT::default();
            if IsIconic(h) != 0
                || IsWindowVisible(h) == 0
                || IsWindowEnabled(h) == 0
                || DwmGetWindowAttribute(
                    h,
                    DWMWA_CLOAKED as u32,
                    (&mut hidden as *mut u32).cast(),
                    4,
                ) < 0
                || hidden != 0
                || GetClientRect(h, &mut r) == 0
                || ClientToScreen(h, &mut p) == 0
                || r.right < 420
                || r.bottom < 280
                || r.right > 16384
                || r.bottom > 16384
            {
                return None;
            }
            Some([p.x, p.y, r.right, r.bottom])
        }
    }
}

pub fn scan() -> Vec<Target> {
    unsafe extern "system" fn visit(hwnd: HWND, data: LPARAM) -> i32 {
        if let Some(t) = Target::lookup(hwnd) {
            unsafe { (*(data as *mut Vec<Target>)).push(t) }
        }
        1
    }
    let mut windows = vec![];
    unsafe {
        EnumWindows(Some(visit), (&mut windows as *mut Vec<Target>) as LPARAM);
    }
    windows
}
pub fn foreground() -> Option<Target> {
    Target::lookup(unsafe { GetForegroundWindow() })
}

// Called only by the explicit switch button. Never launch an executable
// inferred from its name, send keys, or reuse a stale window handle.
pub fn switch_to(app: usize) -> bool {
    for t in scan().into_iter().filter(|t| t.app == app) {
        if Target::lookup(t.hwnd) != Some(t) {
            continue;
        }
        unsafe {
            if IsWindowEnabled(t.hwnd) == 0 {
                continue;
            }
            if IsIconic(t.hwnd) != 0 {
                ShowWindowAsync(t.hwnd, SW_RESTORE);
            } else if t.geometry().is_none() {
                continue;
            }
            return SetForegroundWindow(t.hwnd) != 0;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_package_across_revisions() {
        for v in ["26.1218.6710.0", "27.01.02.3"] {
            assert_eq!(
                identify(Path::new(&format!(
                    r"C:\WindowsApps\OpenAI.Codex_{v}_x64__2p2nqsd0c76g0\app\ChatGPT.exe"
                ))),
                Some(0)
            )
        }
    }
    #[test]
    fn cli_or_unrelated_windows_are_not_apps() {
        for p in [
            r"C:\apps\chatgpt.exe",
            r"C:\apps\Codex.exe",
            r"C:\bin\claude.exe",
            r"C:\claude\orca.exe",
            r"C:\WindowsApps\OpenAI.Codex_dev\app\ChatGPT.exe",
        ] {
            assert_eq!(identify(Path::new(p)), None)
        }
    }
    #[test]
    fn beta_and_release_t3() {
        for s in ["T3 Code (Beta).exe", "T3 Code.exe"] {
            assert_eq!(
                identify(Path::new(&format!(r"C:\apps\unpacked\{s}"))),
                Some(3)
            )
        }
    }
}
