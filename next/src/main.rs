#![cfg_attr(not(test), windows_subsystem = "windows")]
mod backdrop;
mod canvas;
mod edit;
mod export;
mod layout;
mod library;
mod live;
mod motion;
mod package;
mod register;
mod search;
mod studio;
mod target;
mod theme;
use std::path::PathBuf;
use theme::{Result, Theme};

fn run() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let command = args.next().unwrap_or_default();
    if command.is_empty() {
        return studio::open();
    }
    unsafe {
        use windows_sys::Win32::System::Console::*;
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
    if command == "--scan" {
        for t in target::scan() {
            println!(
                "{} pid={} visible={} active={}",
                target::APPS[t.app],
                t.pid,
                t.geometry().is_some(),
                Some(t) == target::foreground()
            );
        }
        return Ok(());
    }
    if command == "--themes" {
        if args.next().is_some() {
            return Err("arguments");
        }
        for e in library::list(&theme::home()?)? {
            println!("id={:?} name={:?} revision={}", e.id, e.name, e.revision);
        }
        return Ok(());
    }
    let keep = command == "--preserve";
    if !keep && command != "--export" && command != "--inspect" {
        return Err(
            "use --scan, --themes, --inspect, --preserve NEW_FOLDER INPUT or --export NEW_FOLDER [INPUT]. INPUT is a file or --theme ID",
        );
    }
    let dest = if keep || command == "--export" {
        Some(PathBuf::from(args.next().ok_or("folder")?))
    } else {
        None
    };
    let mut t = if let Some(p) = args.next() {
        if p == "--theme" {
            let key = args
                .next()
                .and_then(|s| s.into_string().ok())
                .ok_or("theme")?;
            library::open(&key)?
        } else {
            Theme::from_file(&PathBuf::from(p))?
        }
    } else if keep {
        return Err("choose a .coskin, .mp4 or .webm file or --theme ID");
    } else {
        Theme::load(&theme::home()?)?
    };
    if let Some(flag) = args.next() {
        if flag != "--profile" {
            return Err("arguments");
        }
        let id = args
            .next()
            .and_then(|s| s.into_string().ok())
            .ok_or("profile")?;
        let index = t
            .profiles
            .iter()
            .position(|p| p.id == id)
            .ok_or("profile")?;
        if index != t.selected {
            t = package::select(&t, index)?;
            t.preferred = index
        }
    }
    if command == "--inspect" && !t.profiles.is_empty() {
        for (index, p) in t.profiles.iter().enumerate() {
            println!(
                "profile={:?} name={:?} selected={}",
                p.id,
                p.name,
                index == t.selected
            );
        }
    }
    if args.next().is_some() {
        return Err("arguments");
    }
    if keep {
        t.source
            .as_mut()
            .ok_or("choose a .coskin, .mp4 or .webm file or --theme ID")?
            .keep = true;
    }
    println!(
        "theme={} {} {} {} {} {:?}",
        t.origin,
        t.mode(),
        t.canvas,
        t.ink,
        t.accent,
        t.photo.as_ref().map(|p| (p.width(), p.height()))
    );
    if let Some(dir) = dest {
        export::bundle(&t, &dir, 63)?;
        println!("exported={}", target::IDS.join(","))
    }
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        eprintln!("CoSkin: {e}");
        if std::env::args_os().len() == 1 {
            rfd::MessageDialog::new()
                .set_title("CoSkin")
                .set_description(format!(
                    "화면을 열 수 없습니다. Windows에서 다시 실행해 주세요. ({e})"
                ))
                .show();
        }
        std::process::exit(1)
    }
}
