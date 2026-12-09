"""パーツ画像を一枚絵（all.png）に重ね合わせ、各パーツの倍率・回転・位置を推定する。

使い方（リポジトリのルートで実行）:
    python3 tools/fit_parts.py            # 全パーツ
    python3 tools/fit_parts.py tail head  # 指定パーツのみ

必要なもの: Python 3, numpy, Pillow

手順:
  1. 粗い探索: 縮小した all.png に対し、倍率と回転の組み合わせごとにパーツを変形し、
     マスク付き二乗誤差（SSD）を全平行移動について FFT で一度に計算して最小の位置を探す。
  2. 細かい調整: 不透明画素から点をサンプリングし、色差（外れ値は打ち切り）が小さくなるよう
     倍率・回転・位置を座標降下法で調整する。
  3. 顔は髪に大きく隠れていて色合わせが効かないため、目・口の対応点から
     相似変換を最小二乗で求める（LANDMARKS）。

出力は js/model.js の layers に入れる s / r / a / p（a = パーツ画像の不透明部分の中心）。
"""
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
REF = ROOT / 'all.png'
DOWN = 4  # 粗い探索の縮小率

# id: (画像, 切り出し範囲 [x0,y0,x1,y1] or None)
PARTS = {
    'tail':  ('img/01.png', [0, 690, 756, 1040]),
    'wingL': ('img/01.png', [0, 440, 380, 690]),
    'wingR': ('img/01.png', [380, 440, 756, 690]),
    'body':  ('img/03.png', None),
    'legs':  ('img/02.png', None),
    'hair':  ('img/05.png', None),
}
# 探索範囲を絞るパーツ: (中心xの範囲, 中心yの範囲, 倍率の候補, 回転の候補)
REGIONS = {
    'tail': ((420, 700), (850, 1050), np.arange(0.8, 1.5, 0.04), range(-30, 31, 3)),
}
# 対応点で合わせるパーツ: パーツ画像上の点 → all.png 上の点（左目・右目・口の中心）
LANDMARKS = {
    'head': ('img/04.png',
             [[265, 617], [512, 527], [417, 668]],
             [[495, 378], [622, 333], [580, 411]]),
}

