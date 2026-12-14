#!/usr/bin/env python
"""逐页盖章位置校验：从导出的 PDF 里量出每页印章的红色质心，与期望百分比比对。

为什么能量：
    测试章 test-assets/test-seal.png 是纯红圆章，导出 PDF 里没有别的红色元素
    （test-doc.pdf 只有灰黑文字和线条），把整页按 150dpi 渲染后取「红度够高」的像素
    求质心，得到的就是章心；再除以页宽/页高换成百分比即可与预览里的 X/Y 直接对照。

用法（页码从 1 开始，三种写法任选）：

    # 1) 只给页数：按默认位置 70,80 逐页校验（最常用）
    py scripts/verify-perpage-export.py 导出.pdf 3

    # 2) 页数 + 逐页百分比：每个待校验页一对 X Y，顺序对应第 1..N 页
    py scripts/verify-perpage-export.py 导出.pdf 3 70 80 40 60 84.5 54.5

    # 3) --expect 显式写页码：X,Y（推荐；没写到的页按默认 70,80 校验）
    py scripts/verify-perpage-export.py 导出.pdf --expect 1:70,80 2:40,60 3:84.5,54.5

可选参数：
    --dpi 150        渲染分辨率（默认 150）
    --tol 2.0        容差，单位百分点（默认 2.0，即 ±2%）
    --min-red 200    单页红色像素数下限，低于此值判为「没找到章」
    --save-dir DIR   把每页的红色掩膜图另存到 DIR，便于肉眼复核

输出：
    逐页打印「第N页 实际(x,y) 期望(x,y) 结果」，最后打印 N/M PASS。
    只要有任一页不通过（或显式指定的页数与实际不符）就以非零退出码结束，
    可直接进脚本流水线：0=PASS，1=有页不通过，2=参数/文件问题。

注意：
    - 质心按整页红色像素求，若某页还有别的红色元素（真合同的红头、原有红章），
      结果会偏移。真合同请加 --save-dir 看图，或改用 detect-seal-angle.py 的连通域做法。
    - 百分比口径与前端一致：分母是「该页显示尺寸」（已应用 /Rotate），不是原始 MediaBox。
    - 导出的 PDF 若在预览里被旋转过（userRot），页面 /Rotate 会被永久改写；本脚本按
      PyMuPDF 渲染后的画面量，正好等于用户在阅读器里看到的位置。
"""
import argparse
import os
import sys

import numpy as np

try:
    import fitz  # PyMuPDF
except ImportError:  # pragma: no cover
    print("[FATAL] 需要 PyMuPDF：py -m pip install pymupdf", file=sys.stderr)
    raise SystemExit(2)

DEFAULT_X = 70.0
DEFAULT_Y = 80.0
DEFAULT_TOL = 2.0


def force_utf8_when_piped():
    """输出被重定向/管道捕获时统一用 UTF-8，避免 Windows 中文乱码。

    交互式控制台（isatty）保持系统默认编码：Windows 下 Python 走 WriteConsoleW，
    中文本来就正常，此时强行改 UTF-8 反而可能让老 cmd 花屏。
    """
    for stream in (sys.stdout, sys.stderr):
        try:
            if not stream.isatty():
                stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, OSError, ValueError):
            pass


def parse_expect_args(tokens):
    """解析 --expect 的 '页码:X,Y' 列表 -> {页号(1 起始): (x, y)}"""
    out = {}
    for tok in tokens:
        raw = tok.strip()
        if not raw:
            continue
        if ":" not in raw:
            raise ValueError(f"--expect 需要 '页码:X,Y' 形式，收到 {raw!r}")
        page_s, xy = raw.split(":", 1)
        parts = [p for p in xy.replace("，", ",").replace("/", ",").split(",") if p.strip()]
        if len(parts) != 2:
            raise ValueError(f"--expect 的位置要给两个百分比（X,Y），收到 {raw!r}")
        page = int(page_s)
        if page < 1:
            raise ValueError(f"页码从 1 开始，收到 {page}")
        out[page] = (float(parts[0]), float(parts[1]))
    return out


def build_expectations(args):
    """把三种写法统一成 (显式页数或 None, {页号(1 起始): (x, y)})"""
    nums = [float(v) for v in args.numbers]

    if args.expect:
        expect = parse_expect_args(args.expect)
        explicit = int(nums[0]) if len(nums) == 1 else None
        if len(nums) > 1:
            raise ValueError("用了 --expect 就不要再跟位置参数（只允许跟一个页数）")
        page_count = explicit or max(expect)
        for p in range(1, page_count + 1):
            expect.setdefault(p, (DEFAULT_X, DEFAULT_Y))
        return explicit, page_count, expect

    if not nums:
        raise ValueError("缺少期望位置：给页数（按默认 70,80 校验）或用 --expect 指定")

    if len(nums) == 1:
        page_count = int(nums[0])
        expect = {p: (DEFAULT_X, DEFAULT_Y) for p in range(1, page_count + 1)}
        return page_count, page_count, expect

    rest = nums[1:]
    if len(rest) % 2 != 0:
        raise ValueError(
            "位置参数应为「页数 X1 Y1 X2 Y2 …」，每页一对百分比；收到奇数个数值"
        )
    pairs = [(rest[i], rest[i + 1]) for i in range(0, len(rest), 2)]
    page_count = int(nums[0])
    if len(pairs) != page_count:
        raise ValueError(f"声明 {page_count} 页，但只给了 {len(pairs)} 页的期望位置")
    return page_count, page_count, {i + 1: pairs[i] for i in range(len(pairs))}


