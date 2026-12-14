"""生成一枚用于端到端测试的圆形公司章 PNG（红章、透明底、做旧前的干净版）。

仅供本地功能验证，不用作任何真实用途。
"""
from PIL import Image, ImageDraw, ImageFont
import sys

SIZE = 600
img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

RED = (200, 30, 30, 255)
cx = cy = SIZE // 2
outer = SIZE // 2 - 8
inner = int(outer * 0.80)

# 外圆环
d.ellipse([cx - outer, cy - outer, cx + outer, cy + outer], outline=RED, width=14)
# 内圆环
d.ellipse([cx - inner, cy - inner, cx + inner, cy + inner], outline=RED, width=4)

def font(sz):
    for path in (
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        r"C:\Windows\Fonts\simsun.ttc",
    ):
        try:
            return ImageFont.truetype(path, sz)
        except Exception:
            continue
    return ImageFont.load_default()

# 上弧文字：围绕圆心排字
def arc_text(text, radius, size, start_deg, spread_deg):
    f = font(size)
    n = len(text)
    for i, ch in enumerate(text):
        ang = start_deg + (spread_deg * i / max(1, n - 1))
        import math
        rad = math.radians(ang)
        x = cx + radius * math.cos(rad)
        y = cy + radius * math.sin(rad)
        bbox = d.textbbox((0, 0), ch, font=f)
        w = bbox[2] - bbox[0]
        h = bbox[3] - bbox[1]
        d.text((x - w / 2, y - h / 2), ch, font=f, fill=RED)

# 弧形排字（上半圈，自左向右）
import math
arc_text("测试公司专用章", outer * 0.66, 58, 200, 140)

# 五角星
def star(cx, cy, r_out, r_in, points=5):
    pts = []
    for i in range(points * 2):
        r = r_out if i % 2 == 0 else r_in
        a = -math.pi / 2 + i * math.pi / points
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts

d.polygon(star(cx, cy, int(outer * 0.24), int(outer * 0.10)), fill=RED)

# 下排横字
f2 = font(40)
label = "NO.0001"
bbox = d.textbbox((0, 0), label, font=f2)
d.text((cx - (bbox[2] - bbox[0]) / 2, cy + outer * 0.42), label, font=f2, fill=RED)

out = sys.argv[1] if len(sys.argv) > 1 else "test-seal.png"
img.save(out)
print("saved", out, img.size)
