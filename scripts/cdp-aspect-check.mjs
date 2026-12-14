// 横向页面变形诊断：载入 PDF，比较「页面盒宽高比」与「canvas 固有像素宽高比」
// 若两者明显不一致，说明 canvas 被 CSS 拉伸 -> 画面变形。
import { writeFileSync } from "node:fs";

const PORT = 9223;
const target = process.argv[2] ?? "D:\\开发\\采购台账\\seal_standalone\\test-assets\\test-landscape.pdf";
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

// 打开文件
await ev(`(() => { [...document.querySelectorAll('button')].find(b=>b.textContent.includes('按路径')).click(); return true; })()`);
await sleep(300);
await ev(`(() => {
  const inp = document.querySelector('.path-input');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
  setter.call(inp, ${JSON.stringify(target)});
  inp.dispatchEvent(new Event('input',{bubbles:true}));
  inp.dispatchEvent(new KeyboardEvent('keyup',{key:'Enter',bubbles:true}));
  return true;
})()`);
await sleep(3200);

const report = await ev(`(() => {
  const ps = [...document.querySelectorAll('.page-box')];
  return {
    pageCount: ps.length,
    pages: ps.map((p, i) => {
      const r = p.getBoundingClientRect();
      const c = p.querySelector('canvas');
      const cw = c?.width ?? 0;
      const ch = c?.height ?? 0;
      return {
        i,
        boxW: Math.round(r.width),
        boxH: Math.round(r.height),
        boxRatio: +(r.width / r.height).toFixed(3),
        canvasPxW: cw,
        canvasPxH: ch,
        canvasRatio: ch ? +(cw / ch).toFixed(3) : 0,
        ratioDiff: ch ? +Math.abs(r.width / r.height - cw / ch).toFixed(3) : 0,
      };
    }),
  };
})()`);
console.log(JSON.stringify(report, null, 2));

for (const p of report.pages ?? []) {
  const distorted = p.ratioDiff > 0.02;
  console.log(
    `${distorted ? "FAIL 变形" : "PASS 无变形"}  第${p.i + 1}页 盒子=${p.boxW}x${p.boxH}(比例${p.boxRatio}) canvas=${p.canvasPxW}x${p.canvasPxH}(比例${p.canvasRatio}) 差值=${p.ratioDiff}`,
  );
}

const shot = await send("Page.captureScreenshot", { format: "png" });
if (shot.result?.data) {
  const name = process.argv[3] ?? "landscape-check";
  writeFileSync(`test-assets/${name}.png`, Buffer.from(shot.result.data, "base64"));
  console.log(`截图: test-assets/${name}.png`);
}
ws.close();
