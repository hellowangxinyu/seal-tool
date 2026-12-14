/**
 * 文件格式转换：图片 -> PDF（pdf-lib，页面尺寸 = 图片尺寸 @300dpi，与旧版 PIL 行为一致）。
 * Word -> PDF 走 Rust 命令（backend.convertWordToPdf）。
 */

/**
 * 读 JPEG 的 EXIF Orientation（1~8），读不到返回 1。
 *
 * 为什么必须自己处理：pdf-lib 的 embedJpg 走 DCTDecode 把原始字节塞进 PDF，
 * 而 PDF 规范不认 EXIF；浏览器解码（createImageBitmap）却会自动按 EXIF 转正。
 * 两边不一致时，按转正后的宽高建的页 + 未转正的像素 = 图片被拉伸/横躺。
 */
function jpegExifOrientation(bytes: Uint8Array): number {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1; // 非 JPEG
  let i = 2;
  while (i + 4 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = bytes[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break; // 进入图像数据，EXIF 只可能在之前
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (len < 2) break;
    // APP1 + "Exif\0\0"
    if (
      marker === 0xe1 &&
      i + 10 <= bytes.length &&
      bytes[i + 4] === 0x45 && // E
      bytes[i + 5] === 0x78 && // x
      bytes[i + 6] === 0x69 && // i
      bytes[i + 7] === 0x66 && // f
      bytes[i + 8] === 0x00 &&
      bytes[i + 9] === 0x00
    ) {
      const tiff = i + 10;
      if (tiff + 8 > bytes.length) return 1;
      const le = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49; // "II" = 小端
      const u16 = (o: number) => (le ? bytes[o] | (bytes[o + 1] << 8) : (bytes[o] << 8) | bytes[o + 1]);
      const u32 = (o: number) =>
        le
          ? (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0
          : ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
      const ifd0 = tiff + u32(tiff + 4);
      if (ifd0 + 2 > bytes.length) return 1;
      const count = u16(ifd0);
      for (let k = 0; k < count; k++) {
        const e = ifd0 + 2 + k * 12;
        if (e + 12 > bytes.length) break;
        if (u16(e) === 0x0112) {
          // Orientation 是 SHORT，值在条目偏移 +8 处
          const v = le ? bytes[e + 8] | (bytes[e + 9] << 8) : (bytes[e + 8] << 8) | bytes[e + 9];
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

/**
 * 超大图降采样上限（长边像素）。
 *
 * 手机直出 4032×3024，转正时 canvas 要同时持有原始位图 + 画布 + 编码缓冲，
 * 峰值能到几百 MB。本机是 32G 内存的笔记本，正常吃得下；但叠加浏览器其它页
 * 和系统缓存后，曾出现过整机卡死。长边 3000 对应 A4@300dpi 仍有富余
 * （A4 长边 = 297mm/25.4*300 ≈ 3508px，这里留一点余量按 3000 处理更稳）。
 */
const MAX_EDGE_PX = 3000;

/** 读 JPEG 的 SOF 段拿宽高（不解码像素），失败返回 null */
function jpegSize(bytes: Uint8Array): { w: number; h: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const m = bytes[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    if (m === 0xda || m === 0xd9) return null; // 已进入压缩数据
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (len < 2) return null;
    // SOF0/SOF1/SOF2/...（C0~C3, C5~C7, C9~CB, CD~CF），排除 C4(DHT)/C8(JPG)/CC(DAC)
    const isSof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
    if (isSof && i + 9 <= bytes.length) {
      const h = (bytes[i + 5] << 8) | bytes[i + 6];
      const w = (bytes[i + 7] << 8) | bytes[i + 8];
      return w > 0 && h > 0 ? { w, h } : null;
    }
    i += 2 + len;
  }
  return null;
}

/** 用 canvas 解码（会自动按 EXIF 转正）再编码成 JPEG，得到方向正确的位图 */
async function normalizeJpeg(bytes: Uint8Array, quality = 0.92): Promise<Uint8Array> {
  const bmp = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }));
  // createImageBitmap 已应用 EXIF，宽高即转正后的尺寸
  const scale = Math.min(1, MAX_EDGE_PX / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, w, h);
  bmp.close(); // 尽早释放原始位图，别等 GC
  return await new Promise<Uint8Array>((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) return reject(new Error("图片转正失败"));
        resolve(new Uint8Array(await blob.arrayBuffer()));
      },
      "image/jpeg",
      quality,
    );
  });
}

export async function imageToPdf(bytes: Uint8Array, ext: string): Promise<Uint8Array> {
  const { PDFDocument } = await import("pdf-lib");
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);

  let pngBytes: Uint8Array | null = null;
  let jpgBytes: Uint8Array | null = null;

  if (ext === "png") {
    pngBytes = bytes;
  } else if (ext === "jpg" || ext === "jpeg") {
    // 带 EXIF 旋转的 JPEG 必须先把像素转正再嵌入，否则与页面尺寸不一致 → 拉伸变形
    const orientation = jpegExifOrientation(bytes);
    if (orientation !== 1) {
      jpgBytes = await normalizeJpeg(bytes);
    } else {
      jpgBytes = bytes;
    }
  } else {
    // bmp 等浏览器可解码格式：经 canvas 统一转 PNG（同样限制长边，避免大图吃掉内存）
    const bmp = await createImageBitmap(new Blob([copy]));
    const scale = Math.min(1, MAX_EDGE_PX / Math.max(bmp.width, bmp.height));
    const cw = Math.max(1, Math.round(bmp.width * scale));
    const ch = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, cw, ch);
    bmp.close();
    pngBytes = await new Promise<Uint8Array>((resolve, reject) => {
      canvas.toBlob(async (blob) => {
        if (!blob) return reject(new Error("图片转换失败"));
        resolve(new Uint8Array(await blob.arrayBuffer()));
      }, "image/png");
    });
  }

  // 尺寸按「最终要嵌入的那份位图」取，保证页面比例与像素一致。
  // 这里只读 JPEG 的 SOF 头拿宽高，不再 createImageBitmap 整张解码一遍——
  // 大图二次解码是又一波几百 MB 的峰值，只为拿两个整数不值得。
  let finalW = 0;
  let finalH = 0;
  if (pngBytes) {
    // PNG：IHDR 固定在第 16~24 字节（大端）
    if (pngBytes.length >= 24) {
      finalW = (pngBytes[16] << 24) | (pngBytes[17] << 16) | (pngBytes[18] << 8) | pngBytes[19];
      finalH = (pngBytes[20] << 24) | (pngBytes[21] << 16) | (pngBytes[22] << 8) | pngBytes[23];
    }
  } else {
    const sz = jpegSize(jpgBytes!);
    if (sz) {
      finalW = sz.w;
      finalH = sz.h;
    }
  }
  if (!finalW || !finalH) {
    // 兜底：解析失败才退回解码
    const bmp = await createImageBitmap(new Blob([new Uint8Array(pngBytes ?? jpgBytes!)]));
    finalW = bmp.width;
    finalH = bmp.height;
    bmp.close();
  }
  const wPt = (finalW / 300) * 72;
  const hPt = (finalH / 300) * 72;

  const doc = await PDFDocument.create();
  const page = doc.addPage([wPt, hPt]);
  const img = pngBytes ? await doc.embedPng(pngBytes) : await doc.embedJpg(jpgBytes!);
  page.drawImage(img, { x: 0, y: 0, width: wPt, height: hPt });
  return await doc.save();
}
