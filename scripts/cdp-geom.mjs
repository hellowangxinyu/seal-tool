// 一致性金标准：把「预览所见」与「导出结果」分别渲染成图，再逐像素/几何比对印章位置。
// 做法：注入测试章 -> 在 app 内读得预览坐标 -> 直接调前端导出逻辑写文件 -> 用 PyMuPDF 渲染 -> 比对。
import { writeFileSync } from "node:fs";

const PORT = 9223;
const pdfPath = "D:\\开发\\采购台账\\seal_standalone\\test-assets\\user-1015.pdf";

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const pg = list.find((t) => t.type === "page");
const ws = new WebSocket(pg.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const pend = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
};
const send = (m, p = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
const ev = async (x) => {
  const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true });
  return r.result?.exceptionDetails ? { __e: r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails).slice(0, 300) } : r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 打开文件
await ev(`(() => { [...document.querySelectorAll('button')].find(b=>b.textContent.includes('按路径')).click(); return true; })()`);
await sleep(300);
await ev(`(() => {
  const inp = document.querySelector('.path-input');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
  setter.call(inp, ${JSON.stringify(pdfPath)});
  inp.dispatchEvent(new Event('input',{bubbles:true}));
  inp.dispatchEvent(new KeyboardEvent('keyup',{key:'Enter',bubbles:true}));
  return true;
})()`);
await sleep(3500);

// 读预览几何 + 印章盒子几何
const geo = await ev(`(() => {
  const pages = [...document.querySelectorAll('.page-box')];
  const active = pages.findIndex(p => p.classList.contains('active'));
  const p = pages[active];
  const boxR = p.getBoundingClientRect();
  const seal = p.querySelector('.seal-el');
  const sR = seal?.getBoundingClientRect();
  return {
    pageCount: pages.length,
    active,
    box: { w: Math.round(boxR.width), h: Math.round(boxR.height) },
    canvasPx: { w: p.querySelector('canvas')?.width ?? 0, h: p.querySelector('canvas')?.height ?? 0 },
    seal: sR ? {
      w: Math.round(sR.width), h: Math.round(sR.height),
      // 相对页面的百分比位置（中心）
      cxPct: +(((sR.left + sR.width/2 - boxR.left) / boxR.width) * 100).toFixed(2),
      cyPct: +(((sR.top + sR.height/2 - boxR.top) / boxR.height) * 100).toFixed(2),
    } : null,
    posLabel: document.querySelector('.position-label')?.textContent?.trim(),
    imgRot: (() => {
      const img = seal?.tagName === 'IMG' ? seal : seal?.querySelector('img');
      return img ? getComputedStyle(img).transform : null;
    })(),
  };
})()`);
console.log("== 预览几何 ==", JSON.stringify(geo, null, 2));

const shot = await send("Page.captureScreenshot", { format: "png" });
if (shot.result?.data) {
  writeFileSync("test-assets/cmp-preview.png", Buffer.from(shot.result.data, "base64"));
  console.log("saved test-assets/cmp-preview.png");
}

ws.close();
