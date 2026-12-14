// 逐页独立位置 CDP 验收（Lead 自测版，不依赖 teammate 脚本）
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
  if (s.result?.data) writeFileSync(`test-assets/${name}.png`, Buffer.from(s.result.data, "base64"));
});

const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  " + JSON.stringify(detail) : ""}`);
}

// ---------- 0) 加载 3 页 PDF ----------
await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('按路径')).click()`);
await sleep(300);
const target = "D:\\开发\\采购台账\\seal_standalone\\test-assets\\test-doc.pdf";
await ev(`(() => {
  const inp = document.querySelector('.path-input');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(inp, ${JSON.stringify(target)});
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
  return true;
})()`);
await sleep(3500);

// ---------- 1) 切「全部页」----------
await ev(`(() => {
  const r = document.querySelector('input[type=radio][value="all"]');
  r.checked = true;
  r.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);
await sleep(900);

const readSeals = () => ev(`(() => {
  const seals = [...document.querySelectorAll('.seal-el')];
  return seals.map(el => {
    const box = el.closest('.page-box');
    return {
      page: Number(box.dataset.page),
      left: Math.round(parseFloat(el.style.left) * 10) / 10,
      top: Math.round(parseFloat(el.style.top) * 10) / 10,
      adjusted: el.classList.contains('adjusted'),
    };
  });
})()`);

/** 把某页滚进视口，返回该页印章中心的可视坐标 */
const scrollToPageSeal = (pageIdx) =>
  ev(`(() => {
    const box = document.querySelector('.preview-scroll');
    const p = document.querySelector('.page-box[data-page="${pageIdx}"]');
    const el = p.querySelector('.seal-el');
    const br = box.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    // 印章中心若不在视口内，则调整滚动让页面居中
    if (er.top < br.top + 20 || er.bottom > br.bottom - 20) {
      box.scrollTop = p.offsetTop + p.offsetHeight / 2 - box.clientHeight / 2;
    }
    return true;
  })()`).then(() => sleep(650)).then(() => ev(`(() => {
    const el = document.querySelector('.page-box[data-page="${pageIdx}"] .seal-el');
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight, vw = window.innerWidth;
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      inView: r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw,
    };
  })()`));

/** 拖动某页印章若干像素 */
const dragSeal = async (pageIdx, dx, dy) => {
  const pt = await scrollToPageSeal(pageIdx);
  if (!pt.inView) throw new Error(`第${pageIdx + 1}页印章不在视口内: ${JSON.stringify(pt)}`);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
  for (let k = 1; k <= 4; k++) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: pt.x + (dx * k) / 4,
      y: pt.y + (dy * k) / 4,
      button: "left",
      buttons: 1,
    });
    await sleep(80);
  }
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: pt.x + dx,
    y: pt.y + dy,
    button: "left",
    clickCount: 1,
  });
  await sleep(450);
  return pt;
};

const s1 = await readSeals();
check("全部页：3 页各有独立印章元素", s1.length === 3 && s1.every((s, i) => s.page === i), s1);
check("初始 3 页位置一致", s1.every((s) => s.left === s1[0].left && s.top === s1[0].top), s1);
await snap("pp-1-all");

// ---------- 2) 拖第 1 页：只动第 1 页 ----------
await dragSeal(0, 60, -32);

const s2 = await readSeals();
check("拖动后第1页印章位置改变", s2[0].left !== s1[0].left, { before: s1[0], after: s2[0] });
check("第2、3页印章位置未变（逐页独立）", s2[1].left === s1[1].left && s2[2].left === s1[2].left, { p2: s2[1], p3: s2[2] });
check("第1页标记为已调整", s2[0].adjusted && !s2[1].adjusted, s2.map((s) => s.adjusted));

const lbl = await ev(`document.querySelector('.position-label').textContent.trim()`);
check("状态行提示本页已单独调整", lbl.includes("本页已单独调整") && lbl.includes("已单独调整 1 页"), lbl);
const tag = await ev(`(() => ({
  p1: !!document.querySelector('.page-box[data-page="0"] .page-adjusted-tag'),
  p2: !!document.querySelector('.page-box[data-page="1"] .page-adjusted-tag'),
}))()`);
check("「已调整」角标只出现在第1页", tag.p1 && !tag.p2, tag);
await snap("pp-2-dragged");

// ---------- 3) 数字微调 Y -> 40 ----------
await ev(`(() => {
  const inputs = [...document.querySelectorAll('input.pos-spin')];
  const y = inputs[1];
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(y, '40');
  y.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);
await sleep(500);
const s3 = await readSeals();
const lbl3 = await ev(`document.querySelector('.position-label').textContent.trim()`);
check("数字微调 Y=40 生效（仅第1页）", lbl3.includes("Y=40.0%") && s3[1].top === s1[1].top, { label: lbl3, p2top: s3[1].top });

// ---------- 4) 重置本页 ----------
await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '重置本页').click()`);
await sleep(400);
const s4 = await readSeals();
check("重置本页后回到默认位置", s4[0].left === s1[0].left && s4[0].top === s1[0].top, { now: s4[0], def: s1[0] });
check("重置后角标消失", !s4[0].adjusted && (await ev(`document.querySelectorAll('.page-adjusted-tag').length`)) === 0, s4[0]);

