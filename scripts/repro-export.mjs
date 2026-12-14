// 复现导出：用与 src/lib/stamp.ts 完全一致的逻辑，给 user-1015.pdf 盖章，
// 然后由 PyMuPDF 渲染，检查「预览正立」是否在导出后变歪。
import { readFileSync, writeFileSync } from "node:fs";
import { PDFDocument, degrees } from "pdf-lib";

const MM_PER_IN = 25.4;
const SEAL_DIAMETER_PT = (42 / MM_PER_IN) * 72;

function pageGeomWithRot(page, overrideRot) {
  const b = page.getCropBox();
  let angle = ((Math.round(page.getRotation().angle) % 360) + 360) % 360;
  if (overrideRot !== null) angle = overrideRot;
  const rot = angle === 90 ? 90 : angle === 180 ? 180 : angle === 270 ? 270 : 0;
  const swap = rot === 90 || rot === 270;
  return {
    rot,
    ux0: b.x,
    uy0: b.y,
    uw: b.width,
    uh: b.height,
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

const srcPath = process.argv[2] ?? "test-assets/user-1015.pdf";
const outPath = process.argv[3] ?? "test-assets/exported-1015.pdf";
const R = 0; // 用户手动转正角（预览里用户没转）
const xPct = 70;
const yPct = 80;

const src = readFileSync(srcPath);
const sealPng = readFileSync("test-assets/test-seal.png");

const doc = await PDFDocument.load(src, { ignoreEncryption: true });
const seal = await doc.embedPng(sealPng);
const s = SEAL_DIAMETER_PT;

for (let i = 0; i < doc.getPageCount(); i++) {
  const page = doc.getPage(i);
  const A = page.getRotation().angle;
  const effAngle = (((Math.round(A) + R) % 360) + 360) % 360;
  page.setRotation(degrees(effAngle));
  const g = pageGeomWithRot(page, null);
  const c = dispToUser(g, (g.dispW * xPct) / 100, (g.dispH * yPct) / 100);
  drawRotated(page, seal, g, c.x, c.y, s, s, 0.7);
  console.log(
    `第${i + 1}页: 原 /Rotate=${A} -> 导出后 ${effAngle}, 显示空间 ${g.dispW.toFixed(1)}x${g.dispH.toFixed(1)}, 章心=(${c.x.toFixed(1)}, ${c.y.toFixed(1)})`,
  );
}

writeFileSync(outPath, await doc.save());
console.log("已导出:", outPath);