ref_full = np.asarray(Image.open(REF).convert('RGB')).astype(np.float32) / 255
_ref_img = Image.open(REF).convert('RGB')
ref_small = np.asarray(_ref_img.resize((_ref_img.width // DOWN, _ref_img.height // DOWN), Image.BILINEAR)).astype(np.float32) / 255


def load_part(path, crop):
    a = np.asarray(Image.open(ROOT / path).convert('RGBA')).astype(np.float32) / 255
    if crop:
        m = np.zeros(a.shape[:2], bool)
        m[crop[1]:crop[3], crop[0]:crop[2]] = True
        a = a.copy()
        a[~m, 3] = 0
    return a


def fft_corr(A, B, shape):
    return np.fft.irfft2(np.fft.rfft2(A, shape) * np.fft.rfft2(B, shape), shape)


def ssd_map(T, M):
    """全平行移動についての Σ M (R - T)^2 のうち T に依存しない項以外を FFT で計算する。"""
    H, W = ref_small.shape[:2]
    h, w = M.shape
    shape = (H + h, W + w)
    Mf = M[::-1, ::-1]
    out = np.zeros(shape)
    for ch in range(3):
        R = ref_small[:, :, ch]
        t = (T[:, :, ch] * M)[::-1, ::-1]
        out += fft_corr(R * R, Mf, shape) - 2 * fft_corr(R, t, shape)
    return out[h - 1:H, w - 1:W]


def make_template(a, bbox, k, rdeg):
    """パーツを倍率 k・回転 rdeg で描いたテンプレートと、その中心 o を返す。"""
    x0, y0, x1, y1 = bbox
    c = ((x0 + x1) / 2, (y0 + y1) / 2)
    hw, hh = (x1 - x0) / 2 * k, (y1 - y0) / 2 * k
    r = math.radians(rdeg)
    cs, sn = math.cos(r), math.sin(r)
    W = int(math.ceil(2 * (abs(hw * cs) + abs(hh * sn)))) + 2
    H = int(math.ceil(2 * (abs(hw * sn) + abs(hh * cs)))) + 2
    o = (W / 2, H / 2)
    A, B, C, D = cs / k, sn / k, -sn / k, cs / k  # 逆写像 q = R^-1 (t - o) / k + c
    coef = (A, B, c[0] - (A * o[0] + B * o[1]), C, D, c[1] - (C * o[0] + D * o[1]))
    im = Image.fromarray((a * 255).astype(np.uint8)).transform((W, H), Image.AFFINE, coef, Image.BILINEAR)
    t = np.asarray(im).astype(np.float32) / 255
    return t[:, :, :3], (t[:, :, 3] > 0.8).astype(np.float32), c, o


def fine_loss(pts, cols, s, rdeg, px, py, c):
    r = math.radians(rdeg)
    cs, sn = math.cos(r), math.sin(r)
    dx, dy = pts[:, 0] - c[0], pts[:, 1] - c[1]
    X = px + s * (cs * dx - sn * dy)
    Y = py + s * (sn * dx + cs * dy)
    H, W = ref_full.shape[:2]
    ok = (X >= 0) & (Y >= 0) & (X < W - 1) & (Y < H - 1)
    Xi, Yi = np.clip(X, 0, W - 2), np.clip(Y, 0, H - 2)
    x0, y0 = Xi.astype(int), Yi.astype(int)
    fx, fy = (Xi - x0)[:, None], (Yi - y0)[:, None]
    v = (ref_full[y0, x0] * (1 - fx) * (1 - fy) + ref_full[y0, x0 + 1] * fx * (1 - fy)
         + ref_full[y0 + 1, x0] * (1 - fx) * fy + ref_full[y0 + 1, x0 + 1] * fx * fy)
    d = np.minimum(np.abs(v - cols).sum(1), 0.6)  # 他パーツに隠れた画素の影響を抑える
    d[~ok] = 0.6
    return float(d.mean())


def fit_by_color(pid):
    path, crop = PARTS[pid]
    a = load_part(path, crop)
    ys, xs = np.where(a[:, :, 3] > 0.5)
    bbox = (xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)
    reg = REGIONS.get(pid)
    scales = reg[2] if reg else np.arange(0.5, 1.75, 0.05)
    rots = reg[3] if reg else range(-24, 25, 4)

    best = None
    for s in scales:
        for rdeg in rots:
            T, M, c, o = make_template(a, bbox, s / DOWN, rdeg)
            if M.shape[0] >= ref_small.shape[0] or M.shape[1] >= ref_small.shape[1]:
                continue
            n = M.sum()
            if n < 50:
                continue
            ssd = (ssd_map(T, M) + (T * T * M[:, :, None]).sum()) / n
            if reg:
                Y, X = np.mgrid[0:ssd.shape[0], 0:ssd.shape[1]]
                cx, cy = DOWN * (X + o[0]), DOWN * (Y + o[1])
                outside = (cx < reg[0][0]) | (cx > reg[0][1]) | (cy < reg[1][0]) | (cy > reg[1][1])
                ssd = np.where(outside, 1e9, ssd)
            i = np.unravel_index(np.argmin(ssd), ssd.shape)
            if best is None or ssd[i] < best[0]:
                best = (ssd[i], s, rdeg, c, (DOWN * (o[0] + i[1]), DOWN * (o[1] + i[0])))

    _, s, rdeg, c, p = best
    yy, xx = np.where(a[:, :, 3] > 0.9)
    idx = np.random.default_rng(0).choice(len(xx), min(6000, len(xx)), replace=False)
    pts = np.stack([xx[idx], yy[idx]], 1).astype(np.float32)
    cols = a[yy[idx], xx[idx], :3]
    x = [s, rdeg, p[0], p[1]]
    steps = [0.02, 1.0, 4.0, 4.0]
    loss = fine_loss(pts, cols, *x, c)
    for _ in range(8):
        improved = True
        while improved:
            improved = False
            for k in range(4):
                for sg in (1, -1):
                    y = list(x)
                    y[k] += sg * steps[k]
                    l2 = fine_loss(pts, cols, *y, c)
                    if l2 < loss:
                        loss, x, improved = l2, y, True
        steps = [q * 0.5 for q in steps]
    return {'s': round(float(x[0]), 4), 'r': round(float(x[1]), 2), 'a': [round(float(c[0]), 1), round(float(c[1]), 1)],
            'p': [round(float(x[2]), 1), round(float(x[3]), 1)], 'loss': round(loss, 4)}


def fit_by_landmarks(pid):
    _, src, dst = LANDMARKS[pid]
    P, Q = np.array(src, float), np.array(dst, float)
    pc, qc = P.mean(0), Q.mean(0)
    A, B = P - pc, Q - qc
    a = (A[:, 0] * B[:, 0] + A[:, 1] * B[:, 1]).sum() / (A ** 2).sum()
    b = (A[:, 0] * B[:, 1] - A[:, 1] * B[:, 0]).sum() / (A ** 2).sum()
    return {'s': round(math.hypot(a, b), 4), 'r': round(math.degrees(math.atan2(b, a)), 2),
            'a': [round(float(pc[0]), 1), round(float(pc[1]), 1)], 'p': [round(float(qc[0]), 1), round(float(qc[1]), 1)]}


def main():
    targets = sys.argv[1:] or list(PARTS) + list(LANDMARKS)
    result = {}
    for pid in targets:
        result[pid] = fit_by_landmarks(pid) if pid in LANDMARKS else fit_by_color(pid)
        print(pid, result[pid], flush=True)
    print(json.dumps(result, indent=1))


if __name__ == '__main__':
    main()
