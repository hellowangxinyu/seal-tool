// 在运行中的应用里直接导入 pdf.js，把 /Rotate 270 的页按 4 个 rotation 各渲染一次，
// 输出到 canvas 并截图对比，确定哪个角度是"正立"的。
import { writeFileSync } from "node:fs";

const PORT = 9223;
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
  return r.result?.exceptionDetails ? { __e: r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails) } : r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 用 dist 里真实存在的 pdf chunk
const pdfJsPath = "/assets/pdf-C-olXVQ4.js";
const workerPath = "/assets/pdf.worker.min-yatZIOMy.mjs";

const setup = await ev(`(async () => {
  window.__pdfjs = window.__pdfjs || await import(${JSON.stringify(pdfJsPath)});
  window.__pdfjs.GlobalWorkerOptions.workerSrc = ${JSON.stringify(workerPath)};
  return { ok: true, hasGetDocument: typeof window.__pdfjs.getDocument === 'function' };
})()`);
console.log("pdfjs import:", JSON.stringify(setup));

// 读取测试 PDF（让应用后端读取，保证二进制完整）
const b64 = await ev(`(async () => {
  // 直接 fetch 应用的本地文件不可行；改用 <input type=file> 不行。
  // 这里复用应用已经加载过的文档：从 DOM 拿不到，改为重新 fetch 一个内置资源不可行。
  return null;
})()`);
console.log("skip backend read:", b64);

// 改为：用 dataURL 方式从 node 侧注入 base64
import { readFileSync } from "node:fs";
const pdfB64 = readFileSync("test-assets/user-1015.pdf").toString("base64");
console.log("pdf base64 length:", pdfB64.length);

const result = await ev(`(async () => {
  const bin = atob(${JSON.stringify(pdfB64)});
  const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  const lib = window.__pdfjs;
  const doc = await lib.getDocument({ data }).promise;
  const page = await doc.getPage(1);

  const out = {};
  // 清掉旧对比容器
  let host = document.getElementById('__rotcmp');
  if (host) host.remove();
  host = document.createElement('div');
  host.id = '__rotcmp';
  host.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#fff;display:flex;gap:8px;padding:8px';
  document.body.appendChild(host);

  for (const rot of [0, 90, 180, 270]) {
    const c = document.createElement('canvas');
    const dpr = 1;
    const vp1 = page.getViewport({ scale: 1, rotation: rot });
    const scale = 220 / Math.max(vp1.width, vp1.height);
    const vp = page.getViewport({ scale, rotation: rot });
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    c.style.cssText = 'border:2px solid #333';
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    const wrap = document.createElement('div');
    wrap.style.cssText = 'text-align:center;font:12px sans-serif';
    wrap.appendChild(c);
    const lab = document.createElement('div');
    lab.textContent = 'rotation=' + rot + ' (' + c.width + 'x' + c.height + ')';
    wrap.appendChild(lab);
    host.appendChild(wrap);
    out[rot] = { w: c.width, h: c.height };
  }
  return { ok: true, sizes: out, pageRotate: page.rotate, view: page.view };
})()`);
console.log("render result:", JSON.stringify(result, null, 2));

await sleep(800);
const shot = await send("Page.captureScreenshot", { format: "png" });
if (shot.result?.data) {
  writeFileSync("test-assets/rotation-compare.png", Buffer.from(shot.result.data, "base64"));
  console.log("saved test-assets/rotation-compare.png");
}
ws.close();
