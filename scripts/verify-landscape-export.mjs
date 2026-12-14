// 横向页盖章导出一致性校验：
// 1) 用与前端相同的 stampNormal 逻辑给「/Rotate 90」页盖章
// 2) 用 PyMuPDF 渲染成图，检查印章落点是否落在预期百分比位置
import { readFileSync, writeFileSync } from "node:fs";
import { PDFDocument, degrees } from "pdf-lib";

const MM_PER_IN = 25.4;
const SEAL_DIAMETER_PT = (42 / MM_PER_IN) * 72;

function pageGeom(page) {
  const b = page.getCropBox();
  const angle = ((Math.round(page.getRotation().angle) % 360) + 360) % 360;
  const rot = angle === 90 ? 90 : angle === 180 ? 180 : angle === 270 ? 270 : 0;
  const swap = rot === 90 || rot === 270;
  return {
    rot, ux0: b.x, uy0: b.y, uw: b.width, uh: b.height,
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
function drawRotated(page, img, g, cx, cy, bw, bh, opacity) {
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

const src = readFileSync("test-assets/test-rot90-only.pdf");
const sealPng = readFileSync("test-assets/test-seal.png");

const doc = await PDFDocument.load(src, { ignoreEncryption: true });
const seal = await doc.embedPng(sealPng);
const page = doc.getPage(0);
const A = page.getRotation().angle;
const R = 0;
const effAngle = (((Math.round(A) + R) % 360) + 360) % 360;
page.setRotation(degrees(effAngle));
const g = pageGeom(page);
console.log("原始 /Rotate:", A, " 导出后 /Rotate:", effAngle, ` 显示尺寸 ${g.dispW.toFixed(1)}x${g.dispH.toFixed(1)}`);

const xPct = 70, yPct = 80;
const c = dispToUser(g, (g.dispW * xPct) / 100, (g.dispH * yPct) / 100);
const s = SEAL_DIAMETER_PT;
drawRotated(page, seal, g, c.x, c.y, s, s, 0.7);
writeFileSync("test-assets/out-rot90-stamped.pdf", await doc.save());
console.log("已导出 test-assets/out-rot90-stamped.pdf（目标位置 X=70% Y=80%）");
