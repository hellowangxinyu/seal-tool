// A/B 对照：同一真人文件，比较「rotate=g.rot」与「rotate=-g.rot」两种落章补偿
import { readFileSync, writeFileSync } from "node:fs";
import { PDFDocument, degrees } from "pdf-lib";

const MM_PER_IN = 25.4;
const SEAL_PT = (42 / MM_PER_IN) * 72;

function geom(page, overrideRot) {
  const b = page.getCropBox();
  let angle = ((Math.round(page.getRotation().angle) % 360) + 360) % 360;
  if (overrideRot !== null) angle = overrideRot;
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

// variant: 'plus' => rotate=g.rot （现有实现）; 'minus' => rotate=-g.rot（补偿）
function drawSeal(page, img, g, cx, cy, size, opacity, variant) {
  const rot = variant === "plus" ? g.rot : (360 - g.rot) % 360;
  const swap = g.rot === 90 || g.rot === 270;
  // 图像本地尺寸：若旋转 ±90，宽高需互换
  const w = swap ? size : size;
  const h = swap ? size : size;
  // 锚点：pdf-lib 绕 (x,y) 逆时针旋转
  // 令旋转后中心落在 (cx,cy)
  const rad = (rot * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  // 旋转后，图像中心相对锚点的偏移 = (c*w/2 - s*h/2, s*w/2 + c*h/2)
  const offX = c * (w / 2) - s * (h / 2);
  const offY = s * (w / 2) + c * (h / 2);
  const x = cx - offX;
  const y = cy - offY;
  page.drawImage(img, { x, y, width: w, height: h, opacity, rotate: degrees(rot) });
}

const srcPath = process.argv[2] ?? "test-assets/user-1015.pdf";
const src = readFileSync(srcPath);
const sealPng = readFileSync("test-assets/test-seal.png");

for (const variant of ["plus", "minus"]) {
  const doc = await PDFDocument.load(src, { ignoreEncryption: true });
  const img = await doc.embedPng(sealPng);
  for (let i = 0; i < doc.getPageCount(); i++) {
    const page = doc.getPage(i);
    const g = geom(page, null);
    const c = dispToUser(g, (g.dispW * 0.7), (g.dispH * 0.8));
    drawSeal(page, img, g, c.x, c.y, SEAL_PT, 0.75, variant);
  }
  const out = `test-assets/ab-${variant}.pdf`;
  writeFileSync(out, await doc.save());
  console.log("written", out);
}