def red_mask(arr):
    """红色像素判定：与前端/既有脚本口径一致 r>100 且 r-g>45 且 r-b>45"""
    r = arr[:, :, 0].astype(np.int16)
    g = arr[:, :, 1].astype(np.int16)
    b = arr[:, :, 2].astype(np.int16)
    return (r > 100) & (r - g > 45) & (r - b > 45)


def measure_page(page, dpi, min_red, save_dir, page_no):
    """渲染一页并返回 (xPct, yPct, 红色像素数, (宽, 高))；找不到章时坐标为 None"""
    pix = page.get_pixmap(dpi=dpi)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
    if pix.n < 3:  # 灰度图：没有红色概念，只能按暗像素算（正常不会走到）
        mask = arr[:, :, 0] > 100
    else:
        mask = red_mask(arr[:, :, :3])
    h, w = mask.shape
    count = int(mask.sum())

    if save_dir:
        os.makedirs(save_dir, exist_ok=True)
        out = mask.astype(np.uint8) * 255
        try:
            from PIL import Image  # 可选依赖，只用于把掩膜存成 png
        except ImportError:
            Image = None
        if Image is not None:
            Image.fromarray(out).save(os.path.join(save_dir, f"red-p{page_no}.png"))
        else:
            np.save(os.path.join(save_dir, f"red-p{page_no}.npy"), out)

    if count < min_red:
        return None, None, count, (w, h)

    ys, xs = np.nonzero(mask)
    x_pct = float(xs.mean()) / w * 100.0
    y_pct = float(ys.mean()) / h * 100.0
    return x_pct, y_pct, count, (w, h)


def main(argv=None):
    force_utf8_when_piped()
    ap = argparse.ArgumentParser(
        description="用 PyMuPDF 校验导出 PDF 的逐页盖章位置（红色质心 vs 期望百分比）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    ap.add_argument("pdf", help="导出的 PDF 路径")
    ap.add_argument("numbers", nargs="*", type=float, help="页数，或 页数 X1 Y1 X2 Y2 …")
    ap.add_argument("--expect", nargs="+", metavar="N:X,Y", help="按页给期望位置，页码从 1 开始")
    ap.add_argument("--dpi", type=int, default=150, help="渲染 dpi（默认 150）")
    ap.add_argument("--tol", type=float, default=DEFAULT_TOL, help="容差，百分点（默认 2.0）")
    ap.add_argument("--min-red", type=int, default=200, help="单页红色像素下限（默认 200）")
    ap.add_argument("--save-dir", default=None, help="把红色掩膜图另存到该目录")
    args = ap.parse_args(argv)

    if not os.path.isfile(args.pdf):
        print(f"[FATAL] 文件不存在: {args.pdf}", file=sys.stderr)
        return 2

    try:
        explicit_count, page_count, expect = build_expectations(args)
    except (ValueError, TypeError) as e:
        print(f"[FATAL] 参数错误: {e}", file=sys.stderr)
        return 2

    try:
        doc = fitz.open(args.pdf)
    except Exception as e:  # noqa: BLE001
        print(f"[FATAL] 打不开 PDF: {e}", file=sys.stderr)
        return 2

    print(f"文件: {args.pdf}")
    print(
        f"PDF 实际页数: {doc.page_count}   校验页数: {page_count}   "
        f"dpi={args.dpi}   容差=±{args.tol}%"
    )
    print("-" * 84)

    passed = 0
    failed = []

    # 只有显式声明页数时才做页数检查（--expect 模式下页数由页码推出，没有可比对象）
    if explicit_count is not None:
        if doc.page_count != explicit_count:
            msg = f"页数不符：PDF 有 {doc.page_count} 页，声明 {explicit_count} 页"
            print(f"FAIL  页数检查  {msg}")
            failed.append(msg)
        else:
            passed += 1
            print(f"PASS  页数检查  PDF={doc.page_count} 页 / 校验 {page_count} 页")
    else:
        print(f"----  页数检查  跳过（未声明页数；PDF 实际 {doc.page_count} 页）")

    for page_no in range(1, page_count + 1):
        exp_x, exp_y = expect.get(page_no, (DEFAULT_X, DEFAULT_Y))
        if page_no > doc.page_count:
            print(
                f"第{page_no}页 实际(缺失)                        "
                f"期望({exp_x:6.2f},{exp_y:6.2f})  FAIL  该页不存在"
            )
            failed.append(f"第{page_no}页不存在")
            continue

        page = doc[page_no - 1]
        rot = page.rotation
        x_pct, y_pct, count, (w, h) = measure_page(
            page, args.dpi, args.min_red, args.save_dir, page_no
        )

        if x_pct is None:
            print(
                f"第{page_no}页 实际(未找到章, 红色像素={count})      "
                f"期望({exp_x:6.2f},{exp_y:6.2f})  FAIL  画布={w}x{h} /Rotate={rot}"
            )
            failed.append(f"第{page_no}页未找到红色印章（红色像素 {count} < {args.min_red}）")
            continue

        dx = abs(x_pct - exp_x)
        dy = abs(y_pct - exp_y)
        ok = (dx <= args.tol) and (dy <= args.tol)
        if ok:
            passed += 1
        else:
            failed.append(f"第{page_no}页 偏差 X={dx:.2f} Y={dy:.2f}（容差 {args.tol}）")
        print(
            f"第{page_no}页 实际({x_pct:6.2f},{y_pct:6.2f}) 期望({exp_x:6.2f},{exp_y:6.2f})  "
            f"{'PASS' if ok else 'FAIL'}  "
            f"dX={dx:5.2f} dY={dy:5.2f}  红色={count} 画布={w}x{h} /Rotate={rot}"
        )

    doc.close()

    total = (page_count + 1) if explicit_count is not None else page_count
    print("-" * 84)
    print(f"{passed}/{total} PASS")
    if failed:
        print("未通过项：")
        for f in failed:
            print(f"  - {f}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
