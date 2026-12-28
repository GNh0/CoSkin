//! Publish one built-in adapter after explicit selection. Do not copy a folder
//! chosen by the user, load arbitrary plugin code, or change the active theme.
use crate::{
    export,
    theme::{self, Result, Theme},
};
use std::{
    ffi::OsStr,
    fs,
    io::{Read, Seek},
    os::windows::{ffi::OsStrExt, fs::MetadataExt, process::CommandExt},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, MOVEFILE_WRITE_THROUGH, MoveFileExW,
};

pub const FOLDERS: [&str; 6] = ["Codex", "Claude", "Orca", "T3", "Paseo", "Antigravity"];
pub const LABELS: [&str; 6] = [
    "색상 복사",
    "Claude에 추가",
    "Orca에 추가",
    "T3 Code에 추가",
    "경로 복사",
    "Antigravity에 추가",
];

fn plain(path: &Path, is_dir: bool) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(m)
            if m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
                && (if is_dir { m.is_dir() } else { m.is_file() }) =>
        {
            Ok(true)
        }
        Ok(_) => Err("conflict"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("storage"),
    }
}

// Only descend into local, real directories. A junction could point to a
// different workspace or to a different user's profile.
fn folder(root: &Path, child: &str) -> Result<PathBuf> {
    if !theme::local(root) || !plain(root, true)? {
        return Err("storage");
    }
    let mut path = root.to_owned();
    for part in Path::new(child).components() {
        let Component::Normal(name) = part else {
            return Err("path");
        };
        path.push(name);
        if !plain(&path, true)?
            && let Err(e) = fs::create_dir(&path)
            && (e.kind() != std::io::ErrorKind::AlreadyExists || !plain(&path, true)?)
        {
            return Err("storage");
        }
    }
    Ok(path)
}

