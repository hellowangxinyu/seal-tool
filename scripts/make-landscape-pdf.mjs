// 生成横向页面测试 PDF：
// 1) test-landscape.pdf  原生横向页（MediaBox 本身就是横的）
// 2) test-rot90.pdf      竖版 MediaBox + /Rotate 90（扫描件横向件的常见形态，正是这个被压扁）
import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import { mkdirSync, writeFileSync } from "node:fs";

mkdirSync(new URL("../test-assets/", import.meta.url), { recursive: true });

async function paint(page, label, doc, w, h) {
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  page.drawText(`${label} ${w}x${h}`, { x: 60, y: h - 80, size: 40, font, color: rgb(0.2, 0.2, 0.2) });
  // 画一个居中方框 + 对角线，便于肉眼判断是否变形
  const m = 60;
  page.drawRectangle({ x: m, y: m, width: w - 2 * m, height: h - 2 * m, borderWidth: 2, borderColor: rgb(0.8, 0.2, 0.2) });
  page.drawLine({ start: { x: m, y: m }, end: { x: w - m, y: h - m }, thickness: 1.5, color: rgb(0.2, 0.4, 0.8) });
  page.drawLine({ start: { x: m, y: h - m }, end: { x: w - m, y: m }, thickness: 1.5, color: rgb(0.2, 0.4, 0.8) });
  return font;
}

// 1) 原生横向 A4：842 x 595
{
  const doc = await PDFDocument.create();
  const page = doc.addPage([841.89, 595.28]);
  await paint(page, "LANDSCAPE", doc, 841.89, 595.28);
  writeFileSync(new URL("../test-assets/test-landscape.pdf", import.meta.url), await doc.save());
}

// 2) 竖版 MediaBox + /Rotate 90
{
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  await paint(page, "ROT90", doc, 595.28, 841.89);
  page.setRotation(degrees(90));
  writeFileSync(new URL("../test-assets/test-rot90-only.pdf", import.meta.url), await doc.save());
}

// 3) 混合：先竖后横，验证每页各自几何
{
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([595.28, 841.89]);
  await paint(p1, "PORTRAIT", doc, 595.28, 841.89);
  const p2 = doc.addPage([841.89, 595.28]);
  await paint(p2, "LANDSCAPE", doc, 841.89, 595.28);
  writeFileSync(new URL("../test-assets/test-mixed.pdf", import.meta.url), await doc.save());
}

console.log("landscape test PDFs written");
