// CDP 诊断：连接 WebView2 远程调试端口，检查应用 canvas 状态并独立复现 pdf.js 渲染
import { readFileSync } from "node:fs";

const PORT = 9223;
const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const page = list.find((t) => t.type === "page");
if (!page) throw new Error("no page target");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let id = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
};
function send(method, params = {}) {
  return new Promise((res) => {
    const mid = ++id;
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  return r.result?.exceptionDetails ?? r.result?.result?.value;
}

// 应用内 canvas 现状
const canvasState = await evaluate(`(() => {
  const c = document.querySelector('.page-canvas');
  if (!c) return { found: false };
  const ctx = c.getContext('2d');
  let nonWhite = -1;
  try {
    const d = ctx.getImageData(0, 0, Math.min(c.width, 400), Math.min(c.height, 400)).data;
    nonWhite = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] !== 0) nonWhite++;
  } catch (e) { nonWhite = 'ERR:' + e.message; }
  return {
    found: true,
    width: c.width, height: c.height,
    cssW: c.style.width, cssH: c.style.height,
    display: getComputedStyle(c).display,
    nonZeroAlphaPixels: nonWhite,
  };
})()`);
console.log("== canvas state ==", JSON.stringify(canvasState, null, 2));

// 资源清单（找 pdf worker 与 chunk）
const urls = await evaluate(`performance.getEntriesByType('resource').map(e => e.name).filter(u => u.includes('assets/'))`);
console.log("== asset urls ==", JSON.stringify(urls, null, 2));

// 独立复现：pdf.js 加载 2KB 测试 PDF 并渲染采样（直接用 dist 里的固定 chunk 名）
const pdfB64 = readFileSync(new URL("../test-assets/test-doc.pdf", import.meta.url)).toString("base64");
const renderTest = await evaluate(`(async () => {
  const workerUrl = 'http://tauri.localhost/assets/pdf.worker.min-yatZIOMy.mjs';
  const pdfjsUrl = 'http://tauri.localhost/assets/pdf-C-olXVQ4.js';
  const pdfjs = await import(pdfjsUrl);
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const bin = atob("${pdfB64}");
  const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  const doc = await pdfjs.getDocument({ data }).promise;
  const pg = await doc.getPage(1);
  const canvas = document.createElement('canvas');
  const vp = pg.getViewport({ scale: 1.5 });
  canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
  await pg.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  const ctx = canvas.getContext('2d');
  const px = ctx.getImageData(Math.round(vp.width/2), Math.round(vp.height/2), 1, 1).data;
  let dark = 0;
  const all = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 0; i < all.length; i += 4) {
    if (all[i] < 200 && all[i+3] > 0) dark++;
  }
  return { ok: true, workerUrl, canvasW: canvas.width, darkPixels: dark, centerPixel: Array.from(px) };
})().catch(e => ({ ok: false, stage: 'run', err: String(e), stack: e && e.stack }))`);
console.log("== standalone render test ==", JSON.stringify(renderTest, null, 2));

ws.close();
