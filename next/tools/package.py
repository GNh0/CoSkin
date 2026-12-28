"""Build the independent preview archive from a locked Windows release build."""

import hashlib
import json
import subprocess
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
TARGET = "x86_64-pc-windows-msvc"


def notices(packages):
    lines = ["CoSkin • Windows preview", "Third-party notices", ""]
    for package in sorted(packages, key=lambda p: p["name"]):
        name = package["name"]
        if name == "coskin":
            continue
        folder = Path(package["manifest_path"]).parent
        lines.extend([f'{name} {package["version"]}', package["license"] or ""])
        paths = [
            p for p in sorted(folder.iterdir()) if p.is_file()
            and p.name.lower().startswith(("license", "licence", "notice", "copying"))
        ]
        if not paths:
            raise RuntimeError(f"Missing notices for {name}")
        lines.extend(path.read_text(encoding="utf-8-sig") for path in paths)
    return "\n\n".join(lines).encode()


def package(dest):
    meta = json.loads(subprocess.check_output([
        "cargo", "metadata", "--locked", "--offline", "--format-version", "1",
        "--filter-platform", TARGET,
    ], cwd=ROOT))
    exe = Path(meta["target_directory"]) / "release/coskin.exe"
    license_text = notices(meta["packages"])
    dest.mkdir(exist_ok=True, parents=True)
    target = dest / "CoSkin-Next-win-x64.zip"
    with ZipFile(target, "x", ZIP_DEFLATED, compresslevel=9) as archive:
        archive.write(exe, "CoSkin.exe")
        archive.write(ROOT / "IMPORT.txt", "README.txt")
        archive.writestr("THIRD-PARTY-NOTICES.txt", license_text)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    target.with_suffix(".zip.sha256").write_bytes(f"{digest}  {target.name}\n".encode())
    print(target.name, target.stat().st_size, digest)


if __name__ == "__main__":
    package(Path(sys.argv[1]))
