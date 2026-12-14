// 验收后端 Word -> PDF 转换链路。
//
// 为什么不写成 cargo test：本机是 gnu 工具链，test 可执行拿不到 Common-Controls
// manifest，一跑就是 0xC0000139（STATUS_ENTRYPOINT_NOT_FOUND），跟业务无关。
// 所以改成对真实应用打 CDP，直接调后端命令，测的还是用户按下去的那条路径。
//
// 用法：
//   1) 先带远程调试端口起应用：
//      $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9223'
//      .\release\合同章工具.exe
//   2) node scripts/cdp-convert-check.mjs D:\path\to\probe.docx
import { existsSync, statSync } from "node:fs";

const PORT = Number(process.env.CDP_PORT || 9223);
const file = process.argv[2];
if (!file) {
  console.error("用法: node scripts/cdp-convert-check.mjs <docx 路径>");
  process.exit(2);
}

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const page = list.find((t) => t.type === "page");
if (!page) throw new Error("没有找到 page target，应用起了吗？端口对得上吗？");

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});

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

const expr = `window.__TAURI_INTERNALS__.invoke('convert_word_to_pdf', ${JSON.stringify({ path: file })})`;
const r = await send("Runtime.evaluate", {
  expression: expr,
  awaitPromise: true,
  returnByValue: true,
});
ws.close();

if (r.result?.exceptionDetails) {
  console.error("FAIL 后端抛出异常：", JSON.stringify(r.result.exceptionDetails, null, 2));
  process.exit(1);
}

const pdf = r.result?.result?.value;
if (typeof pdf !== "string" || !pdf) {
  console.error("FAIL 返回值不是路径：", JSON.stringify(r.result?.result ?? r.result));
  process.exit(1);
}
if (!existsSync(pdf)) {
  console.error("FAIL 返回的 PDF 不存在：", pdf);
  process.exit(1);
}
const size = statSync(pdf).size;
if (size < 1000) {
  console.error("FAIL PDF 太小，疑似空文件：", size, "字节");
  process.exit(1);
}
console.log("PASS Word->PDF", JSON.stringify({ pdf, size }, null, 2));
