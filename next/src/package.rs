//! CoSkin v1. Never extract paths from a package to the filesystem.
//! Retain extra profiles and original media only on an explicit request.
use crate::theme::{self, Result, Theme};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::File,
    io::{BufReader, Cursor, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

const PACKAGE: u64 = 768 << 20;
const JSON: u64 = 2 << 20;
type Archive = ZipArchive<BufReader<File>>;

#[derive(Clone)]
pub struct Source {
    pub keep: bool,
    path: PathBuf,
    manifest_hash: String,
}

fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn limit(name: &str) -> Result<u64> {
    if matches!(name, "theme.json" | "manifest.json") {
        return Ok(JSON);
    }
    if name.len() > 240
        || !(name.starts_with("assets/") || name.starts_with("preview/"))
        || !name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_./-".contains(&b))
    {
        return Err("path");
    }
    for part in name.split('/') {
        let stem = part.split('.').next().unwrap_or("");
        if part.is_empty()
            || part.ends_with('.')
            || matches!(stem, "con" | "prn" | "aux" | "nul")
            || (stem.len() == 4
                && matches!(&stem[..3], "com" | "lpt")
                && (b'1'..=b'9').contains(&stem.as_bytes()[3]))
        {
            return Err("path");
        }
    }
    match name.rsplit_once('.').map(|(_, suffix)| suffix) {
        Some("mp4" | "webm") => Ok(512 << 20),
        Some("jpg" | "jpeg" | "png" | "gif" | "webp") => Ok(25 << 20),
        _ => Err("format"),
    }
}

// Stream at most the declared length, even if the archive metadata is wrong.
fn copy_entry(
    zip: &mut Archive,
    name: &str,
    entry: Option<&Value>,
    mut out: impl Write,
) -> Result<()> {
    let file = zip.by_name(name).map_err(|_| "entry")?;
    let length = file.size();
    if length == 0
        || length > limit(name)?
        || !file.is_file()
        || file.encrypted()
        || !matches!(
            file.compression(),
            CompressionMethod::Stored | CompressionMethod::Deflated
        )
        || entry.is_some_and(|e| e["bytes"] != length)
    {
        return Err("entry");
    }
    let mut input = file.take(length + 1);
    let mut digest = Sha256::new();
    let mut buf = vec![0; 128 << 10];
    let mut sent = 0;
    loop {
        let n = input.read(&mut buf).map_err(|_| "entry")?;
        if n == 0 {
            break;
        }
        sent += n as u64;
        if sent > length {
            return Err("size");
        }
        digest.update(&buf[..n]);
        out.write_all(&buf[..n]).map_err(|_| "write")?;
    }
    if sent != length || entry.is_some_and(|e| e["sha256"] != format!("{:x}", digest.finalize())) {
        return Err("integrity");
    }
    Ok(())
}

struct Input {
    archive: Archive,
    manifest: Value,
    description: Vec<u8>,
    source: Source,
}

// CoSkin v1 fits in a single classic ZIP. Bound the directory *before* the
// ZIP reader reserves space for the entry table or reads variable-length fields.
fn checked_archive(mut file: File) -> Result<Archive> {
    let len = file.metadata().map_err(|_| "open")?.len();
    let mut tail = vec![0; len.min(65535 + 22 + 20) as usize];
    file.seek(SeekFrom::End(-(tail.len() as i64)))
        .and_then(|_| file.read_exact(&mut tail))
        .map_err(|_| "archive")?;
    let pos = tail
        .windows(4)
        .rposition(|x| x == b"PK\x05\x06")
        .ok_or("archive")?;
    let end = &tail[pos..];
    let word = |i| u16::from_le_bytes([end[i], end[i + 1]]) as usize;
    if end.len() < 22
        || end.len() != 22 + word(20)
        || end[4..8] != [0; 4]
        || word(8) != word(10)
        || !(2..=512).contains(&word(10))
        || (pos >= 20 && &tail[pos - 20..pos - 16] == b"PK\x06\x07")
    {
        return Err("archive");
    }
    let size = word(12) + (word(14) << 16);
    let offset = word(16) + (word(18) << 16);
    if size > 512 << 10 || offset + size + end.len() != len as usize {
        return Err("size");
    }
    let archive = ZipArchive::new(BufReader::new(file)).map_err(|_| "archive")?;
    if archive.has_duplicate_names()
        || archive.len() != word(10)
        || archive.central_directory_start() != offset as u64
    {
        return Err("archive");
    }
    Ok(archive)
}

impl Input {
    fn open(path: &Path) -> Result<Self> {
        let path = std::path::absolute(path).map_err(|_| "path")?;
        let file = theme::open_file(&path, PACKAGE)?;
        let mut archive = checked_archive(file)?;
        let mut data = Vec::new();
        copy_entry(&mut archive, "manifest.json", None, &mut data)?;
        let manifest: Value = serde_json::from_slice(&data).map_err(|_| "manifest")?;
        if manifest["format"] != "coskin.theme"
            || manifest["formatVersion"] != 1
            || manifest["entry"] != "theme.json"
            || !manifest["defaultProfile"].is_string()
        {
            return Err("manifest");
        }
        let files = manifest["files"].as_array().ok_or("files")?;
        if files.len() + 1 != archive.len() {
            return Err("files");
        }
        let mut names = HashSet::from(["manifest.json"]);
        let mut total = data.len() as u64;
        for record in files {
            let name = record["path"].as_str().ok_or("path")?;
            let len = record["bytes"].as_u64().ok_or("size")?;
            if !names.insert(name) || len == 0 || len > limit(name)? || total + len > PACKAGE {
                return Err("files");
            }
            total += len;
        }
        let mut description = Vec::new();
        copy_entry(
            &mut archive,
            "theme.json",
            Some(record(&manifest, "theme.json")?),
            &mut description,
        )?;
        let source = Source {
            keep: false,
            path,
            manifest_hash: hash(&data),
        };
        Ok(Self {
            archive,
            manifest,
            description,
            source,
        })
    }
}

fn record<'a>(manifest: &'a Value, name: &str) -> Result<&'a Value> {
    manifest["files"]
        .as_array()
        .and_then(|files| files.iter().find(|r| r["path"] == name))
        .ok_or("missing")
}

