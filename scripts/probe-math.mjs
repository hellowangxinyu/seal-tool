// 单点数学验证：给定显示空间中心点，求「印章图像正立」时在用户空间的放置参数。
// 原理：显示空间是 用户空间 经 R(rot) 顺时针旋转得到的。
//       若希望印章在【显示空间】里正立，则它在用户空间里必须是 R(-rot) 逆时针转过的。
//       pdf-lib 的 rotate 为逆时针，故 rotate 应取 (360 - rot) % 360。
import { PDFDocument, degrees, StandardFonts, rgb } from "pdf-lib";
import { writeFileSync } from "node:fs";

const MM_PER_IN = 25.4;
const SEAL_PT = (42 / MM_PER_IN) * 72;

// 造一个 /Rotate 270 的测试页，中央放参照物
const doc = await PDFDocument.create();
const page = doc.addPage([841.89, 595.28]); // 横 MediaBox
page.setRotation(degrees(270)); // 显示为竖版

const font = await doc.embedFont(StandardFonts.HelveticaBold);
// 在用户空间画箭头指向 +x，便于判断方向
page.drawText("USER +X ->", { x: 60, y: 300, size: 28, font, color: rgb(0, 0, 0.8) });
page.drawLine({ start: { x: 60, y: 280 }, end: { x: 300, y: 280 }, thickness: 4, color: rgb(0, 0.6, 0) });

// 一个不对称标记（左上角有小缺口）用于识别旋转
const mark = await doc.embedPng(await makeMarkPng());
page.drawImage(mark, { x: 100, y: 400, width: 80, height: 80 });

writeFileSync("test-assets/probe-rot270.pdf", await doc.save());
console.log("probe page written");

async function makeMarkPng() {
  // 用 pdf-lib 造 PNG 不方便，这里写死一个 8x8 的简单 PNG（上红下蓝，左侧加绿条）
  const { createCanvas } = await import("node:canvas").catch(() => ({ createCanvas: null }));
  // 回退：直接生成一个 2x2 像素的 PNG 手工编码太麻烦，改用现成测试章
  const { readFileSync } = await import("node:fs");
  return readFileSync("test-assets/test-seal.png");
}
