/**
 * PDF 盖章（pdf-lib）。
 *
 * 坐标系说明（修错位的关键）：
 * 预览用 pdf.js，显示的是「CropBox + /Rotate 旋转后」的视口；
 * 导出落章必须把显示坐标映射回 PDF 用户空间：
 *   1) 以 CropBox 为基准并叠加其原点偏移（扫描件常见非零原点）
 *   2) 处理 /Rotate 90/180/270（扫描件常见），印章随页面旋转保持正向
 *   3) 每页单独计算几何（混合纸张尺寸文档）
 * pdf-lib 与 pdf.js 均按需动态加载。
 */

import type { PDFImage, PDFPage } from "pdf-lib";

const MM_PER_IN = 25.4;
export const SEAL_DIAMETER_PT = (42 / MM_PER_IN) * 72;

let pdfLib: typeof import("pdf-lib") | null = null;
async function loadPdfLib() {
  if (!pdfLib) pdfLib = await import("pdf-lib");
  return pdfLib;
}

/* ---------- 页面几何：显示空间 <-> PDF 用户空间 ---------- */

type Rot = 0 | 90 | 180 | 270;

/**
 * 预览转正后的用户旋转（0/90/180/270）。
 * 手动旋转 R 在显示空间中等效于 pdf.js 自动旋转 A' = (A - R) mod 360，
 * 导出时用等效旋转做坐标映射，印章随页面转 R 保持正向。
 */
type UserRot = 0 | 90 | 180 | 270;

interface PageGeom {
  rot: Rot;
  /** CropBox 原点与尺寸（未旋转的用户空间） */
  ux0: number;
  uy0: number;
  uw: number;
  uh: number;
  /** 显示尺寸（应用 /Rotate 后，与 pdf.js 视口一致） */
  dispW: number;
  dispH: number;
}

function pageGeom(page: PDFPage): PageGeom {
  return pageGeomWithRot(page, null);
}

/** 用指定旋转角计算几何（null 用页面自身 /Rotate）；R 为手动转正角 */
function pageGeomWithRot(page: PDFPage, overrideRot: Rot | null): PageGeom {
  const b = page.getCropBox();
  let angle = ((Math.round(page.getRotation().angle) % 360) + 360) % 360;
  if (overrideRot !== null) angle = overrideRot;
  const rot = (angle === 90 ? 90 : angle === 180 ? 180 : angle === 270 ? 270 : 0) as Rot;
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

/** 把页面 /Rotate 设为指定角（不还原，导出页面保持转正，与预览所见一致） */
function setRotation(page: PDFPage, angle: number) {
  page.setRotation(pdfLib!.degrees(angle));
}

/** 显示坐标（CropBox 左上为原点、y 向下）-> 用户空间点 */
function dispToUser(g: PageGeom, dx: number, dy: number): { x: number; y: number } {
  let xu: number;
  let yu: number;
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
      break;
  }
  return { x: g.ux0 + xu, y: g.uy0 + yu };
}

/**
 * 在用户空间点 (cx,cy) 绘制印章；bw/bh 为显示空间尺寸。
 * pdf-lib 的 rotate 绕锚点(x,y)逆时针旋转，锚点按旋转角换算，
 * 使旋转后的包围盒中心正好落在 (cx,cy)。
 *
 * 注意：rotate 必须等于页面的 /Rotate（g.rot），这样印章才会被阅读器
 * 随页面一起转回来，在屏幕上保持正立。若改成 (360-rot) 补偿，章会倒置 180°。
 */
function drawRotated(
  page: PDFPage,
  img: PDFImage,
  g: PageGeom,
  cx: number,
  cy: number,
  bw: number,
  bh: number,
  opacity: number,
) {
  const swap = g.rot === 90 || g.rot === 270;
  const w = swap ? bh : bw; // 图像本地尺寸（旋转前）
  const h = swap ? bw : bh;
  let x: number;
  let y: number;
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
  page.drawImage(img, {
    x,
    y,
    width: w,
    height: h,
    opacity,
    rotate: pdfLib!.degrees(g.rot),
  });
}

/* ---------- 普通章 ---------- */

/** 单页落章参数：每页位置独立，多页合同可逐页微调 */
export interface NormalPagePlacement {
  /** 页码（0 起始） */
  pageNum: number;
  /** 章心横向位置（占页面显示宽度百分比） */
  xPct: number;
  /** 章心纵向位置（占页面显示高度百分比） */
  yPct: number;
}

export interface NormalStampOptions {
  /** 逐页落章参数（同一页重复出现时以最后一次为准） */
  pages: NormalPagePlacement[];
  opacity: number;
  sealScale: number;
  /** 预览手动转正的角度（0/90/180/270），默认 0 */
  userRot?: UserRot;
}

