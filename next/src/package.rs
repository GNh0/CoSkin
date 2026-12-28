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
const VIDEO_LIMIT: u64 = 512 << 20;
const JSON: u64 = 2 << 20;
type Archive = ZipArchive<BufReader<File>>;

#[derive(Clone)]
pub struct Source {
    pub keep: bool,
    path: PathBuf,
    digest: String,
    kind: Content,
    storage: Option<PathBuf>,
    pub private: bool,
}
#[derive(Clone)]
enum Content {
    Package(Option<String>),
    Clip(&'static str),
}

pub fn video_ext(name: &str) -> Option<&'static str> {
    let (_, ext) = name.rsplit_once('.')?;
    ["mp4", "webm"]
        .into_iter()
        .find(|e| ext.eq_ignore_ascii_case(e))
}

fn check_video(mut file: &File, ext: &str) -> Result<()> {
    let mut header = [0; 128];
    file.read_exact(&mut header)
        .and_then(|_| file.rewind())
        .map_err(|_| "media")?;
    if video_header(&header, ext) {
        Ok(())
    } else {
        Err("media")
    }
}

pub fn video_header(header: &[u8; 128], ext: &str) -> bool {
    (ext == "mp4" && &header[4..8] == b"ftyp")
        || (ext == "webm"
            && header.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
            && header.windows(4).any(|b| b == b"webm"))
}

impl Source {
    pub fn clip(path: PathBuf, ext: &'static str) -> Result<Self> {
        let file = theme::open_file(&path, VIDEO_LIMIT)?;
        check_video(&file, ext)?;
        let digest = transfer(file, std::io::sink(), VIDEO_LIMIT)?.1;
        Ok(Self {
            keep: false,
            path,
            digest,
            storage: None,
            private: false,
            kind: Content::Clip(ext),
        })
    }
    pub fn standalone(&self) -> bool {
        matches!(self.kind, Content::Clip(_))
            || (self.private && matches!(self.kind, Content::Package(Some(_))))
    }
    fn reopen(&self) -> Result<Input> {
        let input = match &self.storage {
            Some(dir) => Input::revision(&self.path, dir)?,
            None => Input::open(&self.path)?,
        };
        if input.source.digest != self.digest {
            return Err("changed");
        }
        Ok(input)
    }
    fn copy_clip(&self, ext: &str, out: impl Write) -> Result<u64> {
        let file = theme::open_file(&self.path, VIDEO_LIMIT)?;
        check_video(&file, ext)?;
        let (len, digest) = transfer(file, out, VIDEO_LIMIT)?;
        if digest != self.digest {
            return Err("changed");
        }
        Ok(len)
    }

    // Resolve only the selected video. No archive-supplied path reaches the decoder.
    pub fn preview(&self, out: impl Write) -> Result<&'static str> {
        match &self.kind {
            Content::Clip(ext) => {
                self.copy_clip(ext, out)?;
                Ok(ext)
            }
            Content::Package(Some(name)) => {
                let mut input = self.reopen()?;
                media(
                    &mut input.archive,
                    self,
                    record(&input.manifest, name)?,
                    VIDEO_LIMIT,
                    out,
                )?;
                video_ext(name).ok_or("media")
            }
            _ => Err("media"),
        }
    }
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
        Some("mp4" | "webm") => Ok(VIDEO_LIMIT),
        Some("jpg" | "jpeg" | "png" | "gif" | "webp") => Ok(25 << 20),
        _ => Err("format"),
    }
}

// Stream at most the declared length, even if the archive metadata is wrong.
fn copy_entry(zip: &mut Archive, name: &str, entry: Option<&Value>, out: impl Write) -> Result<()> {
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
    let (sent, digest) = transfer(file, out, length)?;
    if sent != length || entry.is_some_and(|e| e["sha256"] != digest) {
        return Err("integrity");
    }
    Ok(())
}

