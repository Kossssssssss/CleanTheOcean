# Робить із сирого треку Runware безшовну петлю для гри.
# python scripts/loop_music.py <вхід.mp3> <вихід.mp3> [--kbps 128] [--rms -20]
#  1. Відрізає тишу на початку й затухання в кінці (вікна 0.25 с, тихіші за середнє на 9 дБ).
#  2. Шукає точку стику, де огинаюча найкраще збігається з початком, щоб ритм не «спотикався».
#  3. Запікає кросфейд 3 с: хвіст плавно переходить у початок, тож плеєру досить loop = true.
#  4. Вирівнює гучність до --rms dBFS і кодує в MP3 CBR.
import argparse
import sys
import numpy as np
import soundfile as sf

ap = argparse.ArgumentParser()
ap.add_argument('src')
ap.add_argument('dst')
ap.add_argument('--kbps', type=int, default=128)
ap.add_argument('--rms', type=float, default=-20)
ap.add_argument('--xf', type=float, default=3)
ap.add_argument('--search', type=float, default=4, help='у скількох останніх секундах шукати стик')
a = ap.parse_args()

d, sr = sf.read(a.src, always_2d=True)
m = d.mean(1)
db = lambda x: 20 * np.log10(np.sqrt((x ** 2).mean()) + 1e-9)
avg = db(m)

# 1. Межі «повного» звучання
W = int(sr * 0.25)
lv = np.array([db(m[i:i + W]) for i in range(0, len(m) - W, W)])
full = np.where(lv > avg - 9)[0]
s0 = full[0] * W
e_max = (full[-1] + 1) * W
# Кінець допускаємо лише там, де після нього ще ≥ xf с повного звучання
xf = int(sr * a.xf)

# 2. Огинаюча 200 Гц і пошук стику в останніх --search с
H = sr // 200
env = np.abs(m[: len(m) // H * H]).reshape(-1, H).mean(1)
env = env - np.convolve(env, np.ones(40) / 40, 'same')
w = int(min(2, a.xf) * 200)
ref = env[s0 // H: s0 // H + w]
best, e_best = -2, e_max - xf
for e in range((e_max - xf - int(a.search * sr)) // H, (e_max - xf) // H):
    seg = env[e: e + w]
    c = np.dot(seg, ref) / (np.linalg.norm(seg) * np.linalg.norm(ref) + 1e-9)
    if c > best:
        best, e_best = c, e * H
e = e_best

# 3. Кросфейд рівної потужності
t = np.linspace(0, np.pi / 2, xf)[:, None]
head = d[s0: s0 + xf] * np.sin(t) + d[e: e + xf] * np.cos(t)
out = np.concatenate([head, d[s0 + xf: e]])

# 4. Гучність і запобіжник піків
g = 10 ** ((a.rms - db(out.mean(1))) / 20)
out *= g
pk = np.abs(out).max()
if pk > 0.95:
    out *= 0.95 / pk
lvl = (320 - a.kbps) / (320 - 32)
sf.write(a.dst, out, sr, format='MP3', bitrate_mode='CONSTANT', compression_level=lvl)
sys.stdout.reconfigure(encoding='utf-8')
print(f'{a.dst}: {s0 / sr:.2f}–{e / sr:.2f} с → {len(out) / sr:.1f} с, стик {best:.2f}, підсилення {20 * np.log10(g):+.1f} дБ, пік {np.abs(out).max():.2f}')
