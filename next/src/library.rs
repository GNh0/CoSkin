//! Read the local catalogue without walking revision history or loading assets.
//! Only an explicitly opened revision may provide media for a new export.
use crate::theme::{self, Result, Theme, hex, json, local};
use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Clone)]
pub struct Entry {
    pub name: String,
    pub id: String,
    key: String,
    group: String,
    tags: Vec<String>,
    pub applied: Option<u64>,
    pub colors: Option<[u32; 2]>,
    pub star: bool,
    search: String,
    pub revision: u64,
}
impl Entry {
    fn parse(id: &str, doc: &Value) -> Option<Self> {
        if id.is_empty() || id.len() > 256 || id.chars().any(char::is_control) {
            return None;
        }
        let record = &doc["themes"][id];
        let key = record["key"].as_str().filter(|s| hex(s, 32))?;
        let label = |s: &str| {
            s.chars()
                .take(256)
                .filter(|c| !c.is_control())
                .collect::<String>()
        };
        let name = label(
            record["name"]
                .as_str()
                .filter(|n| !n.trim().is_empty())
                .unwrap_or(id),
        );
        let org = &doc["organization"];
        let meta = &org["themes"][id];
        let group = label(
            meta["groupId"]
                .as_str()
                .and_then(|k| org["groups"][k].as_str())
                .unwrap_or(""),
        );
        let mut search = format!("{name} {group} {id}").to_lowercase();
        let tags = meta["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .take(64)
            .filter_map(Value::as_str)
            .map(label)
            .collect::<Vec<_>>();
        for tag in &tags {
            search.push(' ');
            search.push_str(&tag.to_lowercase());
        }
        let selected = &doc["bindings"]["global"];
        let applied = selected["revision"]
            .as_u64()
            .filter(|_| doc["enabled"] != false && selected["id"] == id);
        Some(Self {
            group,
            tags,
            applied,
            colors: None,
            search,
            star: meta["favorite"] == true,
            id: id.to_owned(),
            key: key.to_owned(),
            revision: record["revision"].as_u64()?,
            name,
        })
    }
    fn matches(&self, lower: &str) -> bool {
        lower
            .split_whitespace()
            .all(|term| self.search.contains(term))
    }
    pub fn subtitle(&self, query: &str) -> String {
        let version = match self.applied {
            Some(n) if n == self.revision => format!("v{n} 적용 중"),
            Some(n) => format!("최신 v{} · v{n} 적용 중", self.revision),
            None => format!("v{}", self.revision),
        };
        if let Some(tag) = self.tags.iter().find(|tag| {
            query
                .split_whitespace()
                .any(|q| tag.to_lowercase().contains(q))
        }) {
            format!("{version}   #{tag}")
        } else {
            let label = if self.group.is_empty() {
                &self.id
            } else {
                &self.group
            };
            format!("{version}   {label}")
        }
    }
    fn path(&self, dir: &Path) -> PathBuf {
        dir.join(format!("revision-{}-{}.json", self.key, self.revision))
    }
    // Only read JSON for the visible page. Do not decode any image or movie.
    pub fn swatch(&self) -> Option<[u32; 2]> {
        let raw = theme::read(&self.path(&theme::home().ok()?), 2 << 20).ok()?;
        let doc: Value = serde_json::from_slice(&raw).ok()?;
        if doc["manifest"]["id"] != self.id {
            return None;
        }
        let id = doc["manifest"]["defaultProfile"].as_str()?;
        let (t, _) = Theme::from_rules(&doc["theme"], id).ok()?;
        Some([crate::canvas::rgb(&t.canvas), crate::canvas::rgb(&t.accent)])
    }
    pub fn open(&self, dir: &Path, profile: Option<&str>) -> Result<Theme> {
        let path = self.path(dir);
        let mut t = crate::package::stored(&path, &storage(dir)?, &self.id, profile)?;
        t.filename = self.name.clone();
        Ok(t)
    }
}
fn storage(dir: &Path) -> Result<PathBuf> {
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
    local(&assets).then_some(assets).ok_or("storage")
}
fn catalogue(dir: &Path) -> Result<Value> {
    json(&dir.join("library.json")).map_err(|e| if e == "open" { "library" } else { e })
}
pub fn current(dir: &Path) -> Result<Theme> {
    let doc = catalogue(dir)?;
    if !doc["enabled"].as_bool().unwrap_or(true) {
        return Err("disabled");
    }
    let binding = &doc["bindings"]["global"];
    let id = binding["id"].as_str().ok_or("binding")?;
    let mut e = Entry::parse(id, &doc).ok_or("key")?;
    // The global binding can remain on a previous revision after edits.
    e.revision = binding["revision"].as_u64().ok_or("revision")?;
    let profile = binding["profile"].as_str().ok_or("profile")?;
    e.open(dir, Some(profile))
}
pub fn list(dir: &Path) -> Result<Vec<Entry>> {
    if local(dir) && matches!(dir.join("library.json").try_exists(), Ok(false)) {
        return Ok(vec![]);
    }
    let doc = catalogue(dir)?;
    let mut entries: Vec<_> = doc["themes"]
        .as_object()
        .filter(|m| m.len() <= 16384)
        .ok_or("library")?
        .keys()
        .filter_map(|id| Entry::parse(id, &doc))
        .collect();
    entries.sort_by_cached_key(|e| (!e.star, e.name.to_lowercase()));
    Ok(entries)
}
pub fn open(key: &str) -> Result<Theme> {
    let dir = theme::home()?;
    Entry::parse(key, &catalogue(&dir)?)
        .ok_or("theme")?
        .open(&dir, None)
}

pub struct Shelf {
    pub entries: Vec<Entry>,
    pub field: crate::search::Field,
    pub selected: Vec<usize>,
    pub start: usize,
    pub capacity: usize,
    pub query: String,
    pub scroll: f32,
}
impl Shelf {
    pub fn new(entries: Vec<Entry>, field: crate::search::Field) -> Self {
        Self {
            selected: (0..entries.len()).collect(),
            entries,
            field,
            start: 0,
            capacity: 1,
            query: String::new(),
            scroll: 0.,
        }
    }
    pub fn filter(&mut self) -> bool {
        let text = self.field.text();
        let lower = text.to_lowercase();
        if lower == self.query {
            return false;
        }

        self.selected = (0..self.entries.len())
            .filter(|i| self.entries[*i].matches(&lower))
            .collect();
        self.query = lower;
        self.scroll = 0.;
        self.start = 0;
        true
    }
    pub fn page(&mut self, forward: bool) {
        let next = if forward {
            self.start + self.capacity
        } else {
            self.start.saturating_sub(self.capacity)
        };
        if next < self.selected.len() {
            self.start = next
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::package;
    use serde_json::json;
    use std::fs;
    const KEY: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    fn catalog() -> Value {
        json!({"themes":{"sky":{"name":"Sky","key":KEY,"revision":3},"a":{"revision":1,"key":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}},
            "bindings":{"global":{"id":"sky","revision":1,"profile":"dark"}},
            "organization":{"groups":{"g":"채색"},"themes":{"sky":{"favorite":true,"groupId":"g","tags":["바다","Aqua"]}}}})
    }
    fn save(dir: &Path, rev: u64, name: &str) -> PathBuf {
        fs::write(dir.join("library.json"), catalog().to_string()).unwrap();
        let p = dir.join(format!("revision-{KEY}-{rev}.json"));
        let v = json!({"theme":{"profiles":[{"id":"day","name":name,"rules":[]},{"id":"dark","name":name,"rules":[]}]},
           "manifest":{"format":"coskin.theme","formatVersion":1,"id":"sky","entry":"theme.json","defaultProfile":"day","requirements":{"required":[],"optional":[]}},"assets":{}});
        fs::write(&p, v.to_string()).unwrap();
        p
    }
    #[test]
    fn latest_is_not_the_pinned_revision() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        save(dir, 1, "before");
        save(dir, 3, "after");
        let applied = current(dir).unwrap();
        assert_eq!((applied.selected, applied.preferred), (1, 0));
        assert_eq!(applied.profiles[1].name, "before");
        let list = list(dir).unwrap();
        assert_eq!(list[0].id, "sky");
        assert_eq!(list[0].applied, Some(1));
        let latest = list[0].open(dir, None).unwrap();
        assert_eq!(latest.selected, 0);
        assert_eq!(latest.profiles[0].name, "after");
        let out = dir.join("out.coskin");
        package::preserve(
            &applied,
            applied.source.as_ref().unwrap(),
            fs::File::create(&out).unwrap(),
        )
        .unwrap();
        let copy = package::load(&out).unwrap();
        assert_eq!(copy.selected, 0);
        assert_eq!(copy.profiles[0].name, "before");
    }
    #[test]
    fn search_includes_tags_and_groups_but_rejects_malformed_keys() {
        let mut doc = catalog();
        let e = Entry::parse("sky", &doc).unwrap();
        assert!(e.matches("채색 sky 바다 aqua"));
        assert!(!e.matches("sky 없는태그"));
        assert!(e.subtitle("aqua").contains("#Aqua"));
        doc["themes"]["sky"]["key"] = json!("../escape");
        assert!(Entry::parse("sky", &doc).is_none())
    }
    #[test]
    fn reject_changed_revision_mismatched_id_or_unsafe_asset() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let p = save(dir, 1, "old");
        let draft = current(dir).unwrap();
        save(dir, 1, "new");
        assert_eq!(package::select(&draft, 0).err(), Some("changed"));
        let mut rev = json(&p).unwrap();
        rev["manifest"]["id"] = json!("another");
        fs::write(&p, rev.to_string()).unwrap();
        assert_eq!(current(dir).err(), Some("revision"));
        rev["manifest"]["id"] = json!("sky");
        rev["assets"]["assets/test.png"] = json!("../escape");
        fs::write(&p, rev.to_string()).unwrap();
        assert_eq!(current(dir).err(), Some("hash"));
    }
    #[test]
    fn limit_theme_separately_from_the_library_envelope() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let p = save(dir, 1, "draft");
        let mut rev = json(&p).unwrap();
        rev["notes"] = json!("x".repeat(2 << 20));
        fs::write(&p, rev.to_string()).unwrap();
        assert!(current(dir).is_ok());
        rev["theme"]["other"] = rev["notes"].take();
        fs::write(&p, rev.to_string()).unwrap();
        assert_eq!(current(dir).err(), Some("size"));
    }
    #[test]
    fn local_rules_cannot_supply_global_colors_or_media() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let p = save(dir, 1, "draft");
        let mut rev = json(&p).unwrap();
        rev["theme"]["profiles"][1]["rules"] = json!([
            {"item":"local","target":"main.surface","states":{"base":{"style":{"background":{"image":"assets/private.png","color":"#542211","opacity":0.13,"videoPlaybackRate":2.75}}},"selected":{"style":{"text":{"color":"#ddff33"}}}}},
            {"item":"local","target":"sidebar.thread-row","states":{"base":{"motion":{"effect":"fade"}}}},
            {"target":"main.surface","states":{"base":{"style":{"background":{"color":"#111111"}}}}}]);
        fs::write(&p, rev.to_string()).unwrap();
        let t = current(dir).unwrap();
        assert_eq!(t.canvas, "#111111");
        assert_ne!(t.accent, "#ddff33");
        assert_eq!(t.layers.speed, 1.);
        assert_eq!(t.layers.opacity[1], Some(1.));
        assert!(matches!(t.layers.effect, crate::edit::Effect::Original));
        assert!(t.photo.is_none());
        assert_eq!(
            package::preserve(
                &t,
                t.source.as_ref().unwrap(),
                tempfile::tempfile().unwrap()
            ),
            Err("private")
        );
        assert!(!String::from_utf8_lossy(&package::save(&t, None).unwrap()).contains("private.png"))
    }
}
