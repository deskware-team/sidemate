"""画桌伴的 icon.ico：小脑袋（墨色小岛 + 两只米白圆眼睛），就是桌伴的 logo（11-28）。

一次性画图脚本，不进产品依赖；跑法：python build/make-icon.py（要 Pillow）
- 每一档都按 8 倍大画好再缩下来，边缘不糊也不锯齿；
- 颜色跟小程序、官网的小脑袋一样：墨 #22201c、眼睛 #f5f1e8；透明底，浅色、深色任务栏上都看得清；
- 写到 build/icon.ico，再原样拷一份到 app/assets/icon.ico（两份是同一个文件）。

拼完读回来核：每一档都在，像素跟画出来的一致。以后换图标改下面的尺寸和比例再跑。
"""
import hashlib
import sys
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
OUT = HERE / "icon.ico"
RUNTIME_OUT = HERE.parent / "app" / "assets" / "icon.ico"

# Windows 各种缩放下会挑的那几档：100% 的 16/32、125% 的 20/40、150% 的 24/48、200% 的 32/64，大图 256
SIZES = (16, 20, 24, 32, 40, 48, 64, 256)
INK = (34, 32, 28, 255)   # 墨 #22201c（跟小程序、官网的小脑袋一样）
EYE = (245, 241, 232, 255)  # 纸 #f5f1e8
SCALE = 8

# 小脑袋的样子照小程序 components/island：底子 112×30，圆角 10，眼睛直径 11、圆心间距 23。
# 下面的比例都按小脑袋的高（h）算：圆角 h/3、眼睛直径 11/30 h、两眼圆心间距 23/30 h。
# 宽高比：大图照原样 112:30；小图（任务栏 16~32）把小脑袋画胖一点，不然眼睛只剩一两个像素
MARGIN = 1 / 32  # 左右留白（按边长算）


def ratio(size):
    if size >= 64:
        return 30 / 112
    if size >= 32:
        return 0.36
    return 0.46


def draw(size):
    big = size * SCALE
    im = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    w = big * (1 - 2 * MARGIN)
    h = w * ratio(size)
    x0 = (big - w) / 2
    y0 = (big - h) / 2
    d.rounded_rectangle((round(x0), round(y0), round(x0 + w) - 1, round(y0 + h) - 1), radius=round(h / 3), fill=INK)
    r = h * 11 / 30 / 2
    cy = big / 2
    for side in (-1, 1):
        cx = big / 2 + side * h * 23 / 30 / 2
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=EYE)
    return im.resize((size, size), Image.LANCZOS)

def build():
    frames = {s: draw(s) for s in SIZES}
    big = frames[256]
    big.save(OUT, format="ICO", sizes=[(s, s) for s in SIZES], append_images=[frames[s] for s in SIZES if s != 256])
    return frames


def verify(frames):
    ico = Image.open(OUT)
    got = sorted(w for (w, h) in ico.info["sizes"] if w == h)
    assert got == list(SIZES), f"ico 里的尺寸不对: {got}"
    for size in SIZES:
        ico.size = (size, size)
        ico.load()
        back = ico.copy()
        assert back.mode == "RGBA" and back.size == (size, size), (size, back.mode, back.size)
        assert back.tobytes() == frames[size].tobytes(), f"{size} 档像素跟画的不一致"
    print(f"读回核对通过：{'/'.join(str(s) for s in got)}，像素逐档一致")


def main():
    frames = build()
    verify(frames)
    RUNTIME_OUT.write_bytes(OUT.read_bytes())
    digest = hashlib.sha256(OUT.read_bytes()).hexdigest()
    print(f"写出 {OUT} 和 {RUNTIME_OUT}（同一份），SHA-256 {digest}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    main()
