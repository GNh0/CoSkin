"""Compile the native and web artwork from the same SVGs (Pillow, resvg-py)."""
from io import BytesIO
from pathlib import Path

from PIL import Image
from resvg_py import svg_to_bytes

assets = Path(__file__).resolve().parents[1] / "assets"


def render(name, width, compact=False):
    source = (assets / f"{name}.svg").read_text(encoding="utf-8")
    if compact:  # At tray size each window control would occupy less than one pixel.
        source = source.replace('id="controls"', 'id="controls" display="none"')
        source = source.replace('stroke-opacity=".58" stroke-width="2"', 'stroke-opacity=".82" stroke-width="8"')
    return Image.open(BytesIO(svg_to_bytes(source, width=width, skip_system_fonts=True)))


icon = render("coskin", 256)
icon.save(assets / "coskin-preview.png", optimize=True)
sizes = [(n, n) for n in (16, 20, 24, 32, 40, 48, 64, 128, 256)]
# Rasterize the vector at each exact size. Downsampling the translucent edge
# introduces a second fringe on Windows surfaces that use an icon mask.
frames = [render("coskin", w, compact=w <= 24) for w, _ in sizes[:-1]]
icon.save(assets / "coskin.ico", append_images=frames, sizes=sizes)
with Image.open(assets / "coskin.ico") as built:
    if built.ico.sizes() != set(sizes):
        raise ValueError("Missing Windows icon sizes")
render("coskin", 72).save(assets / "mark.webp", lossless=True)
render("theme-preview", 630).save(assets / "theme-preview.png", optimize=True)
