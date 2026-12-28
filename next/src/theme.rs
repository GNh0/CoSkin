//! Theme input is read-only. Never execute scripts, follow asset filenames from a
//! package, or save changes to a library owned by the stable version.
use image::{DynamicImage, ImageDecoder, ImageReader, Limits};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::File,
    io::{Cursor, Read},
    path::{Path, PathBuf},
};

pub type Result<T> = std::result::Result<T, &'static str>;
#[derive(Clone)]
pub struct Theme {
    pub canvas: String,
    pub ink: String,
    pub accent: String,
    pub source: Option<crate::package::Source>,
    pub photo: Option<DynamicImage>,
    pub origin: &'static str,
    pub filename: String,
    pub anchor: [f32; 2],
    pub layers: crate::edit::Layers,
    pub profiles: Vec<crate::edit::Profile>,
    pub selected: usize,
    pub preferred: usize,
}

pub(crate) fn local(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    use windows_sys::Win32::{
        Storage::FileSystem::GetDriveTypeW,
        System::WindowsProgramming::{DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE},
    };
    let Some(Component::Prefix(p)) = path.components().next() else {
        return false;
    };
    let Prefix::Disk(drive) = p.kind() else {
        return false;
    };
    path.is_absolute()
        && matches!(
            unsafe { GetDriveTypeW([drive as u16, 58, 92, 0].as_ptr()) },
            DRIVE_FIXED | DRIVE_REMOVABLE | DRIVE_RAMDISK
        )
}
pub fn open_file(path: &Path, max: u64) -> Result<File> {
    if !local(path) {
        return Err("storage");
    }
    let file = File::open(path).map_err(|_| "open")?;
    if !file.metadata().is_ok_and(|m| m.is_file() && m.len() <= max) {
        return Err("size");
    }
    Ok(file)
}
pub fn read(path: &Path, max: u64) -> Result<Vec<u8>> {
    let file = open_file(path, max)?;
    let mut v = Vec::new();
    file.take(max + 1).read_to_end(&mut v).map_err(|_| "read")?;
    if v.len() as u64 > max {
        return Err("size");
    }
    Ok(v)
}
fn json(path: &Path) -> Result<Value> {
    serde_json::from_slice(&read(path, 16 << 20)?).map_err(|_| "json")
}
fn hex(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|v| v.is_ascii_hexdigit())
}
pub fn valid(s: &str) -> bool {
    s.strip_prefix('#').is_some_and(|s| hex(s, 6))
}
fn color(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| valid(s))
}
fn luminance(s: &str) -> f32 {
    [0.2126, 0.7152, 0.0722]
        .iter()
        .enumerate()
        .map(|(i, w)| {
            let x =
                u8::from_str_radix(&s[2 * i + 1..2 * i + 3], 16).unwrap_or_default() as f32 / 255.;
            w * if x <= 0.04045 {
                x / 12.92
            } else {
                ((x + 0.055) / 1.055).powf(2.4)
            }
        })
        .sum()
}
pub fn contrast(a: &str, b: &str) -> f32 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}
pub fn picture(bytes: Vec<u8>) -> Result<DynamicImage> {
    let mut r = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| "format")?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 << 20);
    r.limits(limits);
    let mut decoder = r.into_decoder().map_err(|_| "image")?;
    if decoder.total_bytes() > 128 << 20 {
        return Err("size");
    }
    let orientation = decoder.orientation().map_err(|_| "metadata")?;
    let mut img = DynamicImage::from_decoder(decoder).map_err(|_| "image")?;
    img.apply_orientation(orientation);
    if img.width() == 0 || img.height() == 0 {
        return Err("empty");
    }
    Ok(if img.width() > 1920 || img.height() > 1200 {
        img.thumbnail(1920, 1200)
    } else {
        img
    })
}

