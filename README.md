# 合同章工具（seal-tool）

轻量级 Windows 桌面工具：把印章图片（含油墨做旧效果）盖到 PDF 上，支持普通章与骑缝章。

基于 **Tauri 2 + Vue 3 + TypeScript**，单文件 EXE 约 5MB、秒级启动（复用系统 WebView2）。

> ⚠️ 本工具不内置任何印章图片。首次使用请在「管理印章」中添加你自己的印章图片（透明背景 PNG 效果最佳）。印章图片仅保存在本机 `%APPDATA%`，不上传任何数据。请仅在获得合法授权的情况下使用本工具。

| 指标 | 值 |
|---|---|
| 单文件 EXE | ~5 MB |
| 冷启动 | ~0.5 秒 |
| 运行依赖 | Windows 10/11 自带 WebView2 |

## 功能

- **打开文件**：选择文件 / 按路径 / **直接拖拽文件进窗口**（PDF / Word / 图片）
  - Word（doc/docx）自动通过本机 Microsoft Word（COM）转 PDF，无 Word 时降级 LibreOffice
  - 图片（png/jpg/bmp）直接转 PDF
- **可视化定位**：PDF **连续滚动预览全部页面**，鼠标拖拽印章定位，可手动旋转转正页面（⟳/⟲/↺）
  - 默认「适页」（整页可见），可切「适宽」按宽度铺满，另有 25%~300% 缩放
  - 滚动到哪页就以该页为当前盖章页；点任意页面即切换，页码与「仅当前页」同步
  - 横向页（含 `/Rotate 90/180/270` 的扫描件）按页面自身旋转正确显示，不变形
  - 每页有印章显示时都能看到位置，方便核对
  - 仅渲染视口附近的页，滚远自动释放位图，长文档也不吃内存
- **逐页独立位置**（多页合同的核心便利）：每页的章位可以单独调整，互不影响
  - 直接拖动任意一页上的印章，只动那一页；也可以在参数区用 X/Y 数字框精确微调当前页
  - 单独调整过的页有蓝色描边与「已调整」角标，底部显示已调整页数
  - 「所有页同步」勾选后，拖动任一页 = 所有盖章页一起移动（多数合同其实用这个）
  - 「统一到所有页」把当前页位置套用到全部盖章页；「重置本页」让该页回到默认位；「清除单页调整」一次性清空
  - 导出时按每页各自的位置落章，百分比按该页自身显示尺寸换算，混合纸张尺寸的合同也不会串位
