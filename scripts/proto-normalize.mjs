// 原型：验证 pdf-lib 能否「把 /Rotate 转正的同时把内容矩阵一并转正」
// 思路：用 page.setRotation(0) 归零，然后在内容流前插入一个 cm 变换把视觉转回来。
import { readFileSync, writeFileSync } from "node:fs";
import { PDFDocument, degrees } from "pdf-lib";

const src = readFileSync("test-assets/user-1015.pdf");
const doc = await PDFDocument.load(src, { ignoreEncryption: true });

for (let i = 0; i < doc.getPageCount(); i++) {
  const page = doc.getPage(i);
  const rot = ((Math.round(page.getRotation().angle) % 360) + 360) % 360;
  const mb = page.getMediaBox();
  console.log(`第${i + 1}页 /Rotate=${rot} MediaBox=${mb.width.toFixed(1)}x${mb.height.toFixed(1)}`);

  if (rot === 90 || rot === 270) {
    // 归零 /Rotate，交换 MediaBox（页面变宽）
    page.setRotation(degrees(0));
    page.setMediaBox(mb.x, mb.y, mb.height, mb.width);

    // 内容需要在用户空间里旋转 -rot 以保持视觉一致：
    // 视觉 = R(rot) * 内容；要让 视觉不变 且 /Rotate=0，需要 内容' = R(-rot) * 内容（含平移）
    const w = mb.width;   // 原宽（也是新页高）
    const h = mb.height;  // 原高（也是新页宽）
    // 对 /Rotate 270：内容需顺时针转 90 并平移
    let mat;
    if (rot === 90) {
      // 逆时针 90： (x,y) -> (y, w - x)  ... 具体见下方推导
      mat = [0, 1, -1, 0, w, 0];
    } else {
      // rot === 270：顺时针 90
      mat = [0, -1, 1, 0, 0, h];
    }
    page.pushOperators(
      // 用 pdf-lib 的底层操作符写入 cm
      ...[][0] ?? [],
    );
    console.log(`  -> 计划变换矩阵 ${JSON.stringify(mat)}（待实现）`);
  }
}
