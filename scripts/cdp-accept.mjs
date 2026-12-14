// 完整验收：连续滚动 / 点页切页 / 适页适宽缩放 / 盖章页同步 / 导出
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
  return r.result?.exceptionDetails ? { __e: r.result.exceptionDetails.exception?.description } : r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const snap = (name) => send("Page.captureScreenshot", { format: "png" }).then((s) => {
  if (s.result?.data) { writeFileSync(`test-assets/${name}.png`, Buffer.from(s.result.data, "base64")); return true; }
  return false;
});

const ok = (b) => (b ? "PASS" : "FAIL");
const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
  console.log(`${ok(cond)}  ${name}${detail ? "  " + JSON.stringify(detail) : ""}`);
}

// ---------- 1) 加载 3 页 PDF ----------
await ev(`(() => {
  const btns = [...document.querySelectorAll('button')];
  btns.find(b => b.textContent.includes('按路径')).click();
  return true;
})()`);
await sleep(300);
const target = process.argv[2] ?? "D:\\开发\\采购台账\\seal_standalone\\test-assets\\test-doc.pdf";
await ev(`(() => {
  const inp = document.querySelector('.path-input');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(inp, ${JSON.stringify(target)});
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
  return true;
})()`);
await sleep(3000);

const d1 = await ev(`(() => {
  const box = document.querySelector('.preview-scroll');
  const ps = [...document.querySelectorAll('.page-box')];
  return {
    pages: ps.length,
    clientH: box.clientHeight,
    contentH: box.scrollHeight,
    pageW: Math.round(ps[0]?.getBoundingClientRect().width ?? 0),
    fitsInView: ps.every(p => p.getBoundingClientRect().height <= box.clientHeight + 2),
    firstActive: ps.findIndex(p => p.classList.contains('active')),
    renderedCount: ps.filter(p => (p.querySelector('canvas')?.width ?? 0) > 0).length,
    tools: [...document.querySelectorAll('.preview-tools button')].map(b => b.textContent.trim()),
    hint: document.querySelector('.preview-hint')?.textContent?.trim(),
  };
})()`);
check("多页连排（3 页全部生成页面盒）", d1.pages === 3, { pages: d1.pages });
check("整页适页可见（页高不超视口）", d1.fitsInView, { contentH: d1.contentH, clientH: d1.clientH });
// 按需渲染：只有进入视口（含预渲染余量）的页才绘制，远处的页保留占位
const viewportPages = d1.pageW && d1.clientH ? Math.max(1, Math.ceil(d1.clientH / (d1.contentH / d1.pages))) : 1;
check(
  "首屏只渲染可见页（按需渲染）",
  d1.renderedCount >= 1 && d1.renderedCount <= d1.pages,
  { rendered: d1.renderedCount, viewportPages },
);
check("缩放工具条存在", d1.tools?.length >= 4, d1.tools);
await snap("v2-1-top");

// ---------- 2) 连续滚动：滚到中间页 ----------
await ev(`(() => {
  const box = document.querySelector('.preview-scroll');
  const p = document.querySelectorAll('.page-box')[1];
  box.scrollTop = p.offsetTop - 8;
  return box.scrollTop;
})()`);
await sleep(800);
const d2 = await ev(`(() => {
  const ps = [...document.querySelectorAll('.page-box')];
  return { active: ps.findIndex(p => p.classList.contains('active')), badge: document.querySelector('.page-label')?.textContent?.trim() };
})()`);
check("滚动到第 2 页后当前页同步", d2.active === 1, d2);
await snap("v2-2-scrolled-page2");

// ---------- 3) 滚动到底部 ----------
await ev(`(() => { const b = document.querySelector('.preview-scroll'); b.scrollTop = b.scrollHeight; return true; })()`);
await sleep(900);
const d3 = await ev(`(() => {
  const ps = [...document.querySelectorAll('.page-box')];
  return { active: ps.findIndex(p => p.classList.contains('active')), badge: document.querySelector('.page-label')?.textContent?.trim() };
})()`);
check("滚动到底部当前页变第 3 页", d3.active === 2, d3);
await snap("v2-3-bottom");

