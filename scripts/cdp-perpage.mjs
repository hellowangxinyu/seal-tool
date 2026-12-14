// CDP 端到端验收：普通合同章「每页独立位置」
// 覆盖：逐页拖拽 / 数字微调 / 重置本页 / 统一到所有页 / 所有页同步 / 清除单页调整
//
// 用法：
//   node scripts/cdp-perpage.mjs [目标PDF]
//   默认目标：D:\开发\采购台账\seal_standalone\test-assets\test-doc.pdf（3 页 A4）
//
// 前置：应用已带 --remote-debugging-port=9223 启动（连接方式与 scripts/cdp-accept.mjs 相同）。
//
// 关于「导出」这一步：
//   点「导出PDF」会弹 Tauri 原生保存对话框，CDP 只能操作 WebView 内的 DOM，点不到原生窗口，
//   所以本脚本不去驱动导出 UI（真点下去会把应用挂在未关闭的对话框上，后续步骤全废），
//   只断言「导出按钮存在且可用」，导出 PDF 的逐页落章位置改用：
//     py scripts/verify-perpage-export.py <导出的.pdf> --expect 1:70,80 2:70,80 3:70,80
//
// 约定：
//   - 所有 ev() 表达式都用模板字符串传入；页面侧代码里不写 ${...}，
//     需要把 Node 侧的值带进页面时用 ${JSON.stringify(v)} / ${n}。
//   - 页面侧取印章位置用内联 style 的 left/top（px），跨页比较用相对页面的百分比。
//   - 源码 src/components/PdfPreview.vue 里「已调整」角标只在非当前页显示
//     （v-if="isAdjusted(i) && i !== currentPage"），当前页的调整状态由 .position-label 表达，
//     所以第 4 步把角标断言放在「切到第 2 页之后」，避免按题面写的「当前页也有角标」而误报。
import { writeFileSync } from "node:fs";

const PORT = 9223;
const TARGET_PDF =
  process.argv[2] ?? "D:\\开发\\采购台账\\seal_standalone\\test-assets\\test-doc.pdf";

/* ---------- 连接 CDP（同 cdp-accept.mjs） ---------- */
let targets;
try {
  targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
} catch (e) {
  console.error(`[FATAL] 连不上 CDP 端口 ${PORT}：${e?.message ?? e}`);
  console.error("        请确认应用已带 --remote-debugging-port=9223 启动。");
  process.exit(2);
}
const pg = targets.find((t) => t.type === "page");
if (!pg?.webSocketDebuggerUrl) {
  console.error(`[FATAL] CDP 目标里没有 type=page 的页面：${JSON.stringify((targets ?? []).map((t) => t.type))}`);
  process.exit(2);
}
const ws = new WebSocket(pg.webSocketDebuggerUrl);
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});
let id = 0;
const pend = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    pend.get(m.id)(m);
    pend.delete(m.id);
  }
};
const send = (m, p = {}) =>
  new Promise((r) => {
    const i = ++id;
    pend.set(i, r);
    ws.send(JSON.stringify({ id: i, method: m, params: p }));
  });
const ev = async (x) => {
  const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true });
  return r.result?.exceptionDetails
    ? { __e: r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails).slice(0, 300) }
    : r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const snap = (name) =>
  send("Page.captureScreenshot", { format: "png" }).then((s) => {
    if (s.result?.data) {
      writeFileSync(`test-assets/${name}.png`, Buffer.from(s.result.data, "base64"));
      return true;
    }
    return false;
  });

/* ---------- 断言 ---------- */
const ok = (b) => (b ? "PASS" : "FAIL");
const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
  console.log(`${ok(cond)}  ${name}${detail !== undefined ? "  " + JSON.stringify(detail) : ""}`);
}
const near = (a, b, tol = 1) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;
/** ev() 返回异常对象 / undefined 时记一条 FAIL，返回 true 表示调用方应中止该步 */
function bad(label, v) {
  if (v && typeof v === "object" && v.__e) {
    check(`${label}（页面执行异常）`, false, String(v.__e).slice(0, 300));
    return true;
  }
  if (v === undefined || v === null) {
    check(`${label}（无返回）`, false, null);
    return true;
  }
  return false;
}