pub fn load(path: &Path) -> Result<Theme> {
    let Input {
        mut archive,
        manifest,
        description,
        source,
    } = Input::open(path)?;
    let doc = serde_json::from_slice(&description).map_err(|_| "theme")?;
    let (mut t, photo) =
        Theme::from_rules(&doc, manifest["defaultProfile"].as_str().ok_or("profile")?)?;
    t.source = Some(source);
    if let Some(name) = photo {
        if !name.starts_with("assets/") {
            return Err("path");
        }
        let media = record(&manifest, name)?;
        if name.ends_with(".mp4") || name.ends_with(".webm") {
            t.origin = "missing";
        } else {
            let mut data = Vec::new();
            copy_entry(&mut archive, name, Some(media), &mut data)?;
            t.photo = Some(theme::picture(data)?);
            t.origin = "image";
        }
    }
    Ok(t)
}

// Only edit exact matches in the default profile. Other profiles, overrides,
// effects, image references and motion settings remain the user's own.
fn recolor(t: &Theme, doc: &mut Value, profile: &str) -> Result<bool> {
    let (old, _) = Theme::from_rules(doc, profile)?;
    let (mut base, mut accent, mut ink) = (
        t.canvas == old.canvas,
        t.accent == old.accent,
        t.ink == old.ink,
    );
    if base && accent && ink {
        return Ok(false);
    }
    let rules = doc["profiles"]
        .as_array_mut()
        .and_then(|a| a.iter_mut().find(|v| v["id"] == profile))
        .and_then(|p| p["rules"].as_array_mut())
        .ok_or("rules")?;
    for rule in rules {
        let Some(states) = rule.get_mut("states").and_then(Value::as_object_mut) else {
            continue;
        };
        for (state, entry) in states {
            let Some(style) = entry.get_mut("style") else {
                continue;
            };
            for layer in ["background", "text", "border"] {
                let Some(value) = style.get_mut(layer).and_then(|v| v.get_mut("color")) else {
                    continue;
                };
                let Some(color) = value.as_str() else {
                    continue;
                };
                if state == "selected" && color.eq_ignore_ascii_case(&old.accent) {
                    *value = json!(t.accent);
                    accent = true;
                } else if layer == "background" && color.eq_ignore_ascii_case(&old.canvas) {
                    *value = json!(t.canvas);
                    base = true;
                } else if layer == "text" && color.eq_ignore_ascii_case(&old.ink) {
                    *value = json!(t.ink);
                    ink = true;
                }
            }
        }
    }
    if !base || !accent || !ink {
        return Err("unmapped");
    }
    Ok(true)
}

