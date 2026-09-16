// 生成功能测试 PDF：
// 1) test-doc.pdf   标准 A4 三页（回归用）
// 2) test-rot90.pdf 三页 /Rotate 90（扫描件常见旋转）
// 3) test-crop.pdf  两页 MediaBox 原点偏移 (20,30)（扫描件常见非零原点）
import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import { mkdirSync, writeFileSync } from "node:fs";

mkdirSync(new URL("../test-assets/", import.meta.url), { recursive: true });

async function makePages(doc, n, label) {
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let i = 1; i <= n; i++) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(`${label} ${i} / ${n}`, { x: 60, y: 760, size: 40, font, color: rgb(0.2, 0.2, 0.2) });
    for (let y = 660; y > 80; y -= 40) {
      page.drawLine({ start: { x: 60, y }, end: { x: 535, y }, thickness: 0.7, color: rgb(0.75, 0.75, 0.75) });
    }
  }
}

// 1) 标准
{
  const doc = await PDFDocument.create();
  await makePages(doc, 3, "TEST");
  writeFileSync(new URL("../test-assets/test-doc.pdf", import.meta.url), await doc.save());
}

// 2) /Rotate 90
{
  const doc = await PDFDocument.create();
  await makePages(doc, 3, "ROT90");
  for (const p of doc.getPages()) p.setRotation(degrees(90));
  writeFileSync(new URL("../test-assets/test-rot90.pdf", import.meta.url), await doc.save());
}

// 3) MediaBox 原点偏移
{
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let i = 1; i <= 2; i++) {
    const page = doc.addPage([595.28, 841.89]);
    page.setMediaBox(20, 30, 575.28, 811.89); // box = [20, 30, 595.28, 841.89]
    page.drawText(`CROPBOX OFFSET ${i} / 2`, { x: 80, y: 760, size: 40, font, color: rgb(0.2, 0.2, 0.2) });
    for (let y = 660; y > 80; y -= 40) {
      page.drawLine({ start: { x: 80, y }, end: { x: 555, y }, thickness: 0.7, color: rgb(0.75, 0.75, 0.75) });
    }
  }
  writeFileSync(new URL("../test-assets/test-crop.pdf", import.meta.url), await doc.save());
}

console.log("test PDFs written");
