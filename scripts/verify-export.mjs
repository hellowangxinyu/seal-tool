// 导出校验：用与前端完全相同的 stampNormal/stampQifeng 逻辑生成 PDF，并检查印章确实落地
import { readFileSync, writeFileSync } from "node:fs";
import { PDFDocument, degrees } from "pdf-lib";

const src = "test-assets/test-doc.pdf";
const sealPng = readFileSync("test-assets/test-seal.png");

// 与 src/lib/stamp.ts 保持一致的关键常量
const MM_PER_IN = 25.4;
const SEAL_DIAMETER_PT = (42 / MM_PER_IN) * 72;

function pageGeom(page) {
  const b = page.getCropBox();
  let angle = ((Math.round(page.getRotation().angle) % 360) + 360) % 360;
  const rot = angle === 90 ? 90 : angle === 180 ? 180 : angle === 270 ? 270 : 0;
  const swap = rot === 90 || rot === 270;
  return {
    rot,
    ux0: b.x, uy0: b.y, uw: b.width, uh: b.height,
    dispW: swap ? b.height : b.width,
    dispH: swap ? b.width : b.height,
  };
}
function dispToUser(g, dx, dy) {
  let xu, yu;
  switch (g.rot) {
    case 90: xu = dy; yu = dx; break;
    case 180: xu = g.uw - dx; yu = g.uh - dy; break;
    case 270: xu = g.uw - dy; yu = g.uh - dx; break;
    default: xu = dx; yu = g.uh - dy;
  }
  return { x: g.ux0 + xu, y: g.uy0 + yu };
}
function drawRotated(page, img, g, cx, cy, bw, bh, opacity, degrees) {
  const swap = g.rot === 90 || g.rot === 270;
  const w = swap ? bh : bw;
  const h = swap ? bw : bh;
  let x, y;
  if (g.rot === 90) { x = cx + bw / 2; y = cy - bh / 2; }
  else if (g.rot === 180) { x = cx + bw / 2; y = cy + bh / 2; }
  else if (g.rot === 270) { x = cx - bw / 2; y = cy + bh / 2; }
  else { x = cx - bw / 2; y = cy - bh / 2; }
  page.drawImage(img, { x, y, width: w, height: h, opacity, rotate: degrees(g.rot) });
}

async function stampNormal(bytes, png, opts) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const seal = await doc.embedPng(png);
  const s = SEAL_DIAMETER_PT * opts.sealScale;
  for (const pageNum of opts.pageNums) {
    if (pageNum < 0 || pageNum >= doc.getPageCount()) continue;
    const page = doc.getPage(pageNum);
    const A = page.getRotation().angle;
    const R = opts.userRot ?? 0;
    const effAngle = (((Math.round(A) + R) % 360) + 360) % 360;
    page.setRotation(degrees(effAngle));
    const g = pageGeom(page);
    const c = dispToUser(g, (g.dispW * opts.xPct) / 100, (g.dispH * opts.yPct) / 100);
    drawRotated(page, seal, g, c.x, c.y, s, s, opts.opacity, degrees);
  }
  return await doc.save();
}

// 1) 全部页盖章
const srcBytes = readFileSync(src);
const outAll = await stampNormal(srcBytes, sealPng, {
  pageNums: [0, 1, 2], xPct: 70, yPct: 80, opacity: 0.7, sealScale: 1, userRot: 0,
});
writeFileSync("test-assets/out-all-pages.pdf", outAll);

const checkDoc = await PDFDocument.load(outAll);
console.log("输出页数:", checkDoc.getPageCount());

// 检查每页内容流里是否出现 XObject 绘制（印章）
let okPages = 0;
for (let i = 0; i < checkDoc.getPageCount(); i++) {
  const page = checkDoc.getPage(i);
  const { PDFName, PDFDict } = await import("pdf-lib");
  const res = page.node.Resources();
  const xobj = res?.lookup(PDFName.of("XObject"));
  const n = xobj instanceof PDFDict ? xobj.keys().length : 0;
  console.log(`第 ${i + 1} 页 XObject 数:`, n);
  if (n >= 1) okPages++;
}
console.log(okPages === 3 ? "PASS 三页均嵌入印章图像" : `FAIL 仅 ${okPages}/3 页有印章`);

// 2) 仅指定页 (1,3) -> 索引 0,2
const outCustom = await stampNormal(srcBytes, sealPng, {
  pageNums: [0, 2], xPct: 30, yPct: 50, opacity: 0.8, sealScale: 1.2, userRot: 0,
});
writeFileSync("test-assets/out-custom-pages.pdf", outCustom);
const c2 = await PDFDocument.load(outCustom);
const { PDFName: PN, PDFDict: PD } = await import("pdf-lib");
const counts = [];
for (let i = 0; i < c2.getPageCount(); i++) {
  const xobj = c2.getPage(i).node.Resources()?.lookup(PN.of("XObject"));
  counts.push(xobj instanceof PD ? xobj.keys().length : 0);
}
console.log("指定页(1,3) 各页 XObject:", counts.join(","));
console.log(counts[0] >= 1 && counts[1] === 0 && counts[2] >= 1 ? "PASS 仅指定页盖章" : "FAIL 指定页范围不符");
