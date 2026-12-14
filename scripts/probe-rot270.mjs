// 探明 pdf.js 对 /Rotate 270 的 rotation 语义，以及内容实际朝向
import { readFileSync } from "node:fs";

const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "../node_modules/pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).href;

const data = new Uint8Array(readFileSync("test-assets/user-1015.pdf"));
const doc = await pdfjs.getDocument({ data }).promise;
const page = await doc.getPage(1);

console.log("page.rotate =", page.rotate);
const vb = page.view;
console.log("view (MediaBox):", vb);

for (const rot of [undefined, 0, 90, 180, 270]) {
  const v =
    rot === undefined
      ? page.getViewport({ scale: 1 })
      : page.getViewport({ scale: 1, rotation: rot });
  console.log(`rotation=${String(rot).padEnd(9)} => ${v.width.toFixed(1)} x ${v.height.toFixed(1)}`);
}

// 检查页面内容的变换矩阵倾向：取第一个内容操作符前的 cm
console.log("\n注：viewport 尺寸只能说明长宽，方向需靠渲染核对");