/* ---------- 页面状态快照 ---------- */
const STATE = `(() => {
  const boxes = [...document.querySelectorAll('.preview-scroll .page-box')];
  const pages = boxes.map((b) => {
    const i = Number(b.dataset.page);
    const seal = b.querySelector('.seal-el');
    const br = b.getBoundingClientRect();
    let s = null;
    if (seal) {
      const r = seal.getBoundingClientRect();
      s = {
        left: Number.parseFloat(seal.style.left),
        top: Number.parseFloat(seal.style.top),
        w: Number.parseFloat(seal.style.width),
        h: Number.parseFloat(seal.style.height),
        cxPct: Number((((r.left + r.width / 2 - br.left) / br.width) * 100).toFixed(3)),
        cyPct: Number((((r.top + r.height / 2 - br.top) / br.height) * 100).toFixed(3)),
        adjusted: seal.classList.contains('adjusted'),
        dragging: seal.classList.contains('dragging'),
      };
    }
    return {
      page: i,
      active: b.classList.contains('active'),
      tag: !!b.querySelector('.page-adjusted-tag'),
      seal: s,
    };
  });
  const byText = (t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === t) || null;
  const hasText = (t) => [...document.querySelectorAll('button')].find((b) => b.textContent.includes(t)) || null;
  const sync = [...document.querySelectorAll('input[type=checkbox]')]
    .map((c) => ({ c, label: c.closest('label') }))
    .find((x) => (x.label ? x.label.textContent : '').includes('所有页同步'));
  const spins = [...document.querySelectorAll('input.pos-spin')];
  const resetBtn = byText('重置本页');
  const unifyBtn = byText('统一到所有页');
  const clearBtn = hasText('清除单页调整');
  const exportBtn = byText('导出PDF');
  return {
    title: document.querySelector('.app-title') ? document.querySelector('.app-title').textContent.trim() : null,
    // 注意：普通章/骑缝章也是 radio（value=normal|qifeng），必须按 value 过滤才是「盖章页范围」
    scope: (() => {
      const r = [...document.querySelectorAll('input[type=radio]')].find(
        (x) => x.checked && ['current', 'all', 'custom'].includes(x.value),
      );
      return r ? r.value : null;
    })(),
    pageLabel: document.querySelector('.page-label') ? document.querySelector('.page-label').textContent.trim() : null,
    positionLabel: (document.querySelector('.position-label') ? document.querySelector('.position-label').textContent : '').replace(/\\s+/g, ' ').trim(),
    sealCount: document.querySelectorAll('.preview-scroll .seal-el').length,
    adjustedCount: document.querySelectorAll('.preview-scroll .seal-el.adjusted').length,
    tagCount: document.querySelectorAll('.page-adjusted-tag').length,
    syncFound: !!sync,
    syncChecked: sync ? !!sync.c.checked : null,
    spins: spins.map((s) => s.value),
    // 诊断用：没有可用印章时 .seal-el 根本不会渲染，先在这里暴露原因
    sealSelect: (() => {
      const sel = document.querySelector('.seal-select');
      if (!sel) return null;
      return { value: sel.value, count: sel.options ? sel.options.length : 0 };
    })(),
    pages,
    buttons: {
      reset: resetBtn ? { disabled: resetBtn.disabled } : null,
      unify: unifyBtn ? { disabled: unifyBtn.disabled } : null,
      clear: clearBtn ? { disabled: clearBtn.disabled, text: clearBtn.textContent.trim() } : null,
      export: exportBtn ? { disabled: exportBtn.disabled } : null,
    },
  };
})()`;

const readState = () => ev(STATE);
/** 取某页印章状态：不存在返回 null（用于「有没有章」的断言） */
const sealOf = (st, i) => st?.pages?.find((p) => p.page === i)?.seal ?? null;
/** 取某页印章状态：不存在返回全 NaN 占位（用于位置比较，断言直接 FAIL 而不抛异常） */
const EMPTY_SEAL = { left: NaN, top: NaN, w: NaN, h: NaN, cxPct: NaN, cyPct: NaN, adjusted: false, dragging: false };
const posOf = (st, i) => sealOf(st, i) ?? EMPTY_SEAL;
const pageOf = (st, i) => st?.pages?.find((p) => p.page === i) ?? null;

