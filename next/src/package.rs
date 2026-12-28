//! Import a static projection of a v1 theme. Never extract a ZIP, read drafts,
//! install effects, or follow paths from the manifest on the filesystem.
use crate::theme::{self, Result, Theme};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    io::{Cursor, Read, Write},
    path::Path,
};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

type Archive = ZipArchive<Cursor<Vec<u8>>>;

fn entry(zip: &mut Archive, name: &str, limit: u64) -> Result<Vec<u8>> {
    let file = zip.by_name(name).map_err(|_| "entry")?;
    if !matches!(
        file.compression(),
        CompressionMethod::Stored | CompressionMethod::Deflated
    ) || file.size() > limit
    {
        return Err("size");
    }
    let mut bytes = vec![];
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "entry")?;
    if bytes.len() as u64 > limit {
        return Err("size");
    }
    Ok(bytes)
}
fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

pub fn load(path: &Path) -> Result<Theme> {
    let path = std::path::absolute(path).map_err(|_| "path")?;
    let mut zip =
        ZipArchive::new(Cursor::new(theme::read(&path, 64 << 20)?)).map_err(|_| "archive")?;
    if zip.len() > 512 {
        return Err("size");
    }
    let manifest: Value = serde_json::from_slice(&entry(&mut zip, "manifest.json", 1 << 20)?)
        .map_err(|_| "manifest")?;
    if manifest["format"] != "coskin.theme"
        || manifest["formatVersion"] != 1
        || manifest["entry"] != "theme.json"
    {
        return Err("manifest");
    }
    let files = manifest["files"].as_array().ok_or("files")?;
    let mut get = |name: &str, max| {
        let file = files.iter().find(|f| f["path"] == name).ok_or("missing")?;
        let bytes = entry(&mut zip, name, max)?;
        if file["bytes"] != bytes.len()
            || file["sha256"]
                .as_str()
                .is_none_or(|h| !h.eq_ignore_ascii_case(&hash(&bytes)))
        {
            return Err("integrity");
        }
        Ok(bytes)
    };
    let doc = serde_json::from_slice(&get("theme.json", 4 << 20)?).map_err(|_| "theme")?;
    let profile = manifest["defaultProfile"].as_str().ok_or("profile")?;
    let (mut theme, photo) = Theme::from_rules(&doc, profile)?;
    if let Some(name) = photo {
        if !name.starts_with("assets/")
            || name.contains('\\')
            || name.split('/').any(|x| matches!(x, "" | "." | ".."))
        {
            return Err("path");
        }
        match name
            .rsplit('.')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "png" | "jpg" | "jpeg" | "gif" | "webp" => {
                theme.photo = Some(theme::picture(get(name, 32 << 20)?)?);
                theme.origin = "image";
            }
            "mp4" | "webm" => theme.origin = "missing",
            _ => return Err("format"),
        }
    }
    Ok(theme)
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