fn publish(from: &Path, to: &Path) -> Result<()> {
    let wide = |s: &Path| {
        s.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    // Neither REPLACE_EXISTING nor COPY_ALLOWED. A racing writer wins, and
    // no partial directory is exposed, even if source and target differ.
    if unsafe {
        MoveFileExW(
            wide(from).as_ptr(),
            wide(to).as_ptr(),
            MOVEFILE_WRITE_THROUGH,
        )
    } != 0
    {
        Ok(())
    } else if to.try_exists().unwrap_or(true) {
        Err("conflict")
    } else {
        Err("storage")
    }
}

// Compare only bounded adapter files. Per-export plugin versions change
// even for the same theme, so ignore just that field in plugin manifests.
fn same(src: &Path, dest: &Path) -> Result<bool> {
    if !plain(dest, false)? {
        return Ok(false);
    }
    let read = |file: &Path| theme::read(file, 16 << 20).map_err(|_| "conflict");
    if src.file_name() == Some(OsStr::new("plugin.json")) {
        let manifest = |file: &Path| -> Result<serde_json::Value> {
            let mut doc: serde_json::Value =
                serde_json::from_slice(&read(file)?).map_err(|_| "conflict")?;
            if !doc["version"].is_string() {
                return Err("conflict");
            }
            doc["version"] = serde_json::Value::Null;
            Ok(doc)
        };
        Ok(manifest(src)? == manifest(dest)?)
    } else {
        Ok(read(src)? == read(dest)?)
    }
}

fn matches_plugin(src: &Path, dest: &Path) -> Result<()> {
    let entries = |p: &Path| fs::read_dir(p).map_err(|_| "conflict");
    let mut count = 0;
    for entry in entries(src)? {
        let entry = entry.map_err(|_| "conflict")?;
        let from = entry.path();
        let to = dest.join(entry.file_name());
        if entry.file_type().map_err(|_| "conflict")?.is_dir() && plain(&to, true)? {
            matches_plugin(&from, &to)?
        } else if !same(&from, &to)? {
            return Err("conflict");
        }
        count += 1;
    }
    if entries(dest)?.take(count + 1).count() != count {
        return Err("conflict");
    }
    Ok(())
}

fn plugin(source: &Path, parent: &Path) -> Result<()> {
    let dest = parent.join("coskin");
    if plain(&dest, true)? {
        matches_plugin(source, &dest)
    } else {
        publish(source, &dest)
    }
}

fn t3(source: &Path, parent: &Path) -> Result<()> {
    // T3 pairs images by basename and observes the JSON as the commit point.
    for ext in ["jpg", "jpeg", "webp"] {
        if plain(&parent.join(format!("coskin.{ext}")), false)? {
            return Err("conflict");
        }
    }
    let image = source.join("coskin.png");
    let destination = parent.join("coskin.png");
    let with_image = plain(&image, false)?;
    let existing = plain(&destination, false)?;
    let json = parent.join("coskin.json");
    if existing || plain(&json, false)? {
        return if existing == with_image
            && same(&source.join("coskin.json"), &json)?
            && (!existing || same(&image, &destination)?)
        {
            Ok(())
        } else {
            Err("conflict")
        };
    }
    // Keep a handle to our own PNG for rollback. Never delete a path that
    // another process might have swapped in after publication.
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::*;
    let staged = if with_image {
        let f = fs::File::options()
            .access_mode(DELETE)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
            .open(&image)
            .map_err(|_| "storage")?;
        publish(&image, &destination)?;
        Some(f)
    } else {
        None
    };
    let result = publish(&source.join("coskin.json"), &parent.join("coskin.json"));
    if result.is_err()
        && let Some(png) = staged
    {
        let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
        if unsafe {
            SetFileInformationByHandle(
                png.as_raw_handle(),
                FileDispositionInfo,
                (&raw const disposition).cast(),
                std::mem::size_of_val(&disposition) as u32,
            )
        } == 0
        {
            return Err("partial");
        }
    }
    result
}

fn orca_request(exe: &Path, action: &str, source: Option<&Path>) -> Result<serde_json::Value> {
    // The desktop CLI also supports remote servers. Never inherit that
    // selection, invoke a shell or supply an approval fingerprint.
    let mut output = tempfile::tempfile().map_err(|_| "storage")?;
    let mut cmd = Command::new(exe);
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("ORCA_")
        {
            cmd.env_remove(key);
        }
    }
    let timeout = Duration::from_secs(if source.is_some() { 60 } else { 15 });
    let mut child = cmd
        .args(["plugin", action])
        .args(source)
        .args(["--json", "--environment", "local"])
        .env_remove("NODE_OPTIONS")
        .creation_flags(0x08000000)
        .current_dir(exe.parent().ok_or("orca")?)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(output.try_clone().map_err(|_| "storage")?)
        .spawn()
        .map_err(|_| "orca")?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return Err("orca"),
            Ok(None) if start.elapsed() < timeout => thread::sleep(Duration::from_millis(30)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("timeout");
            }
        }
    }
    output.rewind().map_err(|_| "orca")?;
    let mut response: serde_json::Value =
        serde_json::from_reader(output.take(4 << 20)).map_err(|_| "orca")?;
    if response["ok"] != true {
        return Err("orca");
    }
    Ok(response["result"].take())
}

fn known(id: &windows::core::GUID) -> Result<PathBuf> {
    use windows::Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{KF_FLAG_DEFAULT, SHGetKnownFolderPath},
    };
    unsafe {
        let local = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).map_err(|_| "profile")?;
        let value = local.to_string().map_err(|_| "profile");
        CoTaskMemFree(Some(local.as_ptr().cast()));
        Ok(PathBuf::from(value?))
    }
}