// ---------- 5) 拖第2页 + 统一到所有页 ----------
await dragSeal(1, -70, 40);
const s5 = await readSeals();
check("拖动第2页只动第2页", s5[1].left !== s1[1].left && s5[0].left === s1[0].left, s5);

await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('统一到所有页')).click()`);
await sleep(500);
const s6 = await readSeals();
check("统一到所有页：3 页位置相同", s6.every((s) => Math.abs(s.left - s6[0].left) < 0.6 && Math.abs(s.top - s6[0].top) < 0.6), s6);
check("统一后无 adjusted 标记", s6.every((s) => !s.adjusted) && (await ev(`document.querySelectorAll('.page-adjusted-tag').length`)) === 0, s6);
await snap("pp-3-unified");

// ---------- 6) 所有页同步：勾选后拖动 ----------
await ev(`(() => {
  const cb = document.querySelector('input[type=checkbox]');
  cb.checked = true;
  cb.dispatchEvent(new Event('change', { bubbles: true }));
  return cb.checked;
})()`);
await sleep(300);
await dragSeal(0, 40, -50);
const s7 = await readSeals();
check(
  "同步模式拖动：3 页一起移动且彼此仍相同",
  s7.every((s) => Math.abs(s.left - s7[0].left) < 0.6 && Math.abs(s.top - s7[0].top) < 0.6) &&
    Math.abs(s7[0].left - s6[0].left) > 1 &&
    s7.every((s) => !s.adjusted),
  s7,
);

// 复位同步开关
await ev(`(() => { const cb = document.querySelector('input[type=checkbox]'); cb.checked = false; cb.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
await sleep(200);

// ---------- 7) 清除单页调整 ----------
await dragSeal(2, -50, -30);
const beforeClear = await ev(`document.querySelectorAll('.seal-el.adjusted').length`);
const clearBtnText = await ev(`[...document.querySelectorAll('button')].map(b => b.textContent.trim()).find(t => t.includes('清除单页调整'))`);
check("清除按钮显示已调整页数", beforeClear === 1 && clearBtnText.includes("1 页"), { adjusted: beforeClear, clearBtnText });

await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('清除单页调整')).click()`);
await sleep(400);
const s8 = await readSeals();
check("清除单页调整后全部回到默认位置", s8.every((s) => !s.adjusted && Math.abs(s.left - s8[0].left) < 0.6 && Math.abs(s.top - s8[0].top) < 0.6), s8);
const clearDisabled = await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('清除单页调整')).disabled`);
check("清除后按钮禁用", clearDisabled === true, clearDisabled);
await snap("pp-4-cleared");

// ---------- 8) 指定页范围下逐页位置也保留 ----------
await ev(`(() => {
  const r = document.querySelector('input[type=radio][value="custom"]');
  r.checked = true;
  r.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);
await sleep(400);
await ev(`(() => {
  const inp = document.querySelector('.page-input');
  if (!inp) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(inp, '1,3');
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
await sleep(800);
const s9 = await readSeals();
check("指定页 1,3：只在第1、3页显示印章", s9.length === 2 && s9[0].page === 0 && s9[1].page === 2, s9);
await snap("pp-5-custom");

// ---------- 9) 骑缝模式不受影响 ----------
await ev(`(() => {
  const r = document.querySelector('input[type=radio][value="qifeng"]');
  r.checked = true;
  r.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);
await sleep(800);
const qf = await ev(`(() => ({
  halfBoxes: document.querySelectorAll('.seal-half-box').length,
  sealEls: document.querySelectorAll('.seal-el:not(.seal-half-box)').length,
  label: document.querySelector('.position-label').textContent.trim(),
}))()`);
check("骑缝模式：只有半章盒，无逐页整章", qf.halfBoxes >= 1 && qf.sealEls === 0, qf);
check("骑缝模式状态行正确", qf.label.includes("骑缝章位置") && qf.label.includes("固定右侧"), qf.label);
await snap("pp-6-qifeng");

// 切回普通章，确认逐页调整未被吞掉
await ev(`(() => {
  const r = document.querySelector('input[type=radio][value="normal"]');
  r.checked = true;
  r.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);
await sleep(900);
const back = await readSeals();
check("切回普通章印章恢复显示", back.length >= 1, { seals: back, scope: await ev(`document.querySelector('input[type=radio][value="custom"]').checked`) });

console.log("\n==== SUMMARY ====");
console.log(results.map((r) => `${r.pass ? "PASS" : "FAIL"} ${r.name}`).join("\n"));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
ws.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
