"""把导出的盖章 PDF 渲染为 PNG，便于肉眼核对印章位置。"""
import sys
import fitz

src = sys.argv[1] if len(sys.argv) > 1 else "test-assets/out-all-pages.pdf"
out_prefix = sys.argv[2] if len(sys.argv) > 2 else "test-assets/out-page"

doc = fitz.open(src)
print("页数:", doc.page_count)
for i, page in enumerate(doc):
    pix = page.get_pixmap(dpi=110)
    path = f"{out_prefix}-{i + 1}.png"
    pix.save(path)
    print(f"第 {i + 1} 页 -> {path}  ({pix.width}x{pix.height})")
doc.close()