/* ---------- 页面操作小工具 ---------- */
/** 把某页滚到可视区中间，再点页面空白处切「当前盖章页」 */
async function gotoPage(i) {
  const scrolled = await ev(`(() => {
    const box = document.querySelector('.preview-scroll');
    const b = document.querySelector('.page-box[data-page="${i}"]');
    if (!box || !b) return { err: 'no page' };
    const br = b.getBoundingClientRect();
    const cr = box.getBoundingClientRect();
    box.scrollTop += (br.top + br.height / 2) - (cr.top + cr.height / 2);
    return { ok: true };
  })()`);
  if (scrolled?.err) return { err: scrolled.err };
  await sleep(400);
  const pt = await ev(`(() => {
    const box = document.querySelector('.preview-scroll');
    const b = document.querySelector('.page-box[data-page="${i}"]');
    if (!box || !b) return { err: 'no page' };
    const br = b.getBoundingClientRect();
    const cr = box.getBoundingClientRect();
    // 取页面左侧 25% / 垂直中线：离默认位(70%,80%)的印章足够远，不会误触拖拽
    const x = Math.round(br.left + br.width * 0.25);
    const y = Math.round(br.top + br.height * 0.5);
    return { x, y, inside: x > cr.left + 2 && x < cr.right - 2 && y > cr.top + 2 && y < cr.bottom - 2 };
  })()`);
  if (pt?.inside) {
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await sleep(350);
  }
  const st = await readState();
  return { ok: pageOf(st, i)?.active === true, point: pt, active: (st?.pages ?? []).find((p) => p.active)?.page };
}

/** 把第 i 页的印章滚到可视区中间（两遍：先页面、再印章） */
async function centerSeal(i) {
  await ev(`(() => {
    const box = document.querySelector('.preview-scroll');
    const b = document.querySelector('.page-box[data-page="${i}"]');
    const seal = b ? b.querySelector('.seal-el') : null;
    if (!box || !b || !seal) return false;
    for (let pass = 0; pass < 2; pass++) {
      const target = pass === 0 ? b : seal;
      const r = target.getBoundingClientRect();
      const cr = box.getBoundingClientRect();
      box.scrollTop += (r.top + r.height / 2) - (cr.top + cr.height / 2);
    }
    return true;
  })()`);
  await sleep(260);
}

/** 读第 i 页印章的视口坐标 / 内联 left,top / 左右可移动余量 */
async function sealRect(i) {
  return await ev(`(() => {
    const box = document.querySelector('.preview-scroll');
    const b = document.querySelector('.page-box[data-page="${i}"]');
    const seal = b ? b.querySelector('.seal-el') : null;
    if (!box || !b || !seal) return { err: 'no seal' };
    const r = seal.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    const cr = box.getBoundingClientRect();
    const w = Number.parseFloat(seal.style.width) || r.width;
    const lx = r.left + r.width / 2 - br.left;
    const cyv = r.top + r.height / 2;
    const ly = cyv - br.top;
    const cxv = r.left + r.width / 2;
    return {
      x: Math.round(cxv),
      y: Math.round(cyv),
      w,
      pageW: br.width,
      pageH: br.height,
      left: Number.parseFloat(seal.style.left),
      top: Number.parseFloat(seal.style.top),
      cxPct: Number(((lx / br.width) * 100).toFixed(3)),
      cyPct: Number(((ly / br.height) * 100).toFixed(3)),
      headroomR: Number((br.width - w / 2 - lx).toFixed(1)),
      headroomL: Number((lx - w / 2).toFixed(1)),
      inside: cxv > cr.left + 2 && cxv < cr.right - 2 && cyv > cr.top + 2 && cyv < cr.bottom - 2,
    };
  })()`);
}

/**
 * 用原生鼠标事件拖动第 i 页的印章（相对位移 dx / dy，单位 px）。
 * 预览层把章心钳制在 [w/2, pageW - w/2]，靠近边缘时自动换方向或缩小位移，
 * 保证「确实动了」，否则后面的断言会变成假 PASS/假 FAIL。
 */
