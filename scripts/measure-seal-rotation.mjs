// 量化测量：导出 PDF 中印章的朝向（用印章图像的变换矩阵反推旋转角）
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream } from "pdf-lib";

const path = process.argv[2] ?? "test-assets/exported-1015.pdf";
const bytes = readFileSync(path);
const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });

for (let i = 0; i < doc.getPageCount(); i++) {
  const page = doc.getPage(i);
  const rot = page.getRotation().angle;
  const mb = page.getMediaBox();
  console.log(`\n=== 第 ${i + 1} 页 ===`);
  console.log(`  /Rotate = ${rot}, MediaBox = ${mb.width} x ${mb.height}`);

  // 读取内容流原始操作数，找出 drawImage 对应的 cm 矩阵
  const contents = page.node.Contents();
  const streams = [];
  if (contents instanceof PDFArray) {
    for (let k = 0; k < contents.size(); k++) streams.push(contents.get(k));
  } else {
    streams.push(contents);
  }

  let text = "";
  for (const ref of streams) {
    const s = doc.context.lookup(ref);
    if (s instanceof PDFRawStream) {
      text += new TextDecoder("latin1").decode(s.getContents()) + "\n";
    }
  }

  // 找所有 "a b c d e f cm" 里带旋转特征（a≈0 或 d≈0）的矩阵
  const re = /([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+cm/g;
  const mats = [];
  let m;
  while ((m = re.exec(text))) {
    const [a, b, c, d, e, f] = m.slice(1, 7).map(Number);
    // 只关心接近 ±1/0 的矩阵（图形变换）
    if (Math.abs(a) < 1e-6 || Math.abs(b) < 1e-6 || Math.abs(d) < 1e-6) {
      mats.push({ a, b, c, d, e, f });
    }
  }
  console.log(`  近似正交 cm 矩阵数量: ${mats.length}`);
  for (const mm of mats.slice(-6)) {
    // 从线性部分推角度：atan2(b, a)
    const ang = (Math.atan2(mm.b, mm.a) * 180) / Math.PI;
    console.log(
      `    [${mm.a.toFixed(3)} ${mm.b.toFixed(3)} ${mm.c.toFixed(3)} ${mm.d.toFixed(3)} ${mm.e.toFixed(1)} ${mm.f.toFixed(1)}]  旋转≈${ang.toFixed(1)}°`,
    );
  }
}
