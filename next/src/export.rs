//! Portable theme adapters. Only emit our own values and fixed markup. Never
//! overwrite an existing export or install plugins into a running user profile.
use crate::theme::{Result, Theme, contrast};
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{Cursor, Write},
    path::Path,
};

fn mix(bg: &str, ink: &str, percent: u32) -> String {
    let mut out = String::from("#");
    for i in [1, 3, 5] {
        let n = |s: &str| u32::from_str_radix(&s[i..i + 2], 16).unwrap_or(0);
        out.push_str(&format!(
            "{:02x}",
            (n(bg) * (100 - percent) + n(ink) * percent) / 100
        ))
    }
    out
}
fn create(root: &Path, name: &str) -> Result<File> {
    let file = root.join(name);
    fs::create_dir_all(file.parent().ok_or("path")?).map_err(|_| "mkdir")?;
    File::create_new(file).map_err(|_| "create")
}
fn bytes(root: &Path, name: &str, data: &[u8]) -> Result<()> {
    let mut f = create(root, name)?;
    f.write_all(data)
        .and_then(|_| f.sync_all())
        .map_err(|_| "write")
}
fn doc(root: &Path, name: &str, data: Value) -> Result<()> {
    bytes(
        root,
        name,
        &serde_json::to_vec_pretty(&data).map_err(|_| "encode")?,
    )
}
pub fn bundle(t: &Theme, dir: &Path, apps: u8) -> Result<()> {
    if apps == 0 || apps > 63 || dir.exists() {
        return Err("new folder required");
    }
    let parent = dir
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let temp = tempfile::Builder::new()
        .prefix("coskin-")
        .tempdir_in(parent)
        .map_err(|_| "mkdir")?;
    write(t, temp.path(), apps)?;
    publish(temp.path(), dir)
}
fn publish(from: &Path, dir: &Path) -> Result<()> {
    // A file indexer may hold a handle without FILE_SHARE_DELETE after sync.
    // Stay on the save worker and only retry transient Windows lock failures.
    for delay in [0, 50, 100, 200, 400, 800, 1000, 1000, 1000, 1000] {
        std::thread::sleep(std::time::Duration::from_millis(delay));
        match fs::rename(from, dir) {
            Ok(()) => return Ok(()),
            Err(err) if matches!(err.raw_os_error(), Some(5 | 32 | 33)) && !dir.exists() => {}
            _ => return Err("rename"),
        }
    }
    Err("locked")
}
pub(super) fn write(t: &Theme, dir: &Path, apps: u8) -> Result<()> {
    let has = |n: u32| apps & (1u8 << n) != 0;
    let (bg, fg, primary, mode) = (&t.canvas, &t.ink, &t.accent, t.mode());
    let shade = |p| mix(bg, fg, p);
    let on_primary = Theme::palette(primary, Some(bg), None).ink;
    let muted = (74..=100)
        .map(shade)
        .find(|s| contrast(bg, s) >= 4.5)
        .unwrap_or_else(|| fg.clone());
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "clock")?;
    let version = format!("1.{}.{}", now.as_secs(), now.subsec_micros());
    let mut t3 =
        json!({"name":"CoSkin","appearance":mode,"canvas":bg,"accent":primary,"colors":{}});
    let mut ant = json!({"id":"coskin","label":"CoSkin","mode":mode,"seeds":{
        "background":bg,"foreground":fg,"primary":primary,"primaryForeground":on_primary,
        "card":shade(6),"border":shade(17),"sidebar":shade(3)
    }});
    let mut portable = None;
    let original = t.source.as_ref().filter(|source| source.keep);
    if let Some(img) = &t.photo
        && ((has(0) && original.is_none()) || has(3) || has(5))
    {
        let mut buf = Cursor::new(Vec::new());
        img.write_to(&mut buf, image::ImageFormat::Png)
            .map_err(|_| "png")?;
        let png = buf.into_inner();
        if has(3) {
            bytes(dir, "T3/coskin.png", &png)?;
        }
        if has(5) {
            bytes(dir, "Antigravity/assets/wall.png", &png)?;
        }
        if has(0) {
            portable = Some(png);
        }
        let [x, y] = t.anchor.map(|n| (n * 100.).round() as u8);
        t3["css"] = Value::String(format!(
            r#"[data-workspace-area="conversation"] {{ background: linear-gradient({bg}ad, {bg}ad), var(--theme-background-image, none) {x}% {y}% / cover no-repeat; }}"#
        ));
        let layer = json!({"src":"assets/wall.png","rendering":"auto","opacity":0.30});
        ant["wallpapers"] = json!({"home":layer,"chat":layer});
    }
    if has(3) {
        doc(dir, "T3/coskin.json", t3)?;
    }
    if has(5) {
        doc(dir, "Antigravity/themes/coskin.json", ant)?;
        bytes(
            dir,
            "Antigravity/assets/coskin.svg",
            include_bytes!("../../assets/coskin.svg"),
        )?;
        doc(
            dir,
            "Antigravity/plugin.json",
            json!({"name":"coskin","displayName":"CoSkin","logo":"assets/coskin.svg","version":version,"description":"CoSkin desktop theme."}),
        )?;
    }
    if has(0) {
        let file = "Codex/CoSkin.coskin";
        if let Some(source) = original {
            crate::package::preserve(t, source, create(dir, file)?)?;
        } else {
            bytes(dir, file, &crate::package::save(t, portable.as_deref())?)?;
        }
        bytes(dir, "Codex/theme.txt", codex_colors(t).as_bytes())?;
    }
    if has(2) {
        doc(
            dir,
            "Orca/orca-plugin.json",
            json!({
                "manifestVersion":2,"id":"coskin","name":"CoSkin","version":version,"description":"CoSkin desktop theme.",
                "engines":{"orca":">=1.4.246"},"execution":"data","contributes":{"themes":[{"id":"coskin-theme","title":"CoSkin","path":"themes/coskin.json"}]}
            }),
        )?;
        doc(
            dir,
            "Orca/themes/coskin.json",
            json!({"schemaVersion":1,"base":mode,"tokens":{
                "--background":bg,"--foreground":fg,"--primary":primary,"--primary-foreground":on_primary,
                "--card":shade(5),"--card-foreground":fg,"--border":shade(18),
                "--muted":shade(8),"--muted-foreground":muted
            }}),
        )?;
    }
    if has(4) {
        doc(
            dir,
            "Paseo/paseo-plugin.json",
            json!({"id":"coskin","name":"CoSkin","requirements":{"paseo":">=0.23.0"}}),
        )?;
        let theme = json!({"id":"coskin","name":"CoSkin","appearance":mode,"colors":{
            "background":bg,"foreground":fg,"raised":shade(5),"control":shade(10),
            "border":shade(19),"accent":primary,"ring":primary,"mutedForeground":muted,
            "sidebar":shade(3),"sidebarHover":shade(9),"sidebarSelected":mix(bg,primary,22)
        }});
        bytes(dir,"Paseo/index.client.tsx",format!("import type {{ PluginClientContext }} from '@getpaseo/plugin/client';\nexport default function contribute(client: PluginClientContext) {{\n  return client.addTheme({theme});\n}}\n").as_bytes())?;
    }
    if has(1) {
        doc(
            dir,
            "Claude/.claude-plugin/plugin.json",
            json!({"name":"coskin","version":version,"description":"Choose a session backdrop with /coskin.","author":{"name":"CoSkin"}}),
        )?;
        doc(
            dir,
            "Claude/hooks/hooks.json",
            json!({"modules":["./register.js"]}),
        )?;
        let js = include_str!("claude.js").replace("__MODE__", mode).replace(
            "__SVG__",
            &serde_json::to_string(&crate::backdrop::scene(t, &mix(bg, primary, 21)))
                .map_err(|_| "svg")?,
        );
        bytes(dir, "Claude/hooks/register.js", js.as_bytes())?;
    }
    bytes(dir, "README.txt", include_bytes!("../IMPORT.txt"))
}

