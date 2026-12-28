#![cfg_attr(not(test), windows_subsystem = "windows")]
mod backdrop;
mod canvas;
mod export;
mod layout;
mod motion;
mod package;
mod register;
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
    let keep = command == "--preserve";
    if !keep && command != "--export" && command != "--inspect" {
        return Err(
            "use --scan, --inspect, --preserve NEW_FOLDER FILE or --export NEW_FOLDER [FILE]",
        );
    }
    let dest = if keep || command == "--export" {
        Some(PathBuf::from(args.next().ok_or("folder")?))
    } else {
        None
    };
    let mut t = if let Some(p) = args.next() {
        Theme::from_file(&PathBuf::from(p))?
    } else if keep {
        return Err("choose a .coskin, .mp4 or .webm file");
    } else {
        Theme::load(&theme::home()?)?
    };
    if args.next().is_some() {
        return Err("arguments");
    }
    if keep {
        t.source
            .as_mut()
            .ok_or("choose a .coskin, .mp4 or .webm file")?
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
