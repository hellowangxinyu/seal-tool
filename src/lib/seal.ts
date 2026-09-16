/**
 * 印章生成：模板缩放 -> 随机做旧（旋转/噪声/磨损蚀点）-> 切出骑缝章左右半章。
 * 每个模板只生成一次，预览与导出共用同一张图，保证所见即所得。
 * （从旧版 Python seal_service.py 的 PIL 实现翻译而来，去掉了 numpy）
 */

export const SEAL_DIAMETER_MM = 42;
export const SEAL_DPI = 300;
/** 42mm @ 300dpi 下的印章边长（像素） */
export const SEAL_PX = Math.round((SEAL_DIAMETER_MM / 25.4) * SEAL_DPI);
/** 骑缝章左右半章的重叠像素 */
const QIFENG_OVERLAP_PX = 8;

export interface SealImages {
  full: Uint8Array;
  leftHalf: Uint8Array;
  rightHalf: Uint8Array;
  fullUrl: string;
}

/** 正态分布随机数（Box-Muller） */
function gauss(sigma: number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * sigma;
}

const clamp255 = (x: number) => (x < 0 ? 0 : x > 255 ? 255 : x | 0);

export async function decodeImage(bytes: Uint8Array): Promise<ImageBitmap> {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes); // createImageBitmap 可能会转移 Buffer，先复制
  return await createImageBitmap(new Blob([copy], { type: "image/png" }));
}

function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error("canvas 导出 PNG 失败"));
      blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)));
    }, "image/png");
  });
}

function cropToPngBytes(
  source: HTMLCanvasElement,
  x: number,
  y: number,
  w: number,
  h: number,
): Promise<Uint8Array> {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(source, x, y, w, h, 0, 0, w, h);
  return canvasToPngBytes(c);
}

/**
 * 按模板不透明区域的包围盒中心裁一个正方形，
 * 保证印章视觉中心与图片中心（拖拽锚点）重合。
 */
function centeredSourceRect(template: ImageBitmap): { sx: number; sy: number; s: number } {
  const probe = document.createElement("canvas");
  probe.width = template.width;
  probe.height = template.height;
  const pctx = probe.getContext("2d", { willReadFrequently: true })!;
  pctx.drawImage(template, 0, 0);
  const d = pctx.getImageData(0, 0, template.width, template.height).data;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < template.height; y++) {
    for (let x = 0; x < template.width; x++) {
      if (d[(y * template.width + x) * 4 + 3] > 40) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) {
    // 全透明模板：整图使用
    return { sx: 0, sy: 0, s: Math.min(template.width, template.height) };
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  let s = Math.min(
    template.width,
    template.height,
    Math.max(maxX - minX, maxY - minY) + 8,
  );
  let sx = Math.round(cx - s / 2);
  let sy = Math.round(cy - s / 2);
  sx = Math.max(0, Math.min(sx, template.width - s));
  sy = Math.max(0, Math.min(sy, template.height - s));
  return { sx, sy, s };
}

/**
 * 生成做旧印章。realism 与旧版一致：
 * - ±1.5° 随机旋转
 * - alpha 高斯噪声 sigma=8、RGB 颜色扰动 sigma=6（g/b 为 0.2 倍）
 * - 50~120 个磨损蚀点（每点最多 (2r+1)^2 像素减 alpha 20~60）
 * - 轻度平滑 + 锐化（等效 PIL SMOOTH + SHARPEN）
 */
export async function generateSealImages(template: ImageBitmap): Promise<SealImages> {
  const size = SEAL_PX;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;

  // 随机旋转 ±1.5°，模板先按内容居中裁剪再缩放到 size×size
  const { sx, sy, s: srcSize } = centeredSourceRect(template);
  const angle = ((Math.random() * 3 - 1.5) * Math.PI) / 180;
  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.rotate(angle);
  ctx.drawImage(template, sx, sy, srcSize, srcSize, -size / 2, -size / 2, size, size);
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, size, size);
  const d = imgData.data;

  // alpha 噪声 + 颜色扰动（只作用于非透明像素）
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] > 10) {
      const noise = gauss(8);
      const colorVar = gauss(6);
      d[i] = clamp255(d[i] + colorVar);
      d[i + 1] = clamp255(d[i + 1] + colorVar * 0.2);
      d[i + 2] = clamp255(d[i + 2] + colorVar * 0.2);
      d[i + 3] = clamp255(d[i + 3] + noise);
    }
  }

  // 磨损蚀点
  const dots = 50 + Math.floor(Math.random() * 71);
  for (let n = 0; n < dots; n++) {
    const sx = Math.floor(Math.random() * size);
    const sy = Math.floor(Math.random() * size);
    const sr = 1 + Math.floor(Math.random() * 4);
    if (d[(sy * size + sx) * 4 + 3] > 10) {
      for (let dy = -sr; dy <= sr; dy++) {
        const ny = sy + dy;
        if (ny < 0 || ny >= size) continue;
        for (let dx = -sr; dx <= sr; dx++) {
          const nx = sx + dx;
          if (nx < 0 || nx >= size) continue;
          const j = (ny * size + nx) * 4 + 3;
          d[j] = Math.max(0, d[j] - (20 + Math.floor(Math.random() * 41)));
        }
      }
    }
  }

  smoothThenSharpen(d, size);
  ctx.putImageData(imgData, 0, 0);

  const full = await canvasToPngBytes(canvas);
  // 骑缝章左右半章，中间留 8px 重叠
  const mid = size >> 1;
  const leftHalf = await cropToPngBytes(canvas, 0, 0, mid + QIFENG_OVERLAP_PX, size);
  const rightHalf = await cropToPngBytes(
    canvas,
    mid - QIFENG_OVERLAP_PX,
    0,
    size - (mid - QIFENG_OVERLAP_PX),
    size,
  );

  const fullBlob = new Blob([full], { type: "image/png" });
  return {
    full,
    leftHalf,
    rightHalf,
    fullUrl: URL.createObjectURL(fullBlob),
  };
}

/** 3x3 盒式平滑 + 轻度锐化（RGB 通道，不动 alpha），近似 PIL SMOOTH+SHARPEN */
function smoothThenSharpen(d: Uint8ClampedArray, size: number) {
  const px = size * size;
  const blur = new Float32Array(px * 3);
  const idx = (x: number, y: number) => y * size + x;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let ky = -1; ky <= 1; ky++) {
        const yy = Math.min(size - 1, Math.max(0, y + ky));
        for (let kx = -1; kx <= 1; kx++) {
          const xx = Math.min(size - 1, Math.max(0, x + kx));
          const w =
            (kx === 0 ? 2 : 1) * (ky === 0 ? 2 : 1); // [1,2,1;2,4,2;1,2,1]/16
          const p = idx(xx, yy) * 4;
          r += d[p] * w;
          g += d[p + 1] * w;
          b += d[p + 2] * w;
        }
      }
      const o = idx(x, y) * 3;
      blur[o] = r / 16;
      blur[o + 1] = g / 16;
      blur[o + 2] = b / 16;
    }
  }

  for (let i = 0; i < px; i++) {
    for (let c = 0; c < 3; c++) {
      const orig = d[i * 4 + c];
      const blurred = blur[i * 3 + c];
      d[i * 4 + c] = clamp255(orig + (orig - blurred) * 0.6);
    }
  }
}