pub fn codex_colors(t: &Theme) -> String {
    let (bg, fg, primary, mode) = (&t.canvas, &t.ink, &t.accent, t.mode());
    let dark = mode == "dark";
    let codex = json!({"codeThemeId":"codex","variant":mode,"theme":{"ink":fg,"surface":bg,"accent":primary,"opaqueWindows":true,"contrast":60,"fonts":{"code":null,"ui":null},"semanticColors":{
        "skill":primary,"diffAdded":if dark{"#82d9ba"}else{"#177152"},"diffRemoved":if dark{"#f79a9e"}else{"#a63744"}
    }}});
    format!("codex-theme-v1:{codex}")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn short_lived_directory_lock_does_not_lose_the_export() {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::*;
        let temp = tempfile::tempdir().unwrap();
        let stage = temp.path().join("staging");
        let dest = temp.path().join("result");
        fs::create_dir(&stage).unwrap();
        fs::write(stage.join("example"), b"test").unwrap();
        let handle = fs::OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .open(&stage)
            .unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(450));
            drop(handle);
        });
        let result = publish(&stage, &dest);
        release.join().unwrap();
        result.unwrap();
        assert_eq!(fs::read(dest.join("example")).unwrap(), b"test");
    }
    #[test]
    fn only_selected_folders_and_distinct_versions() {
        let home = tempfile::tempdir().unwrap();
        let t = Theme::palette("#eeeabb", None, None);
        let create = |name: &str| {
            let root = home.path().join(name);
            bundle(&t, &root, 2).unwrap();
            assert!(!root.join("Codex").exists() && !root.join("T3").exists());
            serde_json::from_slice::<Value>(
                &fs::read(root.join("Claude/.claude-plugin/plugin.json")).unwrap(),
            )
            .unwrap()["version"]
                .clone()
        };
        let a = create("v1");
        let b = create("v2");
        assert_ne!(a, b);
    }
    #[test]
    fn bundle_is_portable_and_never_overwrites() {
        let root = std::env::temp_dir().join(format!(
            "coskin-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let mut t = Theme::palette("#f1f5f9", None, None);
        t.photo = Some(image::DynamicImage::new_rgb8(16, 16));
        bundle(&t, &root, 63).unwrap();
        let load = |file: &str| fs::read_to_string(root.join(file)).unwrap();
        let json = |file: &str| serde_json::from_str::<Value>(&load(file)).unwrap();
        assert_eq!(json("Orca/themes/coskin.json")["base"], "light");
        assert_eq!(json("T3/coskin.json")["canvas"], t.canvas);
        assert_eq!(
            json("Antigravity/themes/coskin.json")["wallpapers"]["chat"]["src"],
            "assets/wall.png"
        );
        assert!(load("Paseo/index.client.tsx").contains("client.addTheme("));
        assert!(load("Codex/theme.txt").starts_with("codex-theme-v1:"));
        assert_eq!(
            crate::package::load(&root.join("Codex/CoSkin.coskin"))
                .unwrap()
                .photo
                .unwrap()
                .width(),
            16
        );
        assert!(bundle(&t, &root, 63).is_err());
        assert_eq!(
            fs::read(root.join("T3/coskin.png")).unwrap(),
            fs::read(root.join("Antigravity/assets/wall.png")).unwrap()
        );
        fs::remove_dir_all(root).unwrap();
    }
}