fn transfer(file: impl Read, mut out: impl Write, length: u64) -> Result<(u64, String)> {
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
    Ok((sent, format!("{:x}", digest.finalize())))
}

struct Input {
    archive: Option<Archive>,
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
            digest: hash(&data),
            kind: Content::Package(None),
            storage: None,
            private: false,
        };
        Ok(Self {
            archive: Some(archive),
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
    load_input(Input::open(path)?, None, None)
}
pub fn select(current: &Theme, index: usize) -> Result<Theme> {
    let previous = current.source.as_ref().ok_or("profile")?;
    let mut input = previous.reopen()?;
    input.source.keep = previous.keep;
    load_input(input, Some((current, index)), None)
}

// Library documents carry their own asset table. Never use the media names as
// file paths. Rebuild the package records on demand; a draft's old manifest
// may have different sizes and hashes.
impl Input {
    fn revision(path: &Path, assets: &Path) -> Result<Self> {
        let raw =
            theme::read(path, 16 << 20).map_err(|e| if e == "open" { "revision" } else { e })?;
        let mut doc: Value = serde_json::from_slice(&raw).map_err(|_| "json")?;
        let mut manifest = doc.get_mut("manifest").ok_or("manifest")?.take();
        if manifest["format"] != "coskin.theme"
            || manifest["formatVersion"] != 1
            || manifest["entry"] != "theme.json"
        {
            return Err("manifest");
        }
        let description = serde_json::to_vec(&doc["theme"]).map_err(|_| "theme")?;
        if description.len() as u64 > JSON {
            return Err("size");
        }
        let mut files = vec![
            json!({"path":"theme.json","bytes":description.len(),"sha256":hash(&description)}),
        ];
        let items = doc["assets"]
            .as_object()
            .filter(|a| a.len() <= 510)
            .ok_or("files")?;
        for (name, value) in items {
            if !name.starts_with("assets/") && !name.starts_with("preview/") {
                return Err("path");
            }
            limit(name)?;
            let digest = value.as_str().filter(|s| theme::hex(s, 64)).ok_or("hash")?;
            files.push(json!({"path":name,"sha256":digest.to_ascii_lowercase()}))
        }
        manifest["files"] = files.into();
        Ok(Self {
            manifest,
            description,
            archive: None,
            source: Source {
                keep: false,
                path: path.into(),
                digest: hash(&raw),
                kind: Content::Package(None),
                storage: Some(assets.into()),
                private: false,
            },
        })
    }
}

fn media(
    archive: &mut Option<Archive>,
    source: &Source,
    item: &Value,
    remaining: u64,
    out: impl Write,
) -> Result<u64> {
    let name = item["path"].as_str().ok_or("media")?;
    if let Some(zip) = archive {
        let n = item["bytes"].as_u64().ok_or("entry")?;
        if n > remaining {
            return Err("size");
        }
        copy_entry(zip, name, Some(item), out)?;
        return Ok(n);
    }
    let hash = item["sha256"]
        .as_str()
        .filter(|s| theme::hex(s, 64))
        .ok_or("hash")?;
    let path = source
        .storage
        .as_ref()
        .ok_or("storage")?
        .join(format!("{hash}.bin"));
    let max = limit(name)?.min(remaining);
    let file = theme::open_file(&path, max).map_err(|e| if e == "open" { "media" } else { e })?;
    let (len, digest) = transfer(file, out, max)?;
    if len == 0 || digest != hash {
        return Err("integrity");
    }
    Ok(len)
}
pub fn stored(path: &Path, assets: &Path, id: &str, profile: Option<&str>) -> Result<Theme> {
    let input = Input::revision(path, assets)?;
    if input.manifest["id"] != id {
        return Err("revision");
    }
    load_input(input, None, profile)
}

fn load_input(
    input: Input,
    selection: Option<(&Theme, usize)>,
    profile: Option<&str>,
) -> Result<Theme> {
    let Input {
        mut archive,
        manifest,
        description,
        mut source,
    } = input;
    let mut doc: Value = serde_json::from_slice(&description).map_err(|_| "theme")?;
    source.private = source.storage.is_some()
        && doc["profiles"]
            .as_array()
            .ok_or("profile")?
            .iter()
            .any(|p| {
                p["rules"]
                    .as_array()
                    .is_none_or(|a| a.iter().any(|r| r.get("item").is_some()))
            });
    let (profiles, index) = match selection {
        Some((old, new)) => {
            let mut list = old.profiles.clone();
            let p = list.get_mut(old.selected).ok_or("profile")?;
            p.draft = Some(crate::edit::Edit::capture(old));
            // The previous profile is disposable here. Validate its edits before
            // hiding it so any failed save can identify the profile by name.
            if new != old.selected {
                p.incompatible = recolor(old, &mut doc, &p.id).is_err()
            }
            (list, new)
        }
        None => {
            let list = crate::edit::profiles(&doc)?;
            let index = list
                .iter()
                .position(|p| manifest["defaultProfile"] == p.id)
                .ok_or("profile")?;
            let active = match profile {
                Some(id) => list.iter().position(|p| p.id == id).ok_or("profile")?,
                None => index,
            };
            (list, active)
        }
    };
    let entry = profiles.get(index).ok_or("profile")?;
    let (mut t, photo) = Theme::from_rules(&doc, &entry.id)?;
    if let Some(d) = &entry.draft {
        d.restore(&mut t)
    }
    if let Some((old, _)) = selection {
        t.filename = old.filename.clone()
    }
    t.profiles = profiles;
    t.selected = index;
    t.preferred = match selection {
        Some((old, _)) => old.preferred,
        None => t
            .profiles
            .iter()
            .position(|p| manifest["defaultProfile"] == p.id)
            .ok_or("profile")?,
    };
    if let Some(name) = photo {
        if !name.starts_with("assets/") {
            return Err("path");
        }
        let item = record(&manifest, name)?;
        if video_ext(name).is_some() {
            t.origin = "missing";
            source.kind = Content::Package(Some(name.into()));
            if let Some(dir) = &source.storage {
                let hash = item["sha256"]
                    .as_str()
                    .filter(|s| theme::hex(s, 64))
                    .ok_or("hash")?;
                let poster = dir.join(".coskin-posters-v1").join(format!("{hash}.png"));
                if let Ok(bytes) = theme::read(&poster, 4 << 20)
                    && let Ok(photo) = theme::picture(bytes)
                {
                    t.photo = Some(photo);
                    t.origin = "poster"
                }
            }
        } else {
            let mut data = Vec::new();
            media(&mut archive, &source, item, PACKAGE, &mut data)?;
            t.photo = Some(theme::picture(data)?);
            t.origin = "image";
        }
    }
    if source.private && !source.standalone() {
        source.keep = false;
    }
    t.source = Some(source);
    Ok(t)
}

// Write only changes to this profile, keeping unmapped effects and custom states.
fn recolor(t: &Theme, doc: &mut Value, profile: &str) -> Result<bool> {
    let (old, _) = Theme::from_rules(doc, profile)?;
    let (mut base, mut accent, mut ink) = (
        t.canvas == old.canvas,
        t.accent == old.accent,
        t.ink == old.ink,
    );
    let rules = doc["profiles"]
        .as_array_mut()
        .and_then(|a| a.iter_mut().find(|v| v["id"] == profile))
        .and_then(|p| p["rules"].as_array_mut())
        .ok_or("rules")?;
    let adjusted = crate::edit::apply(t, &old, rules)?;
    if base && accent && ink {
        return Ok(adjusted);
    }
    for rule in rules {
        if rule.get("item").is_some() {
            continue;
        }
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

fn declare(manifest: &mut Value, doc: &Value, t: &Theme) -> Result<()> {
    let req = manifest.get_mut("requirements").ok_or("manifest")?;
    let mut add = |key: &str| -> Result<()> {
        if ["required", "optional"].iter().any(|k| {
            req[k]
                .as_array()
                .is_some_and(|a| a.iter().any(|v| v == key))
        }) {
            return Ok(());
        }
        let optional = req["optional"]
            .as_array_mut()
            .filter(|a| a.len() < 256)
            .ok_or("manifest")?;
        optional.push(json!(key));
        Ok(())
    };
    for p in doc["profiles"].as_array().ok_or("profile")? {
        for rule in p["rules"].as_array().ok_or("rules")? {
            if let Some(target) = rule["target"]
                .as_str()
                .filter(|s| crate::edit::TARGETS.contains(s) || *s == "sidebar.thread-row")
            {
                add(&format!("target:{target}"))?
            }
        }
    }
    for (i, p) in t.profiles.iter().enumerate() {
        let effect = if i == t.selected {
            Some(t.layers.effect)
        } else {
            p.draft.as_ref().map(|d| d.layers.effect)
        };
        if let Some(key) = effect.and_then(|e| e.capability()) {
            add(key)?
        }
    }
    Ok(())
}

pub fn preserve(t: &Theme, source: &Source, file: File) -> Result<()> {
    if let Content::Clip(ext) = source.kind {
        return portable(t, None, Some((source, ext)), file)?
            .sync_all()
            .map_err(|_| "write");
    }
    let Input {
        mut archive,
        mut manifest,
        mut description,
        ..
    } = source.reopen()?;
    let mut doc: Value = serde_json::from_slice(&description).map_err(|_| "theme")?;
    // A local item rule can identify a chat or reference a private asset.
    // Share only the selected global video in a newly built portable theme.
    if source.private {
        let Content::Package(Some(name)) = &source.kind else {
            return Err("private");
        };
        let ext = video_ext(name).ok_or("media")?;
        let digest = record(&manifest, name)?["sha256"]
            .as_str()
            .filter(|s| theme::hex(s, 64))
            .ok_or("hash")?;
        let path = source
            .storage
            .as_ref()
            .ok_or("storage")?
            .join(format!("{digest}.bin"));
        let clip = Source {
            path,
            kind: Content::Clip(ext),
            storage: None,
            digest: digest.into(),
            keep: true,
            private: false,
        };
        return preserve(t, &clip, file);
    }
    let selected = &t.profiles.get(t.selected).ok_or("profile")?.id;
    let mut edited = recolor(t, &mut doc, selected)?;
    for p in &t.profiles {
        if p.id != *selected
            && let Some(draft) = &p.draft
        {
            let mut other = Theme::from_rules(&doc, &p.id)?.0;
            draft.restore(&mut other);
            edited |= recolor(&other, &mut doc, &p.id)?;
        }
    }
    if edited {
        declare(&mut manifest, &doc, t)?;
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
    }
    let selected = &t.profiles.get(t.preferred).ok_or("profile")?.id;
    if edited || manifest["defaultProfile"] != *selected {
        manifest["defaultProfile"] = json!(selected);
        let id = hash(&serde_json::to_vec(&(&manifest["files"], selected)).map_err(|_| "encode")?);
        manifest["id"] = json!(format!("org.coskin.studio.t{}", &id[..16]));
        manifest["name"] = json!(format!("CoSkin {}", &id[..6]));
    }
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut output = ZipWriter::new(file);
    let mut used = description.len() as u64;
    for item in manifest["files"].as_array_mut().ok_or("files")? {
        let name = item["path"].as_str().ok_or("path")?;
        output.start_file(name, options).map_err(|_| "zip")?;
        if name == "theme.json" {
            output.write_all(&description).map_err(|_| "write")?
        } else {
            let len = media(&mut archive, source, item, PACKAGE - used, &mut output)?;
            used += len;
            if source.storage.is_some() {
                item["bytes"] = json!(len)
            }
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
    Ok(portable(t, png, None, Cursor::new(Vec::new()))?.into_inner())
}
fn portable<W: Write + Seek>(
    t: &Theme,
    png: Option<&[u8]>,
    clip: Option<(&Source, &str)>,
    writer: W,
) -> Result<W> {
    let image = clip
        .map(|(_, ext)| format!("assets/wall.{ext}"))
        .or_else(|| png.map(|_| "assets/wall.png".into()));
    let [app, main, side, composer] = [0, 1, 2, 3].map(|i| t.layers.alpha(i));
    let mut bg = json!({"color":t.canvas,"opacity":1});
    let mut media = json!({"fit":"cover","position":{"x":t.anchor[0],"y":t.anchor[1]}});
    if let Some(name) = &image {
        media["image"] = json!(name);
        media["opacity"] = json!(t.layers.alpha(t.layers.media));
        if clip.is_some() && t.layers.speed != 1. {
            media["videoPlaybackRate"] = json!(t.layers.speed)
        }
        if t.layers.media == 0 {
            bg = media.take()
        } else {
            bg["opacity"] = json!(app)
        }
    }
    let base = |target: &str, id: &str, style: Value| json!({"target":target,"id":id,"states":{"base":{"style":style}}});
    let surface = |opacity: f64| json!({"background":{"color":t.canvas,"opacity":opacity},"text":{"color":t.ink}});
    let mut rules = [
        base("app.background", "app", json!({"background":bg})),
        base("main.surface", "main", surface(main)),
        base("sidebar.surface", "side", surface(side)),
        base("navigation.bar", "rail", surface(0.78)),
        base("composer.surface", "input", surface(composer)),
        json!({"id":"row","target":"sidebar.thread-row","states":{
            "base":{"style":{"text":{"color":t.ink}}},
            "selected":{"style":{"text":{"color":t.accent},"background":{"color":t.accent,"opacity":0.11}}}
        }}),
    ];
    if image.is_some() && t.layers.media == 1 {
        rules[1]["states"]["base"]["style"]["background"] = media
    }
    if let Some(motion) = t.layers.effect.motion() {
        rules[5]["states"]["base"]["motion"] = motion
    }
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
    let mut files: Vec<_> = records
        .iter()
        .map(|(path, data)| json!({"path":path,"bytes":data.len(),"sha256":hash(data)}))
        .collect();
    let mut zip = ZipWriter::new(writer);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    if let (Some((source, ext)), Some(name)) = (clip, image) {
        zip.start_file(&name, options).map_err(|_| "zip")?;
        let size = source.copy_clip(ext, &mut zip)?;
        files.push(json!({"path":name,"bytes":size,"sha256":source.digest}));
    }
    let digest = hash(&serde_json::to_vec(&files).map_err(|_| "encode")?);
    let manifest=serde_json::to_vec(&json!({
        "format":"coskin.theme","formatVersion":1,"entry":"theme.json","defaultProfile":"default",
        "id":format!("org.coskin.studio.t{}",&digest[..16]),"name":format!("CoSkin {}",&digest[..6]),
        "version":"1.0.0","engine":{"minVersion":"0.1.0"},"author":{"name":"CoSkin"},
        "requirements":{"required":required,"optional":t.layers.effect.capability().as_slice()},"files":files
    })).map_err(|_|"encode")?;
    records.push(("manifest.json", &manifest));
    for (name, data) in records {
        zip.start_file(name, options).map_err(|_| "zip")?;
        zip.write_all(data).map_err(|_| "zip")?;
    }
    zip.finish().map_err(|_| "zip")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::export;
    const ART: &[u8] = include_bytes!("../../assets/coskin-preview.png");
    fn profiles_fixture(path: &Path) {
        let rule = json!({"target":"main.surface","id":"main","states":{
            "base":{"style":{"background":{"color":"#121212","opacity":0.5},"text":{"color":"#ffffff"}}},
            "hover":{"style":{"background":{"opacity":0.88}}}
        }});
        let data = serde_json::to_vec(&json!({"profiles":[
            {"id":"blue","name":"아침","rules":[rule]},
            {"id":"red","name":"저녁","rules":[rule]},
            {"id":"none","name":"Empty","rules":[]}
        ]}))
        .unwrap();
        let m = json!({"format":"coskin.theme","formatVersion":1,"entry":"theme.json","defaultProfile":"blue",
            "requirements":{"required":["target:main.surface"],"optional":["effect:fade@1"]},
            "files":[{"path":"theme.json","sha256":hash(&data),"bytes":data.len()}]});
        let mut zip = ZipWriter::new(File::create(path).unwrap());
        for (name, bytes) in [
            ("theme.json", data),
            ("manifest.json", serde_json::to_vec(&m).unwrap()),
        ] {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(&bytes).unwrap()
        }
        zip.finish().unwrap();
    }
    #[test]
    fn drafts_are_isolated_and_only_explicit_choices_change_the_default() {
        use crate::edit::{Effect, Slider};
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("multiple.coskin");
        profiles_fixture(&path);
        let mut t = Theme::from_file(&path).unwrap();
        t.source.as_mut().unwrap().keep = true;
        let first = select(&t, 1).unwrap();
        let save = |theme: &Theme| {
            let file = d.path().join("copy.coskin");
            preserve(
                theme,
                theme.source.as_ref().unwrap(),
                File::create(&file).unwrap(),
            )
            .unwrap();
            Input::open(&file).unwrap()
        };
        let unedited = save(&first);
        assert_eq!(
            unedited.description,
            Input::open(&path).unwrap().description
        );
        assert_eq!(unedited.manifest["defaultProfile"], "blue");
        t.canvas = "#111111".into();
        t.layers.effect = Effect::Fade;
        let s = Slider::Opacity(3);
        assert!(s.inherited(&t));
        s.set(&mut t, 87);
        let mut other = select(&t, 1).unwrap();
        assert_eq!(other.canvas, "#121212");
        assert!(s.inherited(&other));
        assert!(other.source.as_ref().unwrap().keep);
        other.preferred = 1;
        other.layers.effect = Effect::Slide;
        other.layers.opacity[1] = Some(0.26);
        let back = select(&other, 0).unwrap();
        assert_eq!(back.preferred, 1);
        assert_eq!(back.layers, t.layers);
        assert_eq!(back.canvas, t.canvas);
        let changed = save(&back);
        assert_eq!(changed.manifest["defaultProfile"], "red");
        let caps = changed.manifest["requirements"]["optional"]
            .as_array()
            .unwrap();
        for cap in [
            "target:composer.surface",
            "effect:fade@1",
            "effect:move.slide@1",
            "target:sidebar.thread-row",
        ] {
            assert_eq!(caps.iter().filter(|v| *v == cap).count(), 1)
        }
        let doc: Value = serde_json::from_slice(&changed.description).unwrap();
        let r = &doc["profiles"][0]["rules"];
        assert_eq!(
            r[0]["states"]["hover"]["style"]["background"]["opacity"],
            0.88
        );
        assert_eq!(
            r[1]["states"]["base"]["style"]["background"]["opacity"],
            0.87
        );
        assert_eq!(doc["profiles"][2]["rules"], json!([]));
        let reopened = load(&d.path().join("copy.coskin")).unwrap();
        assert_eq!(reopened.selected, 1);
        assert_eq!(reopened.layers.opacity[1], Some(0.26));
        assert_eq!(reopened.canvas, "#121212");
        assert!(select(&t, 3).is_err());
        std::fs::write(&path, crate::package::save(&t, None).unwrap()).unwrap();
        assert!(matches!(select(&t, 1), Err("changed")));
    }
    #[test]
    fn main_media_uses_position_without_applying_video_speed_to_images() {
        use crate::edit::Slider;
        let tmp = tempfile::tempdir().unwrap();
        let mut t = Theme::palette("#123456", None, None);
        t.layers.media = 1;
        t.anchor = [0.25, 0.75];
        Slider::Speed.set(&mut t, 40);
        assert_eq!(t.layers.speed, 4.);
        Slider::Speed.set(&mut t, -2);
        assert_eq!(t.layers.speed, 0.1);
        let p = tmp.path().join("main.coskin");
        std::fs::write(&p, save(&t, Some(ART)).unwrap()).unwrap();
        let opened = load(&p).unwrap();
        assert!(opened.photo.is_some());
        assert_eq!(opened.layers.media, 1);
        assert_eq!(opened.anchor, t.anchor);
        assert_eq!(opened.layers.speed, 1.);
    }
    #[test]
    fn ambiguous_or_oversized_profiles_are_rejected() {
        use crate::edit::profiles;
        let p = json!({"id":"duplicate"});
        for list in [
            vec![],
            vec![p.clone(); 2],
            vec![p; 33],
            vec![json!({"id":"a/b"})],
        ] {
            assert!(profiles(&json!({"profiles":list})).is_err())
        }
    }
    #[test]
    fn explicit_video_opt_in_and_replacement_are_isolated() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("영상.MP4");
        let mut data = vec![0u8; 1024];
        std::fs::write(&file, &data).unwrap();
        assert!(Theme::from_file(&file).is_err());
        data[4..8].copy_from_slice(b"ftyp");
        std::fs::write(&file, &data).unwrap();
        let mut t = Theme::from_file(&file).unwrap();
        assert!(!t.source.as_ref().unwrap().keep);
        let dir = d.path().join("without");
        export::bundle(&t, &dir, 63).unwrap();
        let path = dir.join("Codex/CoSkin.coskin");
        assert_eq!(Input::open(&path).unwrap().archive.unwrap().len(), 2);
        t.source.as_mut().unwrap().keep = true;
        t.layers.speed = 1.8;
        let dir = d.path().join("with");
        export::bundle(&t, &dir, 63).unwrap();
        let archive = load(&dir.join("Codex/CoSkin.coskin")).unwrap();
        assert_eq!(archive.layers.speed, 1.8);
        let mut preview = Vec::new();
        let archived = archive.source.as_ref().unwrap();
        assert_eq!(archived.preview(&mut preview), Ok("mp4"));
        assert_eq!(preview, data);
        assert!(!archived.keep);
        assert!(!dir.join("T3/coskin.png").exists());
        let photo = d.path().join("still.png");
        std::fs::write(&photo, ART).unwrap();
        assert!(t.clone().with_photo(&photo).unwrap().source.is_none());
        data[256] = 1;
        std::fs::write(&file, data).unwrap();
        let out = d.path().join("changed");
        assert_eq!(export::bundle(&t, &out, 1), Err("changed"));
        assert!(!out.exists());
    }

    #[test]
    fn archived_preview_revalidates_before_decode() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("a.webm");
        let mut data = [0; 512];
        data[..8].copy_from_slice(b"\x1a\x45\xdf\xa3webm");
        std::fs::write(&file, data).unwrap();
        let mut t = Theme::from_file(&file).unwrap();
        t.source.as_mut().unwrap().keep = true;
        let bundle = d.path().join("out");
        export::bundle(&t, &bundle, 1).unwrap();
        let path = bundle.join("Codex/CoSkin.coskin");
        let source = load(&path).unwrap().source.unwrap();
        let mut bytes = std::fs::read(&path).unwrap();
        let offset = bytes.windows(8).position(|v| v == &data[..8]).unwrap();
        bytes[offset + 30] ^= 1;
        std::fs::write(&path, bytes).unwrap();
        assert!(source.preview(std::io::sink()).is_err());
        std::fs::write(&path, save(&t, None).unwrap()).unwrap();
        assert_eq!(source.preview(std::io::sink()), Err("changed"));
    }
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
            updated.archive.as_mut().unwrap(),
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
        assert_eq!(limit("assets/video.webm").unwrap(), VIDEO_LIMIT);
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
