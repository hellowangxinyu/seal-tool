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
- **可视化定位**：PDF 逐页预览，鼠标拖拽印章定位，翻页浏览，可手动旋转转正页面（⟳/⟲/↺）
- **普通合同章**：支持仅当前页 / 全部页 / 指定页（如 `1,3` 或 `2-4`），大小 30%~200%、透明度 20%~100%
- **骑缝章**：跨页左右半章对开拼合、每页瀑布偏移（0~20mm/页）
- **印章做旧**：随机旋转、油墨噪声、磨损蚀点仿真；预览与导出共用同一张章，所见即所得
- **印章管理**：多枚印章、重命名、删除、默认章，持久化在 `%APPDATA%\com.sealtool.desktop\`
- **窗口记忆**：记住上次窗口大小与位置

## 预览

下载 [Releases](../../releases) 中的 `合同章工具.exe`，双击即可使用。

## 从源码构建

```bash
npm install        # 前端依赖
npm run tauri dev  # 开发模式（热更新）
build.bat          # 一键发布：产出 release\合同章工具.exe
```

要求：Node 18+、Rust（stable）、Windows 10/11。

### 本机构建脚本注意事项

`build.bat` 里固化了本机环境适配（换机器时需要调整）：

1. **MinGW binutils**：rustup 自带的 gnu 工具链在本机缺 `as` 等工具，脚本借用本机一个完整 mingw64 的 binutils 并把 PATH 收窄，避免混入其它 MinGW
2. **中文路径**：GNU binutils 在中文路径下生成导入库会失败，`CARGO_TARGET_DIR` 固定为纯 ASCII 路径
3. **单文件静态链接**：gnu 工具链默认动态依赖 `WebView2Loader.dll`；脚本把微软的 `WebView2LoaderStatic.lib` 伪装成 `libWebView2Loader.dll.a` 并补上 MSVC C++ 运行时兼容 shim（`scripts/msvc_compat.c`、`scripts/sec_cookie.c`）实现真单文件
4. 必须 `--features tauri/custom-protocol` 才会把前端资源嵌入 exe

用 MSVC 工具链构建则没有上述问题，可直接 `npm run tauri build`。

### 调试技巧

- 启动前设环境变量 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223`，即可用 CDP 连 `http://127.0.0.1:9223/json` 调试前端（`scripts/cdp-diagnose.mjs` 是现成示例）

## 目录结构

```
├── src/                    # Vue 3 前端
│   ├── App.vue             # 主界面
│   ├── components/         # PdfPreview 预览拖拽 / SealManager 印章管理
│   ├── lib/                # seal 做旧 / stamp 盖章坐标 / convert 转换 / backend IPC
│   └── styles.css
├── src-tauri/              # Rust 侧
│   ├── src/seal_store.rs   # 印章库持久化
│   ├── src/window_state.rs # 窗口记忆
│   └── src/word_convert.rs # Word→PDF（COM 优先 / LibreOffice 兜底）
├── scripts/                # 构建辅助与调试脚本
└── build.bat               # 一键构建
```

## 许可证

[MIT](./LICENSE)
