#!/usr/bin/env python3
# رسم أيقونة التطبيق لكل الكثافات
from PIL import Image, ImageDraw
import os
RES = 'android/app/src/main/res'
SIZES = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}
FG = {'mdpi': 108, 'hdpi': 162, 'xhdpi': 216, 'xxhdpi': 324, 'xxxhdpi': 432}

def glyph(d, S, ox=0, oy=0, k=1.0):
    c = S / 2; L = S * 0.31 * k; w = max(2, int(S * 0.045 * k))
    d.line([(c, c - L), (c, c + L)], fill='white', width=w)
    d.line([(c - L, c), (c + L, c)], fill='white', width=w)
    t = S * 0.28 * k
    d.polygon([(c - t, c + t * 0.75), (c, c - t * 1.05), (c + t, c + t * 0.75)], outline='#9fe7d9', width=max(2, int(w * 0.8)))
    r = S * 0.13 * k
    d.ellipse([c - r, c - r, c + r, c + r], outline='#ffd166', width=w)

def full(S, round_=False):
    im = Image.new('RGBA', (S * 4, S * 4), (0, 0, 0, 0)); d = ImageDraw.Draw(im); B = S * 4
    if round_: d.ellipse([0, 0, B - 1, B - 1], fill='#1d6f63')
    else: d.rounded_rectangle([B * 0.04, B * 0.04, B * 0.96, B * 0.96], radius=B * 0.22, fill='#1d6f63')
    glyph(d, B)
    return im.resize((S, S), Image.LANCZOS)

for dn, S in SIZES.items():
    p = f'{RES}/mipmap-{dn}'; os.makedirs(p, exist_ok=True)
    full(S).save(f'{p}/ic_launcher.png'); full(S, True).save(f'{p}/ic_launcher_round.png')
    F = FG[dn]; im = Image.new('RGBA', (F * 4, F * 4), (0, 0, 0, 0)); glyph(ImageDraw.Draw(im), F * 4, k=0.62)
    im.resize((F, F), Image.LANCZOS).save(f'{p}/ic_launcher_foreground.png')
bg = f'{RES}/values/ic_launcher_background.xml'
open(bg, 'w').write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#1D6F63</color>\n</resources>\n')
print('icons OK')
