# Готує звук для гри: моно, без тиші на початку, пік 0.9, MP3.
# python scripts/prep_sfx.py <вхід> <вихід.mp3> [--max 0.9] [--fade 0.25] [--kbps 96]
#   --max   обрізати до N секунд (для довгих петель, як-от бульбашки)
#   --fade  затухання наприкінці, с (лише разом з --max)
import argparse
import sys
import numpy as np
import soundfile as sf

ap = argparse.ArgumentParser()
ap.add_argument('src')
ap.add_argument('dst')
ap.add_argument('--max', type=float, default=0)
ap.add_argument('--fade', type=float, default=0.25)
ap.add_argument('--kbps', type=int, default=96)
a = ap.parse_args()

d, sr = sf.read(a.src, always_2d=True)
m = d.mean(1)
nz = np.where(np.abs(m) > 0.01)[0]
start = max(0, nz[0] - int(sr * 0.002))
# Кінець за нижчим порогом, щоб не зрізати хвіст відлуння
end = np.where(np.abs(m) > 0.001)[0][-1] + int(sr * 0.01)
m = m[start:end]
if a.max and len(m) > a.max * sr:
    m = m[: int(a.max * sr)].copy()
    f = int(a.fade * sr)
    m[-f:] *= np.linspace(1, 0, f) ** 2
    m[: int(sr * 0.02)] *= np.linspace(0, 1, int(sr * 0.02))
m *= 0.9 / np.abs(m).max()
sf.write(a.dst, m, sr, format='MP3', bitrate_mode='CONSTANT', compression_level=(320 - a.kbps) / (320 - 32))
sys.stdout.reconfigure(encoding='utf-8')
print(f'{a.dst}: {len(m) / sr:.2f} с')
