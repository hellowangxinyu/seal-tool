// 精确解析：找出版面中新加的印章 XObject，读取它的完整 CM 矩阵（含 CTM 链），
// 直接算出印章在【页面用户空间】被旋转的角度，再折算成【显示空间】的角度。
import { readFileSync } from "node:fs";

const path = process.argv[2] ?? "test-assets/ab-plus.pdf";
const buf = readFileSync(path);

// 用 pdf-lib 拿到页面内容流原始字节
const { PDFDocument, PDFRawStream, PDFArray } = await import("pdf-lib");
const doc = await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false });

for (let i = 0; i < doc.getPageCount(); i++) {
  const page = doc.getPage(i);
  const rot = page.getRotation().angle;
  const mb = page.getMediaBox();
  const contents = page.node.Contents();
  const refs = [];
  if (contents instanceof PDFArray) {
    for (let k = 0; k < contents.size(); k++) refs.push(contents.get(k));
  } else refs.push(contents);

  let text = "";
  for (const ref of refs) {
    const s = doc.context.lookup(ref);
    if (s instanceof PDFRawStream) {
      text += Buffer.from(s.getContents()).toString("latin1") + "\n";
    }
  }

  // 逐行解析，维护 cm 栈与 q/Q
  const tokens = text.split(/\s+/).filter(Boolean);
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  let nums = [];
  const draws = [];

  const mul = (m1, m2) => [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];

  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t];
    if (tok === "q") { stack.push([...ctm]); continue; }
    if (tok === "Q") { ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0]; continue; }
    if (tok === "cm" && nums.length >= 6) {
      const m = nums.slice(-6).map(Number);
      ctm = mul(m, ctm);
      nums = [];
      continue;
    }
    if (tok === "Do") {
      // 上一个 token 是名字
      const name = tokens[t - 1];
      draws.push({ name, ctm: [...ctm] });
      nums = [];
      continue;
    }
    if (!Number.isNaN(Number(tok))) nums.push(tok);
    else nums = [];
  }

  if (i === 1) {
    console.log(`第${i + 1}页 /Rotate=${rot} MediaBox=${mb.width.toFixed(1)}x${mb.height.toFixed(1)}`);
    for (const d of draws) {
      const m = d.ctm;
      // 线性部分角度（图像本地 +x 轴在用户空间的朝向）
      const ang = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
      // 显示空间角度 = 用户空间角度 - /Rotate（因为显示是顺时针转 rot）
      const dispAng = ((ang - rot) % 360 + 360) % 360;
      console.log(
        `  ${d.name}: ctm=[${m.map((v) => v.toFixed(2)).join(", ")}] 用户空间角=${ang.toFixed(1)}° 显示空间角=${dispAng.toFixed(1)}° 缩放=${Math.hypot(m[0], m[1]).toFixed(2)}`,
      );
    }
  }
}
