"""像素级测量印章朝向：
印章上"NO.0001"是置于底部的一行小字，五角星在上方。
因此可以统计印章区域内红色像素的垂直分布：
  "NO.0001" 所在半区 的红色像素密度应明显更高/更低，从而判断印章是正立还是倒置。
更稳妥的做法：把印章区域裁出来，与原始印章 PNG 做多角度相关匹配（0/90/180/270）。
"""
import sys
import numpy as np
import fitz
from PIL import Image

pdf_path = sys.argv[1] if len(sys.argv) > 1 else "test-assets/ab-plus.pdf"
page_no = int(sys.argv[2]) if len(sys.argv) > 2 else 1

# 原始印章（正立）
seal = Image.open("test-assets/test-seal.png").convert("RGBA")
seal_arr = np.array(seal)[:, :, 3].astype(np.float32)  # 用 alpha 通道做形状模板
seal_bin = (seal_arr > 40).astype(np.float32)

def best_rotation(region_bin):
    """把印章区域缩放到模板尺寸，逐一与 0/90/180/270 的模板比较，返回最匹配角度与得分。"""
    h, w = seal_bin.shape
    reg = Image.fromarray((region_bin * 255).astype(np.uint8)).resize((w, h), Image.LANCZOS)
    reg_arr = (np.array(reg).astype(np.float32) / 255.0 > 0.4).astype(np.float32)
    scores = {}
    for ang in (0, 90, 180, 270):
        t = np.rot90(seal_bin, k=ang // 90)
        # 归一化互相关
        a = reg_arr - reg_arr.mean()
        b = t - t.mean()
        denom = np.sqrt((a * a).sum() * (b * b).sum()) + 1e-9
        scores[ang] = float((a * b).sum() / denom)
    best = max(scores, key=lambda k: scores[k])
    return best, scores

doc = fitz.open(pdf_path)
page = doc[page_no]
print(f"文件={pdf_path} 页={page_no + 1} /Rotate={page.rotation}")

# 渲染为图（应用 /Rotate，即阅读器视角）
pix = page.get_pixmap(dpi=150)
img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
arr = np.array(img)

# 找红色印章像素（红明显大于绿蓝）
r = arr[:, :, 0].astype(int)
g = arr[:, :, 1].astype(int)
b = arr[:, :, 2].astype(int)
red = (r > 120) & (r - g > 40) & (r - b > 40)
ys, xs = np.nonzero(red)
print(f"红色像素数={len(xs)}")

# 聚类：把红像素分成若干簇，取面积最大的若干（区分既有印章与测试章）
if len(xs):
    from scipy import ndimage
    lab, n = ndimage.label(red)
    sizes = ndimage.sum(red, lab, range(1, n + 1))
    order = np.argsort(sizes)[::-1][:5]
    print(f"红块数量={n}，最大几块面积={[int(sizes[i]) for i in order]}")
    for rank, idx in enumerate(order):
        mask = lab == (idx + 1)
        yy, xx = np.nonzero(mask)
        x0, x1, y0, y1 = xx.min(), xx.max(), yy.min(), yy.max()
        bw, bh = x1 - x0 + 1, y1 - y0 + 1
        if bw < 40 or bh < 40:
            continue
        region = mask[y0:y1 + 1, x0:x1 + 1].astype(np.float32)
        best, scores = best_rotation(region)
        print(
            f"  块{rank}: bbox=({x0},{y0})-({x1},{y1}) {bw}x{bh} "
            f"最匹配角度={best}° 得分={{{', '.join(f'{k}:{v:.3f}' for k, v in scores.items())}}}"
        )
doc.close()
