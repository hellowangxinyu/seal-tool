// 逐页位置导出的离线校验：用与 src/lib/stamp.ts 完全一致的逻辑给 3 页 PDF 盖章，
// 每页用不同的 (xPct, yPct)，再用 PyMuPDF 核对红色章心是否落在预期百分比位置。
// 用法：node scripts/verify-perpage-stamp.mjs  然后是 py scripts/verify-perpage-export.py test-assets/out-perpage.pdf ...
import { readFileSync, writeFileSync } from "node:fs";
import { PDFDocument, degrees } from "pdf-lib";

const MM_PER_IN = 25.4;
const SEAL_DIAMETER_PT = (42 / MM_PER_IN) * 72;

// ---- 与 src/lib/stamp.ts 保持一致的几何换算 ----

function pageGeom(page) {
  const b = page.getCropBox();
  const angle = ((Math.round(page.getRotation().angle) % 360) + 360) % 360;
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
  let xu;
  let yu;
  switch (g.rot) {
    case 90:
      xu = dy;
      yu = dx;
      break;
    case 180:
      xu = g.uw - dx;
      yu = g.uh - dy;
      break;
    case 270:
      xu = g.uw - dy;
      yu = g.uh - dx;
      break;
    default:
      xu = dx;
      yu = g.uh - dy;
  }
  return { x: g.ux0 + xu, y: g.uy0 + yu };
}

function drawRotated(page, img, g, cx, cy, bw, bh, opacity) {
  const swap = g.rot === 90 || g.rot === 270;
  const w = swap ? bh : bw;
  const h = swap ? bw : bh;
  let x;
  let y;
  if (g.rot === 90) {
    x = cx + bw / 2;
    y = cy - bh / 2;
  } else if (g.rot === 180) {
    x = cx + bw / 2;
    y = cy + bh / 2;
  } else if (g.rot === 270) {
    x = cx - bw / 2;
    y = cy + bh / 2;
  } else {
    x = cx - bw / 2;
    y = cy - bh / 2;
  }
  page.drawImage(img, { x, y, width: w, height: h, opacity, rotate: degrees(g.rot) });
}

/** 与 stampNormal 相同的实现，pages 为逐页 [{pageNum,xPct,yPct}] */
async function stampNormal(bytes, sealPng, opts) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const seal = await doc.embedPng(sealPng);
  const s = SEAL_DIAMETER_PT * opts.sealScale;
  for (const { pageNum, xPct, yPct } of opts.pages) {
    if (pageNum < 0 || pageNum >= doc.getPageCount()) continue;
    const page = doc.getPage(pageNum);
    const A = page.getRotation().angle;
    const R = opts.userRot ?? 0;
    const effAngle = (((Math.round(A) + R) % 360) + 360) % 360;
    page.setRotation(degrees(effAngle));
    const g = pageGeom(page);
    const c = dispToUser(g, (g.dispW * xPct) / 100, (g.dispH * yPct) / 100);
    drawRotated(page, seal, g, c.x, c.y, s, s, opts.opacity);
  }
  return await doc.save();
}

// ---- 用例：3 页，每页不同位置 ----

const src = "test-assets/test-doc.pdf";
const sealPng = readFileSync("test-assets/test-seal.png");
const cases = [
  { pageNum: 0, xPct: 70, yPct: 80 },
  { pageNum: 1, xPct: 30, yPct: 30 },
  { pageNum: 2, xPct: 85, yPct: 55 },
];

const out = await stampNormal(readFileSync(src), sealPng, {
  pages: cases,
  opacity: 0.7,
  sealScale: 1,
  userRot: 0,
});
writeFileSync("test-assets/out-perpage.pdf", out);

console.log("已导出 test-assets/out-perpage.pdf，逐页期望位置：");
for (const c of cases) {
  console.log(`  第${c.pageNum + 1}页 X=${c.xPct}% Y=${c.yPct}%`);
}
