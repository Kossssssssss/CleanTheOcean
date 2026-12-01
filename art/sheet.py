# Аркуш іконок для апруву: python art/sheet.py вихід.png суфікс id1 id2 ...
import sys, subprocess
from PIL import Image, ImageDraw
out_path, suffix, ids = sys.argv[1], sys.argv[2], sys.argv[3:]
c = 150; cols = 7; rows = (len(ids) + cols - 1) // cols
out = Image.new('RGBA', (c * cols, c * rows), (18, 52, 66, 255)); d = ImageDraw.Draw(out)
for i, k in enumerate(ids):
    x, y = (i % cols) * c, (i // cols) * c
    src = f'art/raw/sp_{k}_{suffix}.png'
    subprocess.run([sys.executable, 'scripts/line_icon.py', src, 'art/raw/_tmp.png', '--size', '128'], check=True)
    d.rounded_rectangle((x + 15, y + 8, x + c - 15, y + c - 32), 18, fill=(24, 96, 112, 255))
    im = Image.open('art/raw/_tmp.png').resize((84, 84), Image.LANCZOS); out.alpha_composite(im, (x + 33, y + 17))
    d.text((x + 15, y + c - 26), f'{i + 1}. {k}', fill=(220, 235, 240, 255))
out.convert('RGB').save(out_path)