pub fn preserve(t: &Theme, source: &Source, file: File) -> Result<()> {
    let Input {
        mut archive,
        mut manifest,
        mut description,
        source: now,
    } = Input::open(&source.path)?;
    if now.manifest_hash != source.manifest_hash {
        return Err("changed");
    }
    let mut doc = serde_json::from_slice(&description).map_err(|_| "theme")?;
    let edited = recolor(
        t,
        &mut doc,
        manifest["defaultProfile"].as_str().ok_or("profile")?,
    )?;
    if edited {
        description = serde_json::to_vec(&doc).map_err(|_| "encode")?;
        if description.len() as u64 > JSON {
            return Err("size");
        }
        let digest = hash(&description);
        let theme = manifest["files"]
            .as_array_mut()
            .and_then(|v| v.iter_mut().find(|r| r["path"] == "theme.json"))
            .ok_or("files")?;
        theme["sha256"] = json!(digest);
        theme["bytes"] = json!(description.len());
        let id = hash(&serde_json::to_vec(&manifest["files"]).map_err(|_| "encode")?);
        manifest["id"] = json!(format!("org.coskin.studio.t{}", &id[..16]));
        manifest["name"] = json!(format!("CoSkin {}", &id[..6]));
    }
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut output = ZipWriter::new(file);
    for item in manifest["files"].as_array().ok_or("files")? {
        let name = item["path"].as_str().ok_or("path")?;
        output.start_file(name, options).map_err(|_| "zip")?;
        if name == "theme.json" {
            output.write_all(&description).map_err(|_| "write")?
        } else {
            copy_entry(&mut archive, name, Some(item), &mut output)?
        }
    }
    let data = serde_json::to_vec(&manifest).map_err(|_| "encode")?;
    if data.len() as u64 > JSON {
        return Err("size");
    }
    output
        .start_file("manifest.json", options)
        .map_err(|_| "zip")?;
    output.write_all(&data).map_err(|_| "write")?;
    let file = output.finish().map_err(|_| "zip")?;
    if file.metadata().map_err(|_| "size")?.len() > PACKAGE {
        return Err("size");
    }
    file.sync_all().map_err(|_| "write")
}

