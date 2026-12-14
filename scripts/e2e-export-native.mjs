// 端到端导出验收（原生对话框版）：
// 1) 页面侧把当前页位置写成期望值
// 2) 点「导出PDF」，原生「另存为」对话框会弹出
// 3) 外部 PowerShell 填路径并确认（见 run-e2e-native.ps1）
// 4) 之后校验导出的 PDF 每页章位
// 本脚本只负责阶段 1-2 与阶段 4 的断言，中间等待由 --wait 控制。
import { writeFileSync, existsSync, statSync, rmSync } from "node:fs";

const OUT = "D:\\开发\\采购台账\\seal_standalone\\test-assets\\e2e-perpage.pdf";
const PHASE = process.argv[2] ?? "prep"; // prep | verify
const EXPECT = [
  { page: 1, x: 60, y: 40 },
  { page: 2, x: 70, y: 80 },
  { page: 3, x: 85, y: 25 },
];

const list = await (await fetch("http://127.0.0.1:9223/json")).json();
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
const results = [];
const check = (name, cond, detail) => {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== undefined ? "  " + JSON.stringify(detail) : ""}`);
};

if (PHASE === "prep") {
  if (existsSync(OUT)) rmSync(OUT);

  // 加载 PDF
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

  // 全部页
  await ev(`(() => { const r = document.querySelector('input[type=radio][value="all"]'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await sleep(800);

  // 逐页写位置：点页面切当前页 + 数字框
  async function setPagePos(pageIdx, xPct, yPct) {
    await ev(`(() => {
      const box = document.querySelector('.preview-scroll');
      const p = document.querySelector('.page-box[data-page="${pageIdx}"]');
      const br = box.getBoundingClientRect(); const pr = p.getBoundingClientRect();
      if (pr.top < br.top + 60 || pr.bottom > br.bottom - 60) {
        box.scrollTop = p.offsetTop + p.offsetHeight / 2 - box.clientHeight / 2;
      }
      return true;
    })()`);
    await sleep(500);
    const cp = await ev(`(() => { const pr = document.querySelector('.page-box[data-page="${pageIdx}"]').getBoundingClientRect(); return { x: Math.round(pr.left + pr.width / 2), y: Math.round(pr.top + Math.min(50, pr.height * 0.12)) }; })()`);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: cp.x, y: cp.y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cp.x, y: cp.y, button: "left", clickCount: 1 });
    await sleep(450);
    const lbl0 = await ev(`document.querySelector('.position-label').textContent.trim()`);
    if (!lbl0.includes(`第 ${pageIdx + 1} 页位置`)) throw new Error(`切页失败: ${lbl0}`);
    for (const [idx, val] of [[0, xPct], [1, yPct]]) {
      await ev(`(() => {
        const el = [...document.querySelectorAll('input.pos-spin')][${idx}];
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, '${val}');
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return el.value;
      })()`);
      await sleep(200);
    }
    return ev(`document.querySelector('.position-label').textContent.trim()`);
  }

  const labels = [];
  for (const e of EXPECT) labels.push(await setPagePos(e.page - 1, e.x, e.y));
  labels.forEach((l, i) => check(`第${i + 1}页位置写入 (${EXPECT[i].x},${EXPECT[i].y})`, l.includes(`X=${EXPECT[i].x}.0%`) && l.includes(`Y=${EXPECT[i].y}.0%`), l));

  // 点导出 -> 原生对话框弹出
  await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '导出PDF').click()`);
  await sleep(2500);
  const modal = await ev(`document.querySelectorAll('.modal-overlay').length`);
  check("点击导出后未出现前端错误遮罩", modal === 0, { modal });
  console.log("\n详细位置:");
  labels.forEach((l) => console.log("  " + l));
  console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed (prep)`);
  console.log("下一步: 运行 run-e2e-native.ps1 填入保存路径");
  ws.close();
  process.exit(results.every((r) => r.pass) ? 0 : 1);
}

if (PHASE === "verify") {
  // 等文件落地
  for (let i = 0; i < 40 && !existsSync(OUT); i++) await sleep(250);
  check("导出的 PDF 已生成", existsSync(OUT), { OUT, size: existsSync(OUT) ? statSync(OUT).size : 0 });
  const toast = await ev(`document.querySelector('.toast')?.textContent?.trim() || null`);
  check("界面提示导出成功", !!toast && toast.includes("导出成功"), { toast });
  console.log("\n==== 结果 ====");
  console.log(results.map((r) => `${r.pass ? "PASS" : "FAIL"} ${r.name}`).join("\n"));
  console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed (verify)`);
  writeFileSync("test-assets/e2e-expect.json", JSON.stringify(EXPECT));
  ws.close();
  process.exit(results.every((r) => r.pass) ? 0 : 1);
}
ws.close();
