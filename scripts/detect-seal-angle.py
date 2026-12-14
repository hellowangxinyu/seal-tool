"""直接从已导出的 PDF 中裁出印章区域，与正立模板做多角度匹配，判定印章最终朝向。

关键：先把页面上「原有印章」也测一遍作为参照（它相对正文是正确的），
再看测试章相对它的角度差，就知道偏差多少。
"""
import sys
import numpy as np
import fitz
from PIL import Image

pdf_path = sys.argv[1]
page_no = int(sys.argv[2]) if len(sys.argv) > 2 else 1

doc = fitz.open(pdf_path)
page = doc[page_no]
rot = page.rotation
print(f"== {pdf_path} 第{page_no + 1}页 /Rotate={rot} ==")

# 以 150dpi 渲染（阅读器视角，已应用 /Rotate）
pix = page.get_pixmap(dpi=150)
img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
arr = np.array(img)
H, W = arr.shape[:2]

r = arr[:, :, 0].astype(int); g = arr[:, :, 1].astype(int); b = arr[:, :, 2].astype(int)
red = (r > 100) & (r - g > 45) & (r - b > 45)
print(f"画布 {W}x{H}，红色像素 {int(red.sum())}")

# 正立模板（测试章）
tpl = Image.open("test-assets/test-seal.png").convert("RGBA")
tpl_a = np.array(tpl)[:, :, 3].astype(np.float32)
tpl_bin = (tpl_a > 50).astype(np.float32)

def score_region(region_rgb, tpl_bin):
    """把裁剪区域缩放成方图，与模板的 4 个旋转做归一化互相关"""
    h, w = tpl_bin.shape
    reg = Image.fromarray(region_rgb.astype(np.uint8)).resize((w, h), Image.LANCZOS)
    rr = np.array(reg).astype(np.float32)
    # 用"红度"作为形状掩膜
    m = (rr[:, :, 0] - rr[:, :, 1] > 40) & (rr[:, :, 0] - rr[:, :, 2] > 40)
    m = m.astype(np.float32)
    out = {}
    for ang in (0, 90, 180, 270):
        t = np.rot90(tpl_bin, k=ang // 90)
        a = m - m.mean(); bb = t - t.mean()
        d = np.sqrt((a * a).sum() * (bb * bb).sum()) + 1e-9
        out[ang] = float((a * bb).sum() / d)
    return out

# 用连通域找出候选圆章区域
from scipy import ndimage
# 膨胀后连通，避免圆环断裂
dil = ndimage.binary_dilation(red, iterations=6)
lab, n = ndimage.label(dil)
print(f"候选区域 {n} 个")
cands = []
for i in range(1, n + 1):
    mask = lab == i
    yy, xx = np.nonzero(mask)
    if len(xx) < 3000:
        continue
    x0, x1, y0, y1 = xx.min(), xx.max(), yy.min(), yy.max()
    bw, bh = x1 - x0 + 1, y1 - y0 + 1
    # 印章近似方形
    if bw < 80 or bh < 80:
        continue
    aspect = bw / bh
    if not (0.7 < aspect < 1.4):
        continue
    cands.append((x0, y0, x1, y1, bw, bh, len(xx)))

print(f"方形候选 {len(cands)} 个")
for (x0, y0, x1, y1, bw, bh, area) in cands:
    region = arr[y0:y1 + 1, x0:x1 + 1]
    sc = score_region(region, tpl_bin)
    best = max(sc, key=lambda k: sc[k])
    print(f"  bbox=({x0},{y0})-({x1},{y1}) {bw}x{bh} 面积={area}")
    print(f"    最匹配正立角度={best}°  " + "  ".join(f"{k}°:{v:.3f}" for k, v in sc.items()))
doc.close()
