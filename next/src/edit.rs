//! Editable settings for a single profile. Switching profiles never clones a
//! decoded image, retains archive handles or copies an entire theme document.
use crate::theme::{Result, Theme};
use serde_json::{Value, json};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Slider {
    Opacity(usize),
    Position(usize),
    Speed,
}
impl Slider {
    pub fn end(self) -> i32 {
        if self == Self::Speed { 39 } else { 100 }
    }
    pub fn inherited(self, t: &Theme) -> bool {
        matches!(self,Self::Opacity(i) if t.layers.opacity[i].is_none())
    }
    pub fn step(self, t: &Theme) -> i32 {
        match self {
            Self::Opacity(i) => (t.layers.alpha(i) * 100.).round() as i32,
            Self::Position(i) => (t.anchor[i] * 100.).round() as i32,
            Self::Speed => (t.layers.speed * 10.).round() as i32 - 1,
        }
    }
    pub fn set(self, t: &mut Theme, n: i32) {
        let n = n.clamp(0, self.end());
        match self {
            Self::Opacity(i) => t.layers.opacity[i] = Some(n as f64 / 100.),
            Self::Position(i) => t.anchor[i] = n as f32 / 100.,
            Self::Speed => t.layers.speed = (n + 1) as f64 / 10.,
        }
    }
}

pub const TARGETS: [&str; 4] = [
    "app.background",
    "main.surface",
    "sidebar.surface",
    "composer.surface",
];
const ROW: &str = "sidebar.thread-row";

#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub enum Effect {
    #[default]
    Original,
    None,
    Fade,
    Slide,
}

impl Effect {
    pub const CHOICES: [Self; 4] = [Self::Original, Self::None, Self::Fade, Self::Slide];
    pub fn capability(self) -> Option<&'static str> {
        match self {
            Self::Slide => Some("effect:move.slide@1"),
            Self::Fade => Some("effect:fade@1"),
            _ => None,
        }
    }
    pub fn motion(self) -> Option<Value> {
        let (effect, params) = match self {
            Self::Original => return None,
            Self::None => return Some(json!({"mode":"none"})),
            Self::Fade => ("fade", json!({"from":0.45})),
            Self::Slide => ("move.slide", json!({"x":-5,"y":0})),
        };
        Some(
            json!({"mode":"effects","trigger":"hover","events":{"enter":[{
                "id":"coskin-hover","layer":"text","effect":effect,"effectVersion":1,
                "durationMs":180,"delayMs":0,"easing":"ease-out","iterations":1,
                "reverse":false,"parameters":params
            }]}}),
        )
    }
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Layers {
    pub opacity: [Option<f64>; 4],
    pub speed: f64,
    pub effect: Effect,
    pub media: usize,
}
impl Layers {
    const BASE: [f64; 4] = [0.32, 0.21, 0.72, 0.87];
    pub fn alpha(self, i: usize) -> f64 {
        self.opacity[i].unwrap_or(Self::BASE[i])
    }
}
impl Default for Layers {
    fn default() -> Self {
        Self {
            opacity: Self::BASE.map(Some),
            speed: 1.,
            effect: Effect::Original,
            media: 0,
        }
    }
}

#[derive(Clone)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub draft: Option<Edit>,
    pub incompatible: bool,
}
#[derive(Clone)]
pub struct Edit {
    colors: [String; 3],
    pub layers: Layers,
    anchor: [f32; 2],
}
impl Edit {
    pub fn capture(t: &Theme) -> Self {
        Self {
            colors: [t.canvas.clone(), t.ink.clone(), t.accent.clone()],
            layers: t.layers,
            anchor: t.anchor,
        }
    }
    pub fn restore(&self, t: &mut Theme) {
        [t.canvas, t.ink, t.accent] = self.colors.clone();
        t.layers = self.layers;
        t.anchor = self.anchor;
    }
}
pub fn profiles(doc: &Value) -> Result<Vec<Profile>> {
    let list = doc["profiles"]
        .as_array()
        .filter(|a| (1..=32).contains(&a.len()))
        .ok_or("profile")?;
    let mut entries = Vec::with_capacity(list.len());
    for p in list {
        let id = p["id"]
            .as_str()
            .filter(|id| {
                !id.is_empty()
                    && id.len() <= 128
                    && id.bytes().all(|b| {
                        b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b)
                    })
            })
            .ok_or("profile")?;
        if entries.iter().any(|other: &Profile| other.id == id) {
            return Err("profile");
        }
        let name = p["name"]
            .as_str()
            .filter(|n| !n.trim().is_empty())
            .unwrap_or(id);
        entries.push(Profile {
            id: id.into(),
            name: name.chars().take(256).filter(|c| !c.is_control()).collect(),
            draft: None,
            incompatible: false,
        })
    }
    Ok(entries)
}

fn base<'a>(rules: &'a mut Vec<Value>, target: &str) -> Result<&'a mut Value> {
    let index = match rules
        .iter()
        .position(|rule| rule.get("item").is_none() && rule["target"] == target)
    {
        Some(i) => i,
        None => {
            if rules.len() >= 256 {
                return Err("rules");
            }
            let id = (0..=rules.len())
                .map(|n| format!("coskin-{n}"))
                .find(|id| rules.iter().all(|r| r["id"] != *id))
                .ok_or("rules")?;
            rules.push(json!({"id":id,"target":target,"states":{"base":{}}}));
            rules.len() - 1
        }
    };
    let states = rules[index]["states"].as_object_mut().ok_or("rules")?;
    let entry = states.entry("base").or_insert_with(|| json!({}));
    if !entry.is_object() {
        return Err("rules");
    }
    Ok(entry)
}

pub fn apply(t: &Theme, old: &Theme, rules: &mut Vec<Value>) -> Result<bool> {
    let mut changed = false;
    for (i, target) in TARGETS.into_iter().enumerate() {
        let opacity = t.layers.opacity[i] != old.layers.opacity[i];
        let media = i == old.layers.media;
        let position = media && t.anchor != old.anchor;
        let speed = media && t.layers.speed != old.layers.speed;
        if !opacity && !position && !speed {
            continue;
        }
        let entry = base(rules, target)?;
        if !entry["style"].is_null() && !entry["style"].is_object() {
            return Err("rules");
        }
        let bg = &mut entry["style"]["background"];
        if bg.is_null() {
            *bg = json!({"color":t.canvas})
        }
        if !bg.is_object() {
            return Err("rules");
        }
        if opacity {
            bg["opacity"] = json!(t.layers.opacity[i])
        }
        if position {
            bg["position"] = json!({"x":t.anchor[0],"y":t.anchor[1]})
        }
        if speed {
            bg["videoPlaybackRate"] = json!(t.layers.speed)
        }
        changed = true;
    }
    if let Some(motion) = t.layers.effect.motion() {
        let state = base(rules, ROW)?;
        if state["motion"] != motion {
            state["motion"] = motion;
            changed = true
        }
    }
    Ok(changed)
}