export async function stampNormal(
  pdfBytes: Uint8Array,
  sealPng: Uint8Array,
  opts: NormalStampOptions,
): Promise<Uint8Array> {
  const { PDFDocument } = await loadPdfLib();
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const seal = await doc.embedPng(sealPng);

  const s = SEAL_DIAMETER_PT * opts.sealScale;
  for (const placement of opts.pages) {
    const { pageNum, xPct, yPct } = placement;
    if (pageNum < 0 || pageNum >= doc.getPageCount()) continue;
    const page = doc.getPage(pageNum);
    const A = page.getRotation().angle;
    const R = opts.userRot ?? 0;
    // 预览按 +R 转正重绘；导出也把页面 /Rotate 永久设为 A+R（不还原），
    // 页面本身转正与预览一致，用标准自动旋转公式（rot=A+R）落章即对齐。
    // 代价：导出 PDF 页面方向被转正（对“转正预览后盖章”的场景是合理的）。
    const effAngle = (((Math.round(A) + R) % 360) + 360) % 360;
    setRotation(page, effAngle);
    const g = pageGeom(page);
    // 百分比按该页自身显示尺寸换算，混合纸张尺寸的文档也不会串位
    const c = dispToUser(g, (g.dispW * xPct) / 100, (g.dispH * yPct) / 100);
    drawRotated(page, seal, g, c.x, c.y, s, s, opts.opacity);
  }

  return await doc.save();
}

/* ---------- 骑缝章 ---------- */

export interface QifengStampOptions {
  yPct: number;
  opacity: number;
  sealScale: number;
  /** 每页向下瀑布偏移量（毫米） */
  waterfallOffsetMm: number;
  /** 预览手动转正的角度（0/90/180/270），默认 0 */
  userRot?: UserRot;
}

export async function stampQifeng(
  pdfBytes: Uint8Array,
  leftHalfPng: Uint8Array,
  rightHalfPng: Uint8Array,
  opts: QifengStampOptions,
): Promise<Uint8Array> {
  const { PDFDocument } = await loadPdfLib();
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const left = await doc.embedPng(leftHalfPng);
  const right = await doc.embedPng(rightHalfPng);

  const total = doc.getPageCount();
  const scale = opts.sealScale;
  const diameter = SEAL_DIAMETER_PT * scale;
  const halfRealPt = diameter / 2 + (8 / 300) * 72 * scale;
  const waterfallPt = (opts.waterfallOffsetMm / MM_PER_IN) * 72;

  for (let i = 0; i < total - 1; i++) {
    const pA = doc.getPage(i);
    const pB = doc.getPage(i + 1);
    const RA = pA.getRotation().angle;
    const RB = pB.getRotation().angle;
    const R = opts.userRot ?? 0;
    const effA = ((((Math.round(RA) + R) % 360) + 360) % 360) as Rot;
    const effB = ((((Math.round(RB) + R) % 360) + 360) % 360) as Rot;
    setRotation(pA, effA);
    setRotation(pB, effB);

    const gA = pageGeom(pA);
    const gB = pageGeom(pB);

    // 基准 y 用绝对页号计算：base = yPct*dispH + i*waterfall，与起始页无关
    let baseY = (gA.dispH * opts.yPct) / 100 + i * waterfallPt;
    baseY = Math.min(baseY, gA.dispH - diameter / 2);
    baseY = Math.max(diameter / 2, baseY);

    // 第 i 页右缘：右半章
    const rc = dispToUser(gA, gA.dispW - halfRealPt * 0.3, baseY);
    drawRotated(pA, right, gA, rc.x, rc.y, halfRealPt * 2, diameter, opts.opacity);

    // 第 i+1 页左缘：左半章（同一显示 y，按该页钳制）
    let leftY = Math.min(baseY, gB.dispH - diameter / 2);
    leftY = Math.max(diameter / 2, leftY);
    const lc = dispToUser(gB, halfRealPt * 0.3, leftY);
    drawRotated(pB, left, gB, lc.x, lc.y, halfRealPt * 2, diameter, opts.opacity);
  }

  return await doc.save();
}

/** 读取 PDF 页数与第 0 页显示尺寸（pt），供预览换算 */
export async function getPdfInfo(bytes: Uint8Array): Promise<{ pages: number; widthPt: number; heightPt: number }> {
  const { PDFDocument } = await loadPdfLib();
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const g = pageGeom(doc.getPage(0));
  return { pages: doc.getPageCount(), widthPt: g.dispW, heightPt: g.dispH };
}
