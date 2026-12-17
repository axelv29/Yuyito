"""Genera public/og-image.png: la vista previa 1200x630 que se ve al compartir Yuyito.

La ilustracion del costado no se arma a mano: es la pradera real que dibuja la
app (drawGarden, con sombras proyectadas y luz por profundidad) a escala 2x,
recortada al arte y pegada sobre el fondo del tema dia.

Pasos para regenerarla:

1. `npm run dev`
2. Abrir http://localhost:5173/scripts/og-garden.html?size=5&scale=2 y sacar una
   captura de 960x800 como `scripts/og-render.png` (sirve Edge o Chrome
   headless: `--headless=new --window-size=960,800 --virtual-time-budget=8000
   --screenshot=scripts/og-render.png`).
3. `python scripts/og-image.py` (requiere Pillow, como pixelperfect/).

La pagina de captura dibuja un bosque de ejemplo de 5x5 con las cuatro especies;
si se quiere otro estado, se edita `scripts/og-garden.js`.
"""

import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(ROOT, "public")
FAVICON = os.path.join(PUBLIC, "favicon.png")
RENDER = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "scripts", "og-render.png")
OUT = os.path.join(PUBLIC, "og-image.png")

W, H = 1200, 630
BG = (237, 237, 233)  # --palette-background (dia)
INK = (32, 63, 59)  # --palette-ink
PRIMARY = (58, 104, 79)  # --palette-primary

FONT_BOLD = ["C:\\Windows\\Fonts\\segoeuib.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"]
FONT_REG = ["C:\\Windows\\Fonts\\segoeui.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]

ICON_SCALE = 5  # el favicon mide 13x12: a 5x queda 65x60, pixel perfect
TEXT_X = 76
ART_RIGHT_MARGIN = 24
ART_Y = 62

TITLE = "Yuyito"
SLOGAN = ["Enfocate y hacé", "crecer tu bosque"]


def font(candidates, size):
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size=size)


def art_crop():
    render = Image.open(RENDER).convert("RGB")
    background = Image.new("RGB", render.size, BG)
    from PIL import ImageChops

    bbox = ImageChops.difference(render, background).getbbox()
    return render.crop(bbox) if bbox else render


def main():
    canvas = Image.new("RGBA", (W, H), BG + (255,))

    art = art_crop()
    art_x = W - ART_RIGHT_MARGIN - art.width
    canvas.alpha_composite(art.convert("RGBA"), (art_x, ART_Y))

    draw = ImageDraw.Draw(canvas)

    title_font = font(FONT_BOLD, 104)
    slogan_font = font(FONT_REG, 33)

    title_box = draw.textbbox((0, 0), TITLE, font=title_font)
    title_h = title_box[3] - title_box[1]
    slogan_line_h = 46
    slogan_h = slogan_line_h * len(SLOGAN)
    gap = 38

    block_h = title_h + gap + slogan_h
    title_top = round((H - block_h) / 2) - 8

    icon = Image.open(FAVICON).convert("RGBA")
    icon = icon.resize((icon.width * ICON_SCALE, icon.height * ICON_SCALE), Image.NEAREST)
    icon_x = TEXT_X
    icon_y = title_top + round((title_h - icon.height) / 2) + 6
    canvas.alpha_composite(icon, (icon_x, icon_y))

    text_x = icon_x + icon.width + 14
    draw.text(
        (text_x - title_box[0], title_top - title_box[1]),
        TITLE,
        font=title_font,
        fill=INK,
    )

    slogan_top = title_top + title_h + gap
    for index, line in enumerate(SLOGAN):
        box = draw.textbbox((0, 0), line, font=slogan_font)
        draw.text(
            (TEXT_X - box[0], slogan_top + index * slogan_line_h - box[1]),
            line,
            font=slogan_font,
            fill=PRIMARY,
        )

    canvas.convert("RGB").save(OUT, optimize=True)
    print("ok", OUT, canvas.size, "art", art.size, "en", (art_x, ART_Y))


if __name__ == "__main__":
    main()
