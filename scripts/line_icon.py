# Біла лінійна іконка на чорному тлі -> PNG з прозорістю потрібного кольору.
# python scripts/line_icon.py вхід.png вихід.png [--size 128] [--color 5fe3ea] [--preview прев'ю.png]
import argparse
from PIL import Image, ImageDraw, ImageFilter

p = argparse.ArgumentParser()
p.add_argument( 'src' )
p.add_argument( 'out' )
p.add_argument( '--size', type=int, default=128 )
p.add_argument( '--color', default='5fe3ea' )
p.add_argument( '--pad', type=float, default=0.08 )
p.add_argument( '--preview' )
# Потовщення лінії в пікселях вихідної картинки, щоб вирівняти товщину між іконками
p.add_argument( '--bold', type=int, default=0 )
# Обрізати по рамці іншої картинки: пара іконок (звук увімк./вимк.) лишається одного масштабу
p.add_argument( '--bbox-from' )
a = p.parse_args()

def to_mask( path ):
    m = Image.open( path ).convert( 'L' )
    return m.point( lambda v: 0 if v < 40 else min( 255, ( v - 40 ) * 255 // 175 ) )

# Яскравість стає прозорістю: чорне тло зникає, біла лінія лишається, краї згладжені
mask = to_mask( a.src )
if a.bold:
    mask = mask.filter( ImageFilter.MaxFilter( a.bold * 2 + 1 ) ).filter( ImageFilter.GaussianBlur( 1.2 ) )
box = to_mask( a.bbox_from ).getbbox() if a.bbox_from else mask.getbbox()
mask = mask.crop( box )

# Квадратне полотно з відступом, іконка по центру
side = max( mask.size )
canvas = Image.new( 'L', ( int( side * ( 1 + 2 * a.pad ) ), ) * 2, 0 )
canvas.paste( mask, ( ( canvas.width - mask.width ) // 2, ( canvas.height - mask.height ) // 2 ) )
mask = canvas.resize( ( a.size, a.size ), Image.LANCZOS )

rgb = tuple( int( a.color[ i:i + 2 ], 16 ) for i in ( 0, 2, 4 ) )
icon = Image.new( 'RGBA', mask.size, rgb + ( 0, ) )
icon.putalpha( mask )
icon.save( a.out )

if a.preview:
    # Прев'ю як у тості: темна скляна плашка, бірюзова плитка з іконкою, і великий варіант
    W, H = 520, 200
    pv = Image.new( 'RGBA', ( W, H ), ( 0, 0, 0, 0 ) )
    d = ImageDraw.Draw( pv )
    d.rounded_rectangle( ( 0, 0, W - 1, H - 1 ), 28, fill=( 18, 52, 66, 255 ), outline=( 60, 120, 135, 255 ), width=2 )
    tile = 96
    d.rounded_rectangle( ( 28, ( H - tile ) // 2, 28 + tile, ( H + tile ) // 2 ), 22, fill=( 24, 96, 112, 255 ) )
    small = icon.resize( ( 64, 64 ), Image.LANCZOS )
    pv.alpha_composite( small, ( 28 + ( tile - 64 ) // 2, ( H - 64 ) // 2 ) )
    big = icon.resize( ( 160, 160 ), Image.LANCZOS )
    pv.alpha_composite( big, ( 180, 20 ) )
    tiny = icon.resize( ( 40, 40 ), Image.LANCZOS )
    pv.alpha_composite( tiny, ( 380, 80 ) )
    bg = Image.new( 'RGBA', ( W + 40, H + 40 ), ( 74, 140, 150, 255 ) )
    bg.alpha_composite( pv, ( 20, 20 ) )
    bg.convert( 'RGB' ).save( a.preview )
