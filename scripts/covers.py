"""Обкладинки для CrazyGames: AI-картинка без тексту + логотип з назвою (art/raw/title_11_key.png).

python scripts/covers.py → art/crazygames/cover-1920x1080.jpg, cover-800x1200.jpg, cover-800x800.jpg
                           і cover-1080x1620.jpg (перший кадр вертикального відео, src/trailer.ts)
Картинки й промпти — art/prompts.md (cover_plate_33, port_ext_6, title_11).
"""
from PIL import Image, ImageDraw, ImageFilter

LOGO = Image.open('art/raw/title_11_key.png').convert('RGBA')


def logo(width: int) -> Image.Image:
    """Логотип заданої ширини з м'якою темною тінню під ним (читається на будь-якому тлі)."""
    lg = LOGO.resize((width, round(LOGO.height * width / LOGO.width)), Image.LANCZOS)
    pad = width // 10
    out = Image.new('RGBA', (lg.width + pad * 2, lg.height + pad * 2), (0, 0, 0, 0))
    shadow = Image.new('RGBA', out.size, (0, 0, 0, 0))
    a = lg.getchannel('A').point(lambda v: v * 0.55)
    shadow.paste((10, 30, 60, 255), (pad, pad + width // 60), a)
    out.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(width / 45)))
    out.alpha_composite(lg, (pad, pad))
    return out


def cover(plate: str, w: int, h: int, logo_w: float, at: tuple[float, float], name: str,
          zoom: float = 1, focus: tuple[float, float] = (0.5, 0.5)) -> None:
    """at — центр логотипа в частках ширини/висоти; zoom > 1 наближає картинку до точки focus."""
    im = Image.open(plate).convert('RGB')
    k = max(w / im.width, h / im.height) * zoom
    im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    x = min(max(round(focus[0] * im.width - w / 2), 0), im.width - w)
    y = min(max(round(focus[1] * im.height - h / 2), 0), im.height - h)
    im = im.crop((x, y, x + w, y + h)).convert('RGBA')
    lg = logo(round(w * logo_w))
    im.alpha_composite(lg, (round(at[0] * w - lg.width / 2), round(at[1] * h - lg.height / 2)))
    im.convert('RGB').save(f'art/crazygames/{name}.jpg', quality=92)


def portrait_plate() -> str:
    """Вертикальна картинка: AI добудував cover_plate_33 угору й униз (port_ext_6, референс art/ref/port_canvas_512.png),
    а водолаз, черепаха й сітка вклеєні з оригіналу — AI кривить обличчя. Масштаб і зсув знайдені підбором."""
    plate = Image.open('art/raw/cover_plate_33.png').convert('RGB').crop((440, 0, 1880, 1152))
    out = Image.open('art/raw/port_ext_6.png').convert('RGB').resize((1440, 2160), Image.LANCZOS)
    sc, x, y = 1.02, 375 - 380 * 1.02, 832 - 180 * 1.02
    band = plate.resize((round(plate.width * sc), round(plate.height * sc)), Image.LANCZOS)
    m = Image.new('L', plate.size, 0)
    ImageDraw.Draw(m).rounded_rectangle((350, 150, 1230, 1000), radius=220, fill=255)
    out.paste(band, (round(x), round(y)), m.filter(ImageFilter.GaussianBlur(45)).resize(band.size))
    out.save('art/raw/port_full_6.png')
    return 'art/raw/port_full_6.png'


# Обличчя всюди з cover_plate_33 (інші генерації кривили обличчя й очі); квадрат — кадрування з неї
cover('art/raw/cover_plate_33.png', 1920, 1080, 0.38, (0.205, 0.765), 'cover-1920x1080')
port = portrait_plate()
# Логотип унизу: лівий верхній кут — зона значків CrazyGames (NEW, HOT…), там нічого важливого
cover(port, 800, 1200, 0.82, (0.5, 0.85), 'cover-800x1200', 1.2, (0.5, 0.63))
cover(port, 1080, 1620, 0.82, (0.5, 0.85), 'cover-1080x1620', 1.2, (0.5, 0.63))
cover('art/raw/cover_plate_33.png', 800, 800, 0.52, (0.29, 0.84), 'cover-800x800', 1, (0.52, 0.5))