pub fn flatten(img: &DynamicImage, bg: &str) -> image::RgbImage {
    let [r, g, b] = [0, 2, 4].map(|i| u8::from_str_radix(&bg[i + 1..i + 3], 16).unwrap_or(0));
    let pixel = image::Rgba([r, g, b, 255]);
    let mut sheet = image::RgbaImage::from_pixel(img.width(), img.height(), pixel);
    image::imageops::overlay(&mut sheet, img, 0, 0);
    DynamicImage::ImageRgba8(sheet).into_rgb8()
}
pub fn home() -> Result<PathBuf> {
    Ok(PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("profile")?).join("CoSkin"))
}
impl Theme {
    pub fn palette(bg: &str, text: Option<&str>, accent: Option<&str>) -> Self {
        let dark = luminance(bg) < 0.179;
        let ink = text.filter(|c| contrast(c, bg) >= 4.5).unwrap_or(if dark {
            "#ffffff"
        } else {
            "#000000"
        });
        let accent = accent.filter(|c| contrast(c, bg) >= 3.).unwrap_or(if dark {
            "#a7caff"
        } else {
            "#254472"
        });
        Self {
            canvas: bg.into(),
            ink: ink.into(),
            accent: if contrast(bg, accent) >= 3. {
                accent.into()
            } else {
                ink.into()
            },
            source: None,
            photo: None,
            origin: "palette",
            filename: String::new(),
            anchor: [0.5; 2],
            layers: Default::default(),
            profiles: Vec::new(),
            selected: 0,
            preferred: 0,
        }
    }
    pub fn mode(&self) -> &'static str {
        if luminance(&self.canvas) < 0.179 {
            "dark"
        } else {
            "light"
        }
    }
    pub fn with_photo(mut self, path: &Path) -> Result<Self> {
        let name = path
            .file_name()
            .ok_or("path")?
            .to_string_lossy()
            .into_owned();
        if path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("coskin"))
        {
            let mut theme = crate::package::load(path)?;
            theme.filename = name;
            return Ok(theme);
        }
        let path = std::path::absolute(path).map_err(|_| "path")?;
        self.selected = 0;
        self.profiles.clear();
        self.preferred = 0;
        self.layers.media = 0;
        if let Some(ext) = crate::package::video_ext(&name) {
            self.source = Some(crate::package::Source::clip(path, ext, None)?);
            self.photo = None;
            self.origin = "missing";
            self.filename = name;
            self.anchor = [0.5; 2];
            return Ok(self);
        }
        self.photo = Some(picture(read(&path, 32 << 20)?)?);
        self.origin = "image";
        self.filename = name;
        self.source = None;
        self.anchor = [0.5; 2];
        Ok(self)
    }
    pub fn from_file(path: &Path) -> Result<Self> {
        Self::palette("#141b29", Some("#ecf1fc"), None).with_photo(path)
    }
    pub fn from_rules<'a>(doc: &'a Value, profile: &str) -> Result<(Self, Option<&'a str>)> {
        let rules = doc["profiles"]
            .as_array()
            .and_then(|profiles| profiles.iter().find(|p| p["id"] == profile))
            .and_then(|p| p["rules"].as_array())
            .ok_or("rules")?;
        let style = |target: &str| {
            rules
                .iter()
                .find(|r| r["target"] == target)
                .map(|r| &r["states"]["base"]["style"])
                .unwrap_or(&Value::Null)
        };
        let background = &style("app.background")["background"];
        let main = style("main.surface");
        let canvas = color(&main["background"]["color"])
            .or_else(|| color(&background["color"]))
            .unwrap_or("#171c28");
        let ink = color(&main["text"]["color"]);
        let mut picks = rules
            .iter()
            .filter_map(|r| color(&r["states"]["selected"]["style"]["text"]["color"]));
        let accent = picks
            .clone()
            .find(|s| Some(*s) != ink)
            .or_else(|| picks.next());
        let mut theme = Self::palette(canvas, ink, accent);
        for (i, key) in crate::edit::TARGETS.iter().enumerate() {
            let bg = &style(key)["background"];
            theme.layers.opacity[i] = bg
                .is_object()
                .then(|| bg["opacity"].as_f64().unwrap_or(1.).clamp(0., 1.));
        }
        let background =
            if !background["image"].is_string() && main["background"]["image"].is_string() {
                theme.layers.media = 1;
                &main["background"]
            } else {
                background
            };
        theme.layers.speed = background["videoPlaybackRate"]
            .as_f64()
            .unwrap_or(1.)
            .clamp(0.1, 4.);
        let Some(name) = background["image"].as_str() else {
            return Ok((theme, None));
        };
        theme.anchor = ["x", "y"].map(|a| {
            background["position"][a]
                .as_f64()
                .unwrap_or(0.5)
                .clamp(0., 1.) as f32
        });
        Ok((theme, Some(name)))
    }
    pub fn load(dir: &Path) -> Result<Self> {
        if !local(dir) {
            return Err("storage");
        }
        let lib =
            json(&dir.join("library.json")).map_err(|e| if e == "open" { "library" } else { e })?;
        if !lib["enabled"].as_bool().unwrap_or(true) {
            return Err("disabled");
        }
        let binding = &lib["bindings"]["global"];
        let id = binding["id"].as_str().ok_or("binding")?;
        let key = lib["themes"][id]["key"]
            .as_str()
            .filter(|v| hex(v, 32))
            .ok_or("key")?;
        let revision = binding["revision"].as_u64().ok_or("revision")?;
        let doc = json(&dir.join(format!("revision-{key}-{revision}.json")))
            .map_err(|e| if e == "open" { "revision" } else { e })?;
        let profile = binding["profile"].as_str().ok_or("profile")?;
        let (mut theme, image) = Self::from_rules(&doc["theme"], profile)?;
        let Some(name) = image else { return Ok(theme) };
        let hash = doc["assets"][name]
            .as_str()
            .filter(|h| hex(h, 64))
            .ok_or("hash")?
            .to_ascii_lowercase();
        let prefs = dir.join("runtime-preferences.json");
        let assets = if prefs.exists() {
            json(&prefs)?["assetStoragePath"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
        } else {
            None
        }
        .unwrap_or_else(|| dir.join("assets"));
        if !local(&assets) {
            return Err("storage");
        }
        let bytes = if let Some(ext) = crate::package::video_ext(name) {
            theme.source = Some(crate::package::Source::clip(
                assets.join(format!("{hash}.bin")),
                ext,
                Some(hash.clone()),
            )?);
            theme.origin = "poster";
            match read(
                &assets
                    .join(".coskin-posters-v1")
                    .join(format!("{hash}.png")),
                4 << 20,
            ) {
                Ok(bytes) => bytes,
                Err("open") => {
                    theme.origin = "missing";
                    return Ok(theme);
                }
                Err(e) => return Err(e),
            }
        } else {
            theme.origin = "image";
            let data = read(&assets.join(format!("{hash}.bin")), 32 << 20)
                .map_err(|e| if e == "open" { "media" } else { e })?;
            if format!("{:x}", Sha256::digest(&data)) != hash {
                return Err("integrity");
            }
            data
        };
        theme.photo = Some(picture(bytes)?);
        Ok(theme)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_nonlocal_paths() {
        for path in [
            "//server/share",
            r"\\server\share",
            r"\\?\C:\assets",
            "C:relative",
        ] {
            assert!(!local(Path::new(path)))
        }
        assert!(local(&std::env::temp_dir()))
    }
    #[test]
    fn composite_and_keep_colors() {
        let mut img = image::RgbaImage::new(2, 2);
        img.put_pixel(0, 0, image::Rgba([231, 38, 71, 0]));
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("pixel.png");
        img.save(&path).unwrap();
        let t = Theme::palette("#111222", None, Some("#cceeff"))
            .with_photo(&path)
            .unwrap();
        assert_eq!(t.accent, "#cceeff");
        assert_eq!(
            flatten(t.photo.as_ref().unwrap(), &t.canvas)
                .get_pixel(0, 0)
                .0,
            [17, 18, 34]
        );
    }
    #[test]
    fn rotated_jpeg() {
        let mut bytes = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(10, 5)
            .write_to(&mut bytes, image::ImageFormat::Jpeg)
            .unwrap();
        let mut data = bytes.into_inner();
        let meta=b"\xff\xe1\x00\x22Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
        data.splice(2..2, meta.iter().copied());
        let img = picture(data).unwrap();
        assert_eq!((img.width(), img.height()), (5, 10));
    }
    #[test]
    fn reject_paths() {
        for bad in [
            "../evil",
            "",
            r"\\server\share",
            "0123456789012345678901234567890/",
        ] {
            assert!(!hex(bad, 32))
        }
    }
    #[test]
    fn strict_colors() {
        for bad in ["#eee", "red", "url(hi)", "#ab00ff;", "#aß010"] {
            assert!(color(&Value::from(bad)).is_none())
        }
    }
    #[test]
    fn no_low_contrast_foreground() {
        for n in 0..=255 {
            let c = format!("#{n:02x}{n:02x}{n:02x}");
            let p = Theme::palette(&c, Some(&c), Some(&c));
            assert!(contrast(&c, &p.ink) >= 4.5 && contrast(&c, &p.accent) >= 3.);
        }
    }
    #[test]
    fn invalid_media() {
        assert!(picture(vec![0; 16]).is_err())
    }
}
