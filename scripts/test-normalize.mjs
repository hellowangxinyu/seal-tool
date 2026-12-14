// 验证"归零法"：把 /Rotate 置 0 并把页面内容转正，看渲染是否与预览一致
import { readFileSync, writeFileSync } from "node:fs";
import { PDFDocument, degrees, PDFName, PDFNumber } from "pdf-lib";

const src = readFileSync("test-assets/user-1015.pdf");
const doc = await PDFDocument.load(src, { ignoreEncryption: true });

for (let i = 0; i < doc.getPageCount(); i++) {
  const page = doc.getPage(i);
  const before = page.getRotation().angle;
  // 方案：直接把 /Rotate 写 0，不动内容
  page.setRotation(degrees(0));
  const mb = page.getMediaBox();
  console.log(`第${i + 1}页: /Rotate ${before} -> 0, MediaBox ${mb.width}x${mb.height}`);
}

writeFileSync("test-assets/normalized-1015.pdf", await doc.save());
console.log("已写出 test-assets/normalized-1015.pdf");
