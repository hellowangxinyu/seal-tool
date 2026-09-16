/**
 * 文件格式转换：图片 -> PDF（pdf-lib，页面尺寸 = 图片尺寸 @300dpi，与旧版 PIL 行为一致）。
 * Word -> PDF 走 Rust 命令（backend.convertWordToPdf）。
 */

export async function imageToPdf(bytes: Uint8Array, ext: string): Promise<Uint8Array> {
  const { PDFDocument } = await import("pdf-lib");
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);

  let pngBytes: Uint8Array | null = null;
  let jpgBytes: Uint8Array | null = null;
  if (ext === "png") {
    pngBytes = bytes;
  } else if (ext === "jpg" || ext === "jpeg") {
    jpgBytes = bytes;
  } else {
    // bmp 等浏览器可解码格式：经 canvas 统一转 PNG
    const bmp = await createImageBitmap(new Blob([copy]));
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext("2d")!.drawImage(bmp, 0, 0);
    pngBytes = await new Promise<Uint8Array>((resolve, reject) => {
      canvas.toBlob(async (blob) => {
        if (!blob) return reject(new Error("图片转换失败"));
        resolve(new Uint8Array(await blob.arrayBuffer()));
      }, "image/png");
    });
  }

  // 重新取尺寸（统一走 createImageBitmap）
  const bmp = await createImageBitmap(new Blob([copy]));
  const wPt = (bmp.width / 300) * 72;
  const hPt = (bmp.height / 300) * 72;
  bmp.close();

  const doc = await PDFDocument.create();
  const page = doc.addPage([wPt, hPt]);
  const img = pngBytes ? await doc.embedPng(pngBytes) : await doc.embedJpg(jpgBytes!);
  page.drawImage(img, { x: 0, y: 0, width: wPt, height: hPt });
  return await doc.save();
}