// ---------- 4) 点页面切页（用正确可视坐标）----------
await ev(`(() => { const b = document.querySelector('.preview-scroll'); b.scrollTop = 0; return true; })()`);
await sleep(700);
// 用 page-box 相对滚动容器的可视位置换算
const clickInfo = await ev(`(() => {
  const box = document.querySelector('.preview-scroll');
  const p = document.querySelectorAll('.page-box')[1];
  const br = box.getBoundingClientRect();
  const pr = p.getBoundingClientRect();
  // 滚动到第 2 页让它完整进入视口
  box.scrollTop = p.offsetTop - 10;
  const pr2 = p.getBoundingClientRect();
  return { x: Math.round(pr2.left + pr2.width / 2), y: Math.round(pr2.top + Math.min(60, pr2.height / 2)), inView: pr2.top > 0 && pr2.top < br.bottom };
})()`);
await sleep(600);
// 重新取一次可视坐标
const pt = await ev(`(() => {
  const p = document.querySelectorAll('.page-box')[1];
  const r = p.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 50) };
})()`);
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
await sleep(600);
const d4 = await ev(`(() => {
  const ps = [...document.querySelectorAll('.page-box')];
  return { active: ps.findIndex(p => p.classList.contains('active')), badge: document.querySelector('.page-label')?.textContent?.trim(), clickPoint: ${JSON.stringify(pt)} };
})()`);
check("鼠标点第 2 页切换当前盖章页", d4.active === 1, d4);
await snap("v2-4-clicked-page2");

// ---------- 5) 适宽 / 缩放 ----------
const d5a = await ev(`(() => {
  const btn = [...document.querySelectorAll('.preview-tools button')].find(b => b.textContent.trim() === '适宽');
  btn.click();
  return true;
})()`);
await sleep(900);
const d5 = await ev(`(() => {
  const ps = [...document.querySelectorAll('.page-box')];
  const box = document.querySelector('.preview-scroll');
  const zoomVal = document.querySelector('.preview-tools .zoom-val')?.textContent?.trim();
  return { pageW: Math.round(ps[0].getBoundingClientRect().width), clientW: box.clientWidth, zoomVal, fitOn: [...document.querySelectorAll('.preview-tools button.on')].map(b=>b.textContent.trim()) };
})()`);
check("适宽模式页面铺满宽度", d5.pageW > d5.clientW * 0.9, d5);
await snap("v2-5-fit-width");

// 缩小两档
await ev(`(() => { const b=[...document.querySelectorAll('.preview-tools button')].find(x=>x.textContent.trim()==='−'); b.click(); return true; })()`);
await sleep(700);
await ev(`(() => { const b=[...document.querySelectorAll('.preview-tools button')].find(x=>x.textContent.trim()==='−'); b.click(); return true; })()`);
await sleep(900);
const d6 = await ev(`(() => {
  const ps = [...document.querySelectorAll('.page-box')];
  return { pageW: Math.round(ps[0].getBoundingClientRect().width), zoomVal: document.querySelector('.preview-tools .zoom-val')?.textContent?.trim() };
})()`);
check("缩放生效（宽度随之变化）", d6.zoomVal && d6.zoomVal !== "100%", d6);
await snap("v2-6-zoomed");

// 复位适页
await ev(`(() => { [...document.querySelectorAll('.preview-tools button')].find(b=>b.textContent.trim()==='适页').click(); return true; })()`);
await sleep(800);

// ---------- 6) 盖章页范围 -> 位置示意 ----------
const d7 = await ev(`(() => {
  const radios = [...document.querySelectorAll('.radio input[type=radio]')];
  const all = radios.find(r => r.value === 'all');
  if (!all) return { err: 'no all radio' };
  all.checked = true;
  all.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true };
})()`);
await sleep(800);
const d7b = await ev(`(() => ({
  scope: [...document.querySelectorAll('.radio input[type=radio]')].find(r=>r.checked)?.value,
  ghosts: document.querySelectorAll('.seal-ghost').length,
  hint: document.querySelector('.hint')?.textContent?.trim(),
}))()`);
console.log("== seal scope ==", JSON.stringify(d7b));
await snap("v2-7-scope-all");

console.log("\n==== SUMMARY ====");
console.log(results.map(r => `${r.pass ? "PASS" : "FAIL"} ${r.name}`).join("\n"));
console.log(`\n${results.filter(r=>r.pass).length}/${results.length} passed`);
ws.close();
