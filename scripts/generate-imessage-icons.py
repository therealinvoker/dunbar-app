#!/usr/bin/env python3
"""Regenerate the iMessage extension app-icon PNGs.

Crops the tight circular bullseye out of the main brand icon and composites it
full-bleed vertically (a true, centered circle) onto each 4:3 icon slot over an
opaque off-white field, so it reads as a clean circular tile in the Messages
app list instead of a small target floating in a pale oval.

Run: python3 scripts/generate-imessage-icons.py
"""

from pathlib import Path

from PIL import Image

REPO = Path(__file__).resolve().parent.parent
SOURCE = REPO / "assets" / "images" / "icon.png"
ICONSET = (
    REPO
    / "targets"
    / "imessage"
    / "Assets.xcassets"
    / "iMessage App Icon.stickersiconset"
)

# Brand off-white background (matches current icon + app chrome). Opaque, no alpha.
BG = (252, 252, 252)

# Diameter of the pasted circle as a fraction of canvas height. A hair under
# full height avoids clipping the anti-aliased outer ring.
HEIGHT_FRACTION = 0.99

# filename -> (width, height) — must match Contents.json exactly.
TARGETS = {
    "icon-1024x768.png": (1024, 768),
    "icon-27x20@2x.png": (54, 40),
    "icon-27x20@3x.png": (81, 60),
    "icon-32x24@2x.png": (64, 48),
    "icon-32x24@3x.png": (96, 72),
    "icon-60x45@2x.png": (120, 90),
    "icon-60x45@3x.png": (180, 135),
    "icon-67x50@2x.png": (134, 100),
    "icon-74x55@2x.png": (148, 110),
}


def tight_circle_crop(img: Image.Image) -> Image.Image:
    """Return a square crop tight to the bullseye's outer colored ring."""
    rgb = img.convert("RGB")
    px = rgb.load()
    w, h = rgb.size

    # Saturated pixels (colored rings) define the artwork; the off-white/white
    # background and inner white rings are near-neutral and ignored.
    min_x, min_y, max_x, max_y = w, h, -1, -1
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            if max(r, g, b) - min(r, g, b) > 40:
                if x < min_x:
                    min_x = x
                if x > max_x:
                    max_x = x
                if y < min_y:
                    min_y = y
                if y > max_y:
                    max_y = y

    if max_x < 0:
        raise RuntimeError("No colored artwork detected in source icon")

    # Expand to a square centered on the detected bounding box.
    cx = (min_x + max_x + 1) / 2
    cy = (min_y + max_y + 1) / 2
    half = max(max_x + 1 - min_x, max_y + 1 - min_y) / 2
    left = int(round(cx - half))
    top = int(round(cy - half))
    right = int(round(cx + half))
    bottom = int(round(cy + half))
    return rgb.crop((left, top, right, bottom))


def main() -> None:
    source = Image.open(SOURCE)
    bullseye = tight_circle_crop(source)

    for filename, (w, h) in TARGETS.items():
        diameter = max(1, int(round(h * HEIGHT_FRACTION)))
        circle = bullseye.resize((diameter, diameter), Image.LANCZOS)

        canvas = Image.new("RGB", (w, h), BG)
        offset = ((w - diameter) // 2, (h - diameter) // 2)
        canvas.paste(circle, offset)

        out = ICONSET / filename
        canvas.save(out, format="PNG")
        print(f"wrote {filename} {w}x{h} circle_d={diameter}")


if __name__ == "__main__":
    main()