async function dragSeal(i, wantDx, wantDy = 0) {
  await centerSeal(i);
  const pre = await sealRect(i);
  if (!pre || pre.err) return { err: pre?.err ?? "sealRect 失败" };
  if (!pre.inside) return { err: `印章不在可视区 (${pre.x},${pre.y})` };

  const room = (d) => (d >= 0 ? pre.headroomR : pre.headroomL);
  let dx = wantDx;
  if (Math.abs(dx) > room(dx) - 6) {
    const flipped = -wantDx;
    if (Math.abs(flipped) <= room(flipped) - 6) dx = flipped;
    else dx = Math.sign(wantDx) * Math.max(0, room(wantDx) - 8);
  }
  if (Math.abs(dx) < 8) {
    return { err: `可用位移不足 dx=${dx} headroomR=${pre.headroomR} headroomL=${pre.headroomL}` };
  }

  const steps = 3;
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: pre.x,
    y: pre.y,
    button: "left",
    clickCount: 1,
  });
  await sleep(120);
  for (let k = 1; k <= steps; k++) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: Math.round(pre.x + (dx * k) / steps),
      y: Math.round(pre.y + (wantDy * k) / steps),
      button: "left",
      buttons: 1,
    });
    await sleep(120);
  }
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: Math.round(pre.x + dx),
    y: Math.round(pre.y + wantDy),
    button: "left",
    clickCount: 1,
  });
  await sleep(280);
  const post = await sealRect(i);
  return { pre, post, dx, dy: wantDy, ok: !post?.err };
}