pub fn save(t: &Theme, png: Option<&[u8]>) -> Result<Vec<u8>> {
    let mut bg = json!({"color":t.canvas,"opacity":1});
    if png.is_some() {
        bg = json!({"image":"assets/wall.png","opacity":0.32,"fit":"cover","position":{"x":t.anchor[0],"y":t.anchor[1]}});
    }
    let base = |target: &str, id: &str, style: Value| json!({"target":target,"id":id,"states":{"base":{"style":style}}});
    let surface = |opacity: f64| json!({"background":{"color":t.canvas,"opacity":opacity},"text":{"color":t.ink}});
    let rules = [
        base("app.background", "app", json!({"background":bg})),
        base(
            "main.surface",
            "main",
            surface(if png.is_some() { 0.21 } else { 1.0 }),
        ),
        base("sidebar.surface", "side", surface(0.72)),
        base("navigation.bar", "rail", surface(0.78)),
        base("composer.surface", "input", surface(0.87)),
        json!({"id":"row","target":"sidebar.thread-row","states":{
            "base":{"style":{"text":{"color":t.ink}}},
            "selected":{"style":{"text":{"color":t.accent},"background":{"color":t.accent,"opacity":0.11}}}
        }}),
    ];
    let required: Vec<_> = rules
        .iter()
        .filter_map(|r| r["target"].as_str())
        .map(|s| format!("target:{s}"))
        .collect();
    let doc =
        serde_json::to_vec(&json!({"profiles":[{"id":"default","name":"CoSkin","rules":rules}]}))
            .map_err(|_| "encode")?;
    let mut records = vec![("theme.json", doc.as_slice())];
    if let Some(data) = png {
        records.push(("assets/wall.png", data))
    }
    let files: Vec<_> = records
        .iter()
        .map(|(path, data)| json!({"path":path,"bytes":data.len(),"sha256":hash(data)}))
        .collect();
    let digest = hash(&serde_json::to_vec(&files).map_err(|_| "encode")?);
    let manifest=serde_json::to_vec(&json!({
        "format":"coskin.theme","formatVersion":1,"entry":"theme.json","defaultProfile":"default",
        "id":format!("org.coskin.studio.t{}",&digest[..16]),"name":format!("CoSkin {}",&digest[..6]),
        "version":"1.0.0","engine":{"minVersion":"0.1.0"},"author":{"name":"CoSkin"},
        "requirements":{"required":required,"optional":[]},"files":files
    })).map_err(|_|"encode")?;
    records.push(("manifest.json", &manifest));
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in records {
        zip.start_file(
            name,
            SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
        )
        .map_err(|_| "zip")?;
        zip.write_all(data).map_err(|_| "zip")?;
    }
    Ok(zip.finish().map_err(|_| "zip")?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::export;
    const ART: &[u8] = include_bytes!("../../assets/coskin-preview.png");
    #[test]
    fn selection_shows_only_the_filename_and_replacing_an_image_drops_the_package() {
        let d = tempfile::tempdir().unwrap();
        let archive = d.path().join("바다.coskin");
        let picture = d.path().join("Sun & Sea.png");
        let t = Theme::palette("#141b29", None, None);
        std::fs::write(&archive, save(&t, Some(ART)).unwrap()).unwrap();
        std::fs::write(&picture, ART).unwrap();
        let mut t = Theme::from_file(&archive).unwrap();
        assert_eq!(t.filename, "바다.coskin");
        t.source.as_mut().unwrap().keep = true;
        let t = t.with_photo(&picture).unwrap();
        assert_eq!(t.filename, "Sun & Sea.png");
        assert!(t.source.is_none());
        let exported = save(&t, Some(ART)).unwrap();
        assert!(
            !exported
                .windows(t.filename.len())
                .any(|w| w == t.filename.as_bytes())
        );
    }
    #[test]
    fn invalid_directory_counts_and_duplicate_names_are_rejected() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("input.coskin");
        let mut data = save(&Theme::palette("#141414", None, None), None).unwrap();
        let at = data.len() - 22;
        for n in [0u16, 513, u16::MAX] {
            data[at + 8..at + 12].copy_from_slice(&n.to_le_bytes().repeat(2));
            std::fs::write(&p, &data).unwrap();
            assert!(checked_archive(File::open(&p).unwrap()).is_err());
        }
        let mut zip = ZipWriter::new(File::create(&p).unwrap());
        for name in ["x.json", "y.json"] {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(b"{}").unwrap();
        }
        drop(zip.finish().unwrap());
        let mut data = std::fs::read(&p).unwrap();
        let index = data.windows(6).rposition(|w| w == b"y.json").unwrap();
        data[index] = b'x';
        std::fs::write(&p, data).unwrap();
        assert!(checked_archive(File::open(&p).unwrap()).is_err());
    }
    #[test]
    fn palette_fallback_must_not_hide_an_unapplied_ink_change() {
        let mut doc = json!({"profiles":[{"id":"a","rules":[{"target":"main.surface","states":{
            "base":{"style":{"background":{"color":"#121212"},"text":{"color":"#181818"}}}
        }}]}]});
        let mut t = Theme::from_rules(&doc, "a").unwrap().0;
        t.canvas = "#f8f8f8".into();
        t.ink = "#000000".into();
        assert_eq!(recolor(&t, &mut doc, "a"), Err("unmapped"));
    }
    #[test]
    fn edits_keep_the_media_and_leave_the_original_untouched() {
        let tmp = tempfile::tempdir().unwrap();
        let input = tmp.path().join("source.coskin");
        let out = tmp.path().join("result");
        let original = save(
            &Theme::palette("#123456", Some("#ffffff"), Some("#ffffff")),
            Some(ART),
        )
        .unwrap();
        std::fs::write(&input, &original).unwrap();
        let mut t = load(&input).unwrap();
        assert_eq!(t.accent, "#ffffff");
        let source = t.source.as_mut().unwrap();
        assert!(!source.keep);
        source.keep = true;
        t.canvas = "#1e2430".into();
        t.accent = "#e2e1ff".into();
        export::bundle(&t, &out, 1).unwrap();
        let dst = out.join("Codex/CoSkin.coskin");
        let changed = load(&dst).unwrap();
        assert_eq!(changed.canvas, t.canvas);
        assert_eq!(changed.accent, t.accent);
        let mut updated = Input::open(&dst).unwrap();
        let before = Input::open(&input).unwrap();
        assert_ne!(before.manifest["id"], updated.manifest["id"]);
        let mut media = Vec::new();
        copy_entry(
            &mut updated.archive,
            "assets/wall.png",
            Some(record(&updated.manifest, "assets/wall.png").unwrap()),
            &mut media,
        )
        .unwrap();
        assert_eq!(media, ART);
        assert_eq!(std::fs::read(&input).unwrap(), original);
    }
    #[test]
    fn changed_source_and_bad_assets_cannot_publish_a_partial_bundle() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("in.coskin");
        let out = tmp.path().join("export");
        let base = Theme::palette("#161b22", None, None);
        let mut data = save(&base, Some(ART)).unwrap();
        std::fs::write(&file, &data).unwrap();
        let mut t = load(&file).unwrap();
        t.source.as_mut().unwrap().keep = true;
        std::fs::write(&file, save(&base, None).unwrap()).unwrap();
        assert_eq!(export::bundle(&t, &out, 63), Err("changed"));
        let pos = data
            .windows(16)
            .position(|bytes| bytes == &ART[..16])
            .unwrap();
        data[pos + 8] ^= 1;
        std::fs::write(&file, &data).unwrap();
        assert!(export::bundle(&t, &out, 63).is_err());
        assert!(!out.exists());
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1);
        std::fs::rename(&file, tmp.path().join("moved.coskin")).unwrap();
        assert_eq!(export::bundle(&t, &out, 1), Err("open"));
        assert!(!out.exists());
    }
    #[test]
    fn scope_preserves_other_profiles_and_does_not_guess_missing_colors() {
        let mut doc = json!({"profiles":[{"id":"default","rules":[{
           "target":"main.surface","states":{"base":{"style":{"background":{"color":"#141421","opacity":0.4}}},
           "hover":{"style":{"text":{"color":"#ddecff"}}}}
        }]},{"id":"other","rules":[]}],"autoTextColor":true});
        let second = doc["profiles"][1].clone();
        let mut t = Theme::from_rules(&doc, "default").unwrap().0;
        t.canvas = "#21262d".into();
        assert_eq!(recolor(&t, &mut doc, "default"), Ok(true));
        assert_eq!(doc["profiles"][1], second);
        let states = &doc["profiles"][0]["rules"][0]["states"];
        assert_eq!(states["base"]["style"]["background"]["opacity"], 0.4);
        assert_eq!(states["hover"]["style"]["text"]["color"], "#ddecff");
        t.accent = "#ecefff".into();
        assert_eq!(recolor(&t, &mut doc, "default"), Err("unmapped"));
    }
    #[test]
    fn only_package_media_names_are_accepted() {
        for bad in [
            "assets/../a.png",
            "assets/aux.gif",
            "assets/e./a.mp4",
            "assets/C.png",
            "icons/x.jpg",
            "assets/a.exe",
            "preview/com4.png",
            "assets/한.png",
        ] {
            assert!(limit(bad).is_err(), "{bad}");
        }
        assert_eq!(limit("assets/video.webm").unwrap(), 512 << 20);
    }
    #[test]
    fn portable_round_trip_and_corruption() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("theme.coskin");
        let t = Theme::palette("#123456", Some("#ffffff"), Some("#bbddff"));
        let mut data = save(&t, None).unwrap();
        std::fs::write(&p, &data).unwrap();
        let loaded = load(&p).unwrap();
        assert_eq!((loaded.canvas, loaded.accent), (t.canvas, t.accent));
        let pos = data.windows(7).position(|v| v == b"#123456").unwrap();
        data[pos + 2] = b'7';
        std::fs::write(&p, data).unwrap();
        assert!(load(&p).is_err());
    }
}