fn orca(source: &Path, local: &Path) -> Result<()> {
    if !theme::local(local) || !plain(local, true)? {
        return Err("orca");
    }
    let mut exe = local.to_owned();
    for part in ["Programs", "orca", "resources", "bin", "orca.exe"] {
        exe.push(part);
        if !plain(&exe, part != "orca.exe")? {
            return Err("orca");
        }
    }
    let listed = || -> Result<Option<serde_json::Value>> {
        let value = orca_request(&exe, "list", None)?;
        let plugins = value["plugins"].as_array().ok_or("orca")?;
        Ok(plugins
            .iter()
            .find(|entry| entry["pluginKey"] == "local.coskin")
            .cloned())
    };
    if listed()?.is_some() {
        return Err("conflict");
    }
    let version = serde_json::from_slice::<serde_json::Value>(&theme::read(
        &source.join("orca-plugin.json"),
        8192,
    )?)
    .map_err(|_| "orca")?["version"]
        .clone();
    let install = orca_request(&exe, "install", Some(source));
    let Some(item) = listed().ok().flatten() else {
        return Err(if matches!(install, Err("timeout")) {
            "pending"
        } else {
            "verify"
        });
    };
    if !version.is_string()
        || item["version"] != version
        || item["execution"] != "data"
        || item["types"] != serde_json::json!(["app-theme"])
        || item["isDev"] != false
        || item["needsReconsent"] != false
        || !matches!(item["status"].as_str(), Some("idle" | "active"))
    {
        return Err("verify");
    }
    Ok(())
}

pub fn add(t: &Theme, app: usize) -> Result<()> {
    use windows::Win32::UI::Shell::{FOLDERID_LocalAppData, FOLDERID_Profile};
    let home = known(&FOLDERID_Profile)?;
    if std::env::var_os("USERPROFILE").as_deref().map(Path::new) != Some(&home) {
        return Err("profile");
    }
    if let Some((root, env)) = match app {
        1 => Some((".claude", Some("CLAUDE_CONFIG_DIR"))),
        3 => Some((".t3", Some("T3CODE_HOME"))),
        5 => Some((".gemini", None)),
        _ => None,
    } {
        let dest = home.join(root);
        if env.and_then(std::env::var_os).is_some_and(|override_path| {
            !override_path.is_empty() && Path::new(&override_path) != dest
        }) {
            return Err("profile");
        }
        if !plain(&dest, true)? {
            return Err("missing");
        }
    }
    let local = if app == 2 {
        known(&FOLDERID_LocalAppData)?
    } else {
        PathBuf::new()
    };
    register(t, app, &home, &local)
}
fn register(t: &Theme, app: usize, home: &Path, local: &Path) -> Result<()> {
    if !matches!(app, 1 | 2 | 3 | 5) {
        return Err("unsupported");
    }
    if !theme::local(home) || !plain(home, true)? {
        return Err("storage");
    }
    let tmp = tempfile::Builder::new()
        .prefix(".coskin-")
        .tempdir_in(home)
        .map_err(|_| "storage")?;
    export::write(t, tmp.path(), 1 << app)?;
    let src = tmp.path().join(FOLDERS[app]);
    match app {
        1 => plugin(&src, &folder(home, ".claude/skills")?),
        2 => {
            let status = orca(&src, local);
            if status == Err("pending") {
                // The desktop process may still be copying this data.
                let _ = tmp.keep();
            }
            status
        }
        3 => t3(&src, &folder(home, ".t3/userdata/themes")?),
        5 => plugin(&src, &folder(home, ".gemini/config/plugins")?),
        _ => Err("unsupported"),
    }
}

pub fn copy(owner: windows_sys::Win32::Foundation::HWND, text: &OsStr) -> Result<()> {
    use windows_sys::Win32::{
        Foundation::GlobalFree,
        System::{DataExchange::*, Memory::*},
    };
    let data: Vec<_> = text.encode_wide().chain(Some(0)).collect();
    // Allocate before opening the clipboard. SetClipboardData takes ownership
    // on success only. Clipboard access is confined to explicit button clicks.
    unsafe {
        let allocation = GlobalAlloc(GMEM_MOVEABLE, data.len() * 2);
        if allocation.is_null() {
            return Err("clipboard");
        }
        let out = GlobalLock(allocation);
        if !out.is_null() {
            std::ptr::copy_nonoverlapping(data.as_ptr(), out.cast(), data.len());
            GlobalUnlock(allocation);
            if OpenClipboard(owner) != 0 {
                const CF_UNICODETEXT: u32 = 13;
                let ok = EmptyClipboard() != 0
                    && !SetClipboardData(CF_UNICODETEXT, allocation).is_null();
                CloseClipboard();
                if ok {
                    return Ok(());
                }
            }
        }
        GlobalFree(allocation);
    }
    Err("clipboard")
}