/** 点文字包含 text 的按钮（返回按钮状态，找不到/禁用都不点） */
async function clickButton(text) {
  return await ev(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes(${JSON.stringify(text)}));
    if (!btn) return { err: 'button not found: ' + ${JSON.stringify(text)} };
    if (btn.disabled) return { err: 'button disabled: ' + btn.textContent.trim() };
    btn.click();
    return { ok: true, text: btn.textContent.trim() };
  })()`);
}

/* ---------- 0) 连接自检 ---------- */
const boot = await readState();
if (bad("连接应用页面", boot)) {
  ws.close();
  process.exit(2);
}
console.log(`目标页面: ${pg.title ?? "(no title)"}  ${pg.url ?? ""}`);
check("已连上应用页面（DOM 结构可读）", !!boot.title && Array.isArray(boot.pages), { title: boot.title, pages: boot.pages.length });

/* ---------- 1) 打开 3 页 PDF ---------- */
const openRes = await ev(`(() => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('按路径'));
  if (!b) return { err: 'no 按路径 button' };
  b.click();
  return { ok: true };
})()`);
await sleep(300);
const fillRes = await ev(`(() => {
  const inp = document.querySelector('.path-input');
  if (!inp) return { err: 'no .path-input' };
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(inp, ${JSON.stringify(TARGET_PDF)});
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
  return { ok: true, value: inp.value };
})()`);
await sleep(3200);
const st1 = await readState();
if (bad("读取初始状态", st1)) {
  ws.close();
  process.exit(2);
}
check(
  "按路径打开 test-doc.pdf（3 页，页码 1 / 3）",
  openRes?.ok === true && fillRes?.ok === true && st1.pages.length === 3 && st1.pageLabel === "1 / 3",
  { open: openRes, fill: fillRes, pages: st1.pages.length, pageLabel: st1.pageLabel },
);
// 印章库为空 / 没选中印章时，预览不会渲染 .seal-el，后面全是级联失败——先单独报一条
check(
  "印章库里有可用的默认印章（否则 .seal-el 不会渲染）",
  !!st1.sealSelect && st1.sealSelect.count > 0 && !!st1.sealSelect.value,
  st1.sealSelect,
);
check(
  "数字微调框按 toFixed(1) 显示默认位置 70.0 / 80.0",
  st1.spins.length === 2 && st1.spins[0] === "70.0" && st1.spins[1] === "80.0",
  { spins: st1.spins },
);
await snap("perpage-1-open");

/* ---------- 2) 初始状态：仅当前页有章 ---------- */
check(
  "初始 pageScope=current，只有第 1 页有印章（共 1 个）",
  st1.scope === "current" &&
    st1.sealCount === 1 &&
    !!sealOf(st1, 0) &&
    !sealOf(st1, 1) &&
    !sealOf(st1, 2),
  { scope: st1.scope, sealCount: st1.sealCount, sealPages: st1.pages.filter((p) => p.seal).map((p) => p.page) },
);

/* ---------- 3) 切「全部页」 ---------- */
const switchAll = await ev(`(() => {
  const r = document.querySelector('input[type=radio][value="all"]');
  if (!r) return { err: 'no radio[value=all]' };
  if (r.disabled) return { err: 'radio[value=all] disabled' };
  r.checked = true;
  r.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, checked: r.checked };
})()`);
await sleep(800);
const st3 = await readState();
if (bad("切到全部页", st3)) {
  ws.close();
  process.exit(2);
}
const s3 = [0, 1, 2].map((i) => sealOf(st3, i));
check(
  "切「全部页」后 3 页都有印章（共 3 个）",
  switchAll?.ok === true && st3.scope === "all" && st3.sealCount === 3 && s3.every(Boolean),
  { scope: st3.scope, sealCount: st3.sealCount, radio: switchAll },
);
check(
  "3 页印章初始位置完全相同（left/top 一致）",
  s3.every((s) => s && near(s.left, s3[0].left, 1) && near(s.top, s3[0].top, 1)),
  { left: s3.map((s) => s?.left), top: s3.map((s) => s?.top) },
);
await snap("perpage-2-all");

/* ---------- 4) 拖动第 1 页：只有该页动 ---------- */
const go4 = await gotoPage(0);
const before4 = await readState();
const drag4 = await dragSeal(0, 60, 0);
await sleep(320);
const st4 = await readState();
if (bad("读取拖动后状态", st4)) {
  ws.close();
  process.exit(2);
}
const s4 = [0, 1, 2].map((i) => posOf(st4, i));
const before4Seal = [0, 1, 2].map((i) => posOf(before4, i));
check(
  "第 1 页印章被原生鼠标拖动成功（left 位移≈鼠标位移）",
  go4.ok === true && !drag4.err && near(drag4.post.left - drag4.pre.left, drag4.dx, 2),
  drag4.err
    ? { err: drag4.err, currentPage: go4.active }
    : { currentPage: go4.active, dx: drag4.dx, leftDelta: Number((drag4.post.left - drag4.pre.left).toFixed(2)) },
);
check(
  "第 1 页印章 X 变位且带 adjusted class",
  Math.abs(s4[0].left - before4Seal[0].left) > 5 && s4[0].adjusted === true,
  { before: before4Seal[0].left, after: s4[0].left, adjusted: s4[0].adjusted },
);
check(
  "第 2、3 页印章位置未受影响（逐页独立的核心断言）",
  near(s4[1].left, before4Seal[1].left, 0.5) &&
    near(s4[1].top, before4Seal[1].top, 0.5) &&
    near(s4[2].left, before4Seal[2].left, 0.5) &&
    near(s4[2].top, before4Seal[2].top, 0.5),
  {
    p2: { before: before4Seal[1].left, after: s4[1].left },
    p3: { before: before4Seal[2].left, after: s4[2].left },
  },
);
check(
  "位置状态行出现「本页已单独调整」",
  st4.positionLabel.includes("本页已单独调整"),
  st4.positionLabel,
);
await snap("perpage-3-drag-p1");

// 角标只在非当前页显示（源码口径），所以先切到第 2 页再断言
const go2 = await gotoPage(1);
await sleep(300);
const st4b = await readState();
const p1tag = pageOf(st4b, 0)?.tag === true;
const p2tag = pageOf(st4b, 1)?.tag === true;
check(
  "切到第 2 页后，第 1 页右上角出现「已调整」角标（第 2 页无）",
  go2.ok === true && p1tag && !p2tag,
  { current: go2.active, tags: (st4b?.pages ?? []).map((p) => [p.page, p.tag]) },
);

/* ---------- 5) 数字微调：Y 改成 40 ---------- */
const go5 = await gotoPage(0);
const before5 = await readState();
const spinSet = await ev(`(() => {
  const spins = [...document.querySelectorAll('input.pos-spin')];
  if (spins.length < 2) return { err: 'pos-spin 少于 2 个', count: spins.length };
  const el = spins[1];
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, '40');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, value: el.value };
})()`);
await sleep(420);
const st5 = await readState();
if (bad("读取数字微调后状态", st5)) {
  ws.close();
  process.exit(2);
}
const s5 = [0, 1, 2].map((i) => posOf(st5, i));
const before5Seal = [0, 1, 2].map((i) => posOf(before5, i));
check(
  "数字微调 Y=40 生效（状态行含 Y=40.0%，输入框回填 40.0）",
  go5.ok === true && spinSet?.ok === true && st5.positionLabel.includes("Y=40.0%") && st5.spins[1] === "40.0",
  { label: st5.positionLabel, spins: st5.spins, spin: spinSet, currentPage: go5.active },
);
check(
  "数字微调只改第 1 页（第 2 页印章 top 未变）",
  go5.active === 0 &&
    Math.abs(s5[0].top - before5Seal[0].top) > 5 &&
    near(s5[1].top, before5Seal[1].top, 0.5) &&
    near(s5[2].top, before5Seal[2].top, 0.5),
  {
    currentPage: go5.active,
    p1: { before: before5Seal[0].top, after: s5[0].top },
    p2: { before: before5Seal[1].top, after: s5[1].top },
    p3: { before: before5Seal[2].top, after: s5[2].top },
  },
);

/* ---------- 6) 重置本页 ---------- */
const resetRes = await clickButton("重置本页");
await sleep(420);
const st6 = await readState();
if (bad("读取重置后状态", st6)) {
  ws.close();
  process.exit(2);
}
const s6 = [0, 1, 2].map((i) => posOf(st6, i));
check(
  "「重置本页」后第 1 页回到默认位置（与第 2 页相同）",
  resetRes?.ok === true && near(s6[0].left, s6[1].left, 0.5) && near(s6[0].top, s6[1].top, 0.5),
  { click: resetRes, p1: { left: s6[0].left, top: s6[0].top }, p2: { left: s6[1].left, top: s6[1].top } },
);
check(
  "重置后「已调整」角标消失（adjusted / tag 归零）",
  st6.adjustedCount === 0 && st6.tagCount === 0,
  { adjustedCount: st6.adjustedCount, tagCount: st6.tagCount, label: st6.positionLabel },
);

/* ---------- 7) 统一到所有页 ---------- */
const drag7 = await dragSeal(1, 50, 0);
await sleep(320);
const st7a = await readState();
check(
  "拖动第 2 页后产生 1 页单页调整（位置与第 1 页不同）",
  !drag7.err && st7a.adjustedCount === 1 && Math.abs(posOf(st7a, 1).left - posOf(st7a, 0).left) > 5,
  drag7.err
    ? { err: drag7.err }
    : { adjustedCount: st7a.adjustedCount, p1: posOf(st7a, 0).left, p2: posOf(st7a, 1).left },
);
const unifyRes = await clickButton("统一到所有页");
await sleep(450);
const st7 = await readState();
if (bad("读取统一后状态", st7)) {
  ws.close();
  process.exit(2);
}
const s7 = [0, 1, 2].map((i) => posOf(st7, i));
check(
  "「统一到所有页」后 3 页印章位置全部相同",
  unifyRes?.ok === true &&
    s7.every((s) => near(s.left, s7[0].left, 0.75) && near(s.top, s7[0].top, 0.75)),
  { click: unifyRes, left: s7.map((s) => s?.left), top: s7.map((s) => s?.top) },
);
check(
  "统一后不再有单页调整（adjusted 数为 0）",
  st7.adjustedCount === 0 && st7.tagCount === 0,
  { adjustedCount: st7.adjustedCount, tagCount: st7.tagCount },
);
await snap("perpage-4-unify");

/* ---------- 8) 勾「所有页同步」后拖动 ---------- */
const tick = await ev(`(() => {
  const box = [...document.querySelectorAll('input[type=checkbox]')]
    .find((c) => (c.closest('label') ? c.closest('label').textContent : '').includes('所有页同步'));
  if (!box) return { err: 'no 所有页同步 checkbox' };
  box.checked = true;
  box.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, checked: box.checked };
})()`);
await sleep(420);
const before8 = await readState();
check(
  "「所有页同步」已勾选",
  tick?.ok === true && before8.syncChecked === true,
  { tick, syncChecked: before8.syncChecked },
);
const drag8 = await dragSeal(0, 45, 0);
await sleep(320);
const st8 = await readState();
if (bad("读取同步拖动后状态", st8)) {
  ws.close();
  process.exit(2);
}
const s8 = [0, 1, 2].map((i) => posOf(st8, i));
const s8Before = [0, 1, 2].map((i) => posOf(before8, i));
check(
  "同步模式下拖动第 1 页，3 页印章一起移动",
  !drag8.err && s8.every((s, k) => Math.abs(s.left - s8Before[k].left) > 5),
  drag8.err ? { err: drag8.err } : { dx: drag8.dx, before: s8Before.map((s) => s.left), after: s8.map((s) => s.left) },
);
check(
  "同步移动后 3 页位置仍完全一致",
  s8.every((s) => near(s.left, s8[0].left, 0.75) && near(s.top, s8[0].top, 0.75)),
  { left: s8.map((s) => s.left), top: s8.map((s) => s.top) },
);
check(
  "同步模式不产生单页调整（adjusted / tag 为 0）",
  st8.adjustedCount === 0 && st8.tagCount === 0,
  { adjustedCount: st8.adjustedCount, tagCount: st8.tagCount },
);
await snap("perpage-5-sync");

/* ---------- 9) 清除单页调整 ---------- */
const untick = await ev(`(() => {
  const box = [...document.querySelectorAll('input[type=checkbox]')]
    .find((c) => (c.closest('label') ? c.closest('label').textContent : '').includes('所有页同步'));
  if (!box) return { err: 'no 所有页同步 checkbox' };
  box.checked = false;
  box.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, checked: box.checked };
})()`);
await sleep(320);
const drag9 = await dragSeal(0, 40, 0);
await sleep(320);
const st9a = await readState();
check(
  "取消同步后再拖动只产生 1 页单页调整（按钮文字带页数）",
  untick?.ok === true &&
    st9a.syncChecked === false &&
    st9a.adjustedCount === 1 &&
    st9a.buttons.clear?.disabled === false &&
    (st9a.buttons.clear?.text ?? "").includes("1 页"),
  {
    syncChecked: st9a.syncChecked,
    adjustedCount: st9a.adjustedCount,
    clear: st9a.buttons.clear,
    drag: drag9.err ?? drag9.dx,
  },
);
const clearRes = await clickButton("清除单页调整");
await sleep(450);
const st9 = await readState();
if (bad("读取清除后状态", st9)) {
  ws.close();
  process.exit(2);
}
check(
  "「清除单页调整」后 adjusted 数为 0",
  clearRes?.ok === true && st9.adjustedCount === 0 && st9.tagCount === 0,
  { click: clearRes, adjustedCount: st9.adjustedCount, tagCount: st9.tagCount },
);
check(
  "清除后按钮变灰（disabled）",
  st9.buttons.clear?.disabled === true,
  st9.buttons.clear,
);

/* ---------- 10) 导出：原生保存对话框 CDP 点不到，只断言按钮可用 ---------- */
const stFinal = await readState();
check(
  "「导出PDF」按钮存在且可用（原生对话框不在 CDP 覆盖范围，落章位置另用 verify-perpage-export.py 校验）",
  !!stFinal.buttons.export && stFinal.buttons.export.disabled === false,
  stFinal.buttons.export,
);

/* ---------- 11) 收尾截图 + 汇总 ---------- */
await snap("perpage-final");
console.log("\n==== SUMMARY ====");
console.log(results.map((r) => `${r.pass ? "PASS" : "FAIL"} ${r.name}`).join("\n"));
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} passed`);
if (passed < results.length) {
  console.log("未通过项：");
  for (const r of results.filter((x) => !x.pass)) console.log(`  - ${r.name}  ${JSON.stringify(r.detail ?? null)}`);
}
console.log("\n提示：本脚本不驱动导出（Tauri 原生保存对话框无法由 CDP 操作）。");
console.log("      请用界面导出 PDF 后另跑：");
console.log("      py scripts/verify-perpage-export.py <导出的.pdf> --expect 1:70,80 2:70,80 3:70,80");
ws.close();
process.exitCode = passed === results.length ? 0 : 1;
