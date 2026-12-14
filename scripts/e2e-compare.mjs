// 端到端一致性验证：把应用内 canvas 渲染出的页面，与导出 PDF 用 MuPDF 渲染出的页面
// 缩放到同尺寸后做像素比对，确认「预览所见 = 导出所得」。
import { writeFileSync, readFileSync } from "node:fs";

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
  return r.result?.exceptionDetails ? { __e: r.result.exceptionDetails.exception?.description } : r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) 当前页 canvas 导出为 dataURL
const info = await ev(`(async () => {
  const pages = [...document.querySelectorAll('.page-box')];
  const active = pages.findIndex(p => p.classList.contains('active'));
  const c = pages[active]?.querySelector('canvas');
  if (!c) return { err: 'no canvas' };
  return {
    active,
    pageCount: pages.length,
    w: c.width,
    h: c.height,
    dataUrl: c.toDataURL('image/png'),
  };
})()`);
if (info.err) { console.log("canvas 获取失败:", info); ws.close(); process.exit(1); }

const b64 = info.dataUrl.split(",")[1];
writeFileSync("test-assets/preview-canvas.png", Buffer.from(b64, "base64"));
console.log(`预览 canvas: 第${info.active + 1}/${info.pageCount}页, ${info.w}x${info.h} px`);
ws.close();