#[cfg(test)]
mod tests {
    use super::*;
    fn photo() -> Theme {
        let mut t = Theme::palette("#1C2839", None, Some("#A7CAFF"));
        t.photo = Some(image::DynamicImage::new_rgb8(16, 9));
        t
    }
    #[test]
    fn only_the_selected_adapter_is_added_and_existing_content_survives() {
        for (i, relative, entry) in [
            (1, ".claude/skills/coskin", "hooks/register.js"),
            (3, ".t3/userdata/themes", "coskin.json"),
            (5, ".gemini/config/plugins/coskin", "themes/coskin.json"),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let home = dir.path();
            let root = home.join(relative);
            let t = photo();
            register(&t, i, home, home).unwrap();
            assert_eq!(fs::read_dir(home).unwrap().count(), 1);
            let file = root.join(entry);
            let content = fs::read_to_string(&file).unwrap();
            match i {
                1 => assert!(
                    content.contains("session.start")
                        && root.join(".claude-plugin/plugin.json").is_file()
                ),
                3 => assert!(
                    content.contains("--theme-background-image")
                        && root.join("coskin.png").is_file()
                ),
                _ => assert!(
                    content.contains("assets/wall.png") && root.join("assets/wall.png").is_file()
                ),
            }
            register(&t, i, home, home).unwrap();
            assert_eq!(fs::read_to_string(&file).unwrap(), content);
            fs::write(&file, b"personalized").unwrap();
            assert_eq!(register(&t, i, home, home), Err("conflict"));
            assert_eq!(fs::read(file).unwrap(), b"personalized");
        }
    }
    #[test]
    fn t3_removes_only_its_own_image_when_json_cannot_be_published() {
        let dir = tempfile::tempdir().unwrap();
        let src = folder(dir.path(), "stage").unwrap();
        fs::write(src.join("coskin.png"), b"test").unwrap();
        assert_eq!(t3(&src, dir.path()), Err("storage"));
        assert!(!src.join("coskin.png").exists());
        assert!(!dir.path().join("coskin.png").exists());
    }
    #[test]
    fn t3_rejects_existing_background_even_for_palette_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = folder(dir.path(), ".t3/userdata/themes").unwrap();
        fs::write(path.join("coskin.JPG"), b"personal").unwrap();
        let palette = Theme::palette("#ffffff", None, None);
        assert_eq!(
            register(&palette, 3, dir.path(), dir.path()),
            Err("conflict")
        );
        assert_eq!(fs::read_dir(path).unwrap().count(), 1);
    }
    #[test]
    fn copy_only_targets_and_missing_orca_do_not_write_to_home() {
        let dir = tempfile::tempdir().unwrap();
        for i in [0, 2, 4, 6, usize::MAX] {
            let result = register(&photo(), i, dir.path(), dir.path());
            assert_eq!(
                result,
                if i == 2 {
                    Err("orca")
                } else {
                    Err("unsupported")
                }
            );
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        assert_eq!(folder(dir.path(), "../invalid"), Err("path"));
    }
    #[test]
    fn reject_changed_theme_and_extra_files() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let original = photo();
        let mut other = original.clone();
        other.canvas = "#ff0011".into();
        for i in [1, 3, 5] {
            register(&original, i, root, root).unwrap();
            assert_eq!(register(&other, i, root, root), Err("conflict"));
        }
        fs::write(root.join(".claude/skills/coskin/custom.txt"), "user file").unwrap();
        assert_eq!(register(&original, 1, root, root), Err("conflict"));
    }
    #[test]
    fn publish_cannot_replace_a_racing_writer() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("existing");
        let staged = dir.path().join("staged");
        fs::write(&dest, b"existing").unwrap();
        fs::write(&staged, b"candidate").unwrap();
        assert_eq!(publish(&staged, &dest), Err("conflict"));
        assert_eq!(fs::read(dest).unwrap(), b"existing");
    }
}