- **普通合同章**：支持仅当前页 / 全部页 / 指定页（如 `1,3` 或 `2-4`），大小 30%~200%、透明度 20%~100%
- **骑缝章**：跨页左右半章对开拼合、每页瀑布偏移（0~20mm/页）
- **印章做旧**：随机旋转、油墨噪声、磨损蚀点仿真；预览与导出共用同一张章，所见即所得
- **印章管理**：多枚印章、重命名、删除、默认章，持久化在 `%APPDATA%\com.sealtool.desktop\`
- **窗口记忆**：记住上次窗口大小与位置

## 安装

下载 Releases 里的 `合同章工具_2.1.1_x64-setup.exe`，双击安装。

| 项 | 值 |
|---|---|
| 安装位置 | `%LOCALAPPDATA%\合同章工具\`（**不需要管理员权限**） |
| 启动 | 开始菜单「合同章工具」；需要桌面图标就从开始菜单把它拖一个到桌面 |
| 卸载 | 设置 → 应用 → 合同章工具，或运行安装目录下的 `uninstall.exe` |
| 升级 | 直接装新版本覆盖即可，不丢数据 |
| 用户数据 | `%APPDATA%\com.sealtool.desktop\`（印章图片、默认章、窗口位置）。**卸载不删**，重装后印章还在 |

便携版仍在 `release\合同章工具.exe`（`build.bat` 产出），两者共用同一份印章库。

## 从源码构建

```bash
npm install           # 前端依赖
npm run tauri dev     # 开发模式（热更新）
build.bat             # 便携版：产出 release\合同章工具.exe
build-installer.bat   # 安装包：产出 bundle\nsis\合同章工具_<版本>_x64-setup.exe
```

要求：Node 18+、Rust（stable）、Windows 10/11。

### 本机构建脚本注意事项

`build.bat` 里固化了本机环境适配（换机器时需要调整）：

1. **MinGW binutils**：rustup 自带的 gnu 工具链在本机缺 `as` 等工具，脚本借用本机一个完整 mingw64 的 binutils 并把 PATH 收窄，避免混入其它 MinGW
2. **中文路径**：GNU binutils 在中文路径下生成导入库会失败，`CARGO_TARGET_DIR` 固定为纯 ASCII 路径
3. **单文件静态链接**：gnu 工具链默认动态依赖 `WebView2Loader.dll`；脚本把微软的 `WebView2LoaderStatic.lib` 伪装成 `libWebView2Loader.dll.a` 并补上 MSVC C++ 运行时兼容 shim（`scripts/msvc_compat.c`、`scripts/sec_cookie.c`）实现真单文件
4. 必须 `--features tauri/custom-protocol` 才会把前端资源嵌入 exe

5. **Windows manifest（关键，否则 exe 启动即崩）**：GUI 依赖库会导入 `comctl32.dll!TaskDialogIndirect`，该符号只存在于 Common Controls v6。若最终 exe 的 manifest 未声明 `Microsoft.Windows.Common-Controls` 依赖，加载器会绑定 System32 下的 v5，进程启动即 `0xC0000139`（找不到入口点），窗口都出不来。相关处理：
   - `src-tauri/build.rs` 用 `tauri_build::WindowsAttributes` 显式写入带 Common-Controls 的 manifest，并把图标先复制到 ASCII 的 `OUT_DIR` 再交给 `windres`（中文路径下 windres 读图标会失败）
   - MinGW 的 gcc specs 含 `%:if-exists(default-manifest.o%s)`，只要该文件存在就会被自动链接，与 Tauri 的 manifest 冲突（`ld: .rsrc merge failure: multiple non-default manifests`）。`scripts/manifest-guard.ps1` 在构建前遮蔽它、构建后恢复（本机有两套 mingw，脚本会一并处理）
   - 排查工具：`scripts/check-imports.ps1 -Exe <path>` 逐项校验本机能否解析 exe 的全部导入函数

6. **脚本编码**：`scripts/*.ps1` 必须存为 **UTF-8 with BOM**，否则 Windows PowerShell 5.1 会按 GBK 解析中文导致语法错误；`build.bat` 是 GBK，中文文件名交给 `scripts/install-release.ps1` 处理，避免 cmd 代码页写坏文件名

用 MSVC 工具链构建则没有上述问题，可直接 `npm run tauri build`。

### 调试技巧

- 启动前设环境变量 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223`，即可用 CDP 连 `http://127.0.0.1:9223/json` 调试前端（`scripts/cdp-diagnose.mjs` 是现成示例）
- `scripts/cdp-accept.mjs`：连续滚动预览的端到端验收（多页连排 / 滚动换页 / 点页切页 / 适页适宽 / 缩放）
- `scripts/cdp-perpage.mjs`：逐页独立位置的端到端验收（每页独立印章 / 拖动只影响本页 / 数字微调 / 同步开关 / 统一到所有页 / 清除单页调整）
- `scripts/cdp-perpage-lead.mjs`：同上但覆盖更全（21 项断言，含指定页范围、骑缝模式互不影响）
- `scripts/e2e-export-native.mjs` + `scripts/fill-save-dialog.ps1`：**完整导出链路验收**。CDP 无法点原生「另存为」对话框（Tauri 的 dialog 插件绕过 `__TAURI_INTERNALS__.invoke`，替换 IPC 无效），所以用 Win32 API 枚举对话框子控件、`WM_SETTEXT` 填路径、`WM_COMMAND` 点保存：
  ```bash
  node scripts/e2e-export-native.mjs prep
  pwsh -File scripts/fill-save-dialog.ps1 -Path <目标路径>
  node scripts/e2e-export-native.mjs verify
  py scripts/verify-perpage-export.py <目标路径> --expect 1:60,40 2:70,80 3:85,25
  ```
- `scripts/verify-perpage-stamp.mjs` + `scripts/verify-perpage-export.py`：离线校验逐页落章——前者按不同逐页位置生成 PDF，后者用 PyMuPDF 按红色像素质心核对每页章位是否与预期一致
- `scripts/cdp-aspect-check.mjs`：横向页变形检查（比对页面盒宽高比与 canvas 像素宽高比，不一致即为被 CSS 拉伸）
- `scripts/make-test-pdf.mjs` 造多页测试 PDF；`scripts/verify-export.mjs` 校验导出的盖章 PDF；`scripts/render-pdf.py` 把 PDF 渲染成 PNG 供肉眼核对

## 目录结构

```
├── src/                    # Vue 3 前端
│   ├── App.vue             # 主界面
│   ├── components/         # PdfPreview 连续滚动预览拖拽 / SealManager 印章管理
│   ├── lib/                # seal 做旧 / stamp 盖章坐标 / convert 转换 / backend IPC
│   └── styles.css
├── src-tauri/              # Rust 侧
│   ├── build.rs            # 注入 Windows manifest（Common Controls v6）
│   ├── src/seal_store.rs   # 印章库持久化
│   ├── src/window_state.rs # 窗口记忆
│   └── src/word_convert.rs # Word→PDF（COM 优先 / LibreOffice 兜底）
├── scripts/                # 构建辅助与调试脚本
├── build.bat               # 便携版一键构建
└── build-installer.bat     # 安装包构建（nsis）
```

## 杀软误报（重要）

这是自编译、无数字签名的中文名 exe。360 / 火绒这类靠云查杀 + 行为引擎判断的软件，第一次见到就拦。被拦过两次，而且**按文件哈希加白**——每重新编译一次，白名单就失效，得再手动加一遍。

已从源头拆掉两个主要诱因：

1. **不再拉 PowerShell 起 Word**。旧实现是
   `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$w = New-Object -ComObject Word.Application …"`，
   隐藏脚本解释器 + 代码走命令行不落地 + 绕过执行策略 + Office COM 打开文档再另存——行为链和宏病毒/文档投递类木马高度重合。现在改成进程内直接调 `IDispatch`（`src-tauri/src/word_convert.rs`），外部只看到「本程序让 Word 另存了一份 PDF」。
2. **改成安装版，目录固定**。可以一次性把**目录**加进白名单，之后升级不用再操作。

残余拦截按下面处理（一次性）：

- **弹窗时先别点「立即处理」**：选「信任」；已经删了的去 木马查杀 → 恢复区 恢复。
- **加白要加目录，别加文件**：360 安全卫士 → 木马查杀 → 白名单/信任区 → 添加目录 → `%LOCALAPPDATA%\合同章工具`。
- **让 360 云端放行这一版**：<https://open.soft.360.cn/report.php> 上传安装包 + 填邮箱，1~2 个工作日给结果。
- **开发机**额外可开：360 安全卫士 → 设置 → 安全防护中心 → 开发者模式，把编译输出目录（`D:\rustbuild\seal-tool\release`）加进信任列表，减少重编译时的弹窗。

**要彻底根治只有数字签名**：买一张正式代码签名证书（OV 约 1500~3000 元/年），签过名的 exe 360/Defender 基本不再拦。自签名证书没用，反而会多一条「未知签名」。

### 为什么只出 NSIS，不出 MSI

`tauri.conf.json` 里 `bundle.targets` 同时支持 `msi` 和 `nsis`。本机实测：`msi` 包里那个 exe 启动后只有空窗口、WebView2 起不来（`ChildProcess` 为空、调试端口不监听），`nsis` 包端到端跑通（安装 → 启动 → Word 转 PDF → 卸载无残留）。bundler 打 `msi` 时会往 exe 里写 bundle type 标记，这条链路和本机「gnu 工具链 + 静态 WebView2Loader shim」的组合不兼容，所以只发 NSIS。换 MSVC 工具链构建时可以重新试 MSI。

## 许可证

[MIT](./LICENSE)
