<template>
  <div class="app">
    <header class="app-header">
      <div class="app-title">🔴 合同章处理</div>
      <div class="app-sub">合同专用章电子盖章工具</div>
    </header>

    <main class="app-main">
      <!-- 文件与参数卡片 -->
      <section class="card">
        <div class="row">
          <button class="btn" @click="onSelectFile">选择文件</button>
          <button class="btn secondary" @click="pathInputOpen = true" title="按路径打开文件">按路径…</button>
          <span class="filename" :class="{ loaded: !!fileName }">
            {{ fileName || "未选择文件（支持拖拽 / 选择 / 按路径）" }}
          </span>
          <button class="btn page-btn" :disabled="!canNav" @click="prevPage">＜</button>
          <span class="page-label">{{ pageLabel }}</span>
          <button class="btn page-btn" :disabled="!canNav" @click="nextPage">＞</button>
          <button class="btn secondary rotate-btn" :disabled="!pdfBytes" @click="previewRef?.rotate(1)" title="顺时针旋转90°">⟳</button>
          <button class="btn secondary rotate-btn" :disabled="!pdfBytes" @click="previewRef?.rotate(-1)" title="逆时针旋转90°">⟲</button>
          <button class="btn secondary rotate-btn" :disabled="!pdfBytes" @click="previewRef?.rotateReset()" title="复位">↺</button>
        </div>

        <div class="row">
          <label class="field-label">印章</label>
          <select v-model="currentSealId" class="seal-select" @change="onSealChange">
            <option v-for="s in library.seals" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
          <button class="btn secondary" @click="managerOpen = true">管理印章…</button>
          <div class="spacer"></div>
          <label class="radio"><input type="radio" value="normal" v-model="mode" />普通合同章</label>
          <label class="radio"><input type="radio" value="qifeng" v-model="mode" />骑缝章</label>
        </div>

        <!-- 普通模式：盖到哪些页 -->
        <div class="row" v-show="mode === 'normal'">
          <label class="field-label">盖章页</label>
          <label class="radio"><input type="radio" value="current" v-model="pageScope" />仅当前页</label>
          <label class="radio"><input type="radio" value="all" v-model="pageScope" :disabled="pageCount < 2" />全部页</label>
          <label class="radio"><input type="radio" value="custom" v-model="pageScope" :disabled="pageCount < 2" />指定页</label>
          <input
            v-if="pageScope === 'custom'"
            v-model.trim="customPagesText"
            class="page-input"
            placeholder="如 1,3 或 2-4"
            :disabled="pageCount < 2"
          />
          <span v-if="pageScope === 'custom' && customPagesError" class="page-error">{{ customPagesError }}</span>
          <span v-else class="hint">共 {{ pageCount }} 页</span>
        </div>

        <div class="row">
          <label class="field-label">印章大小</label>
          <input type="range" min="30" max="200" step="1" v-model.number="sizePct" class="slider" />
          <span class="slider-val">{{ sizePct }}%</span>
          <div class="gap"></div>
          <label class="field-label">印章透明度</label>
          <input type="range" min="20" max="100" step="1" v-model.number="opacityPct" class="slider" />
          <span class="slider-val">{{ opacityPct }}%</span>
        </div>

        <div class="row" v-show="mode === 'qifeng'">
          <label class="field-label">骑缝偏移(mm/页)</label>
          <input type="number" min="0" max="20" step="1" v-model.number="qifengOffsetMm" class="spin" />
          <span class="hint">每页骑缝章向下偏移量</span>
        </div>
      </section>

      <!-- 预览卡片 -->
      <section class="card preview-card">
        <PdfPreview
          ref="previewRef"
          :seal-url="sealUrl"
          :seal-scale="sizePct / 100"
          :seal-opacity="opacityPct / 100"
          :qifeng="mode === 'qifeng'"
          @position="onPosition"
          @pages="onPagesChanged"
        />
      </section>

      <!-- 底部操作卡片 -->
      <section class="card row bottom-row">
        <span class="position-label">{{ positionLabel }}</span>
        <div class="spacer"></div>
        <button class="btn secondary" @click="previewRef?.resetPosition()">重置位置</button>
        <button class="btn danger" :disabled="!pdfBytes" @click="onExport">导出PDF</button>
      </section>
    </main>

    <footer class="status-bar">
      ● 支持普通合同章 / 骑缝章 · 印章图片保存在本机，不上传任何数据
    </footer>

    <!-- Word 转换遮罩 -->
    <div v-if="busyText" class="busy-overlay">
      <div class="busy-box">
        <div class="spinner"></div>
        <div>{{ busyText }}</div>
      </div>
    </div>

    <!-- 印章管理 -->
    <SealManager
      v-if="managerOpen"
      @close="managerOpen = false"
      @updated="onLibraryUpdated"
    />

    <!-- 按路径打开 -->
    <div v-if="pathInputOpen" class="modal-overlay" @click.self="pathInputOpen = false">
      <div class="modal-card path-card">
        <div class="modal-header">
          <h3>按路径打开文件</h3>
          <button class="icon-btn" @click="pathInputOpen = false">✕</button>
        </div>
        <input
          v-model="pathInputValue"
          class="path-input"
          placeholder="粘贴完整路径，如 D:\合同\xxx.pdf"
          @keyup.enter="onPathOpen"
          autofocus
        />
        <div class="modal-footer">
          <span class="hint">支持 PDF / Word / 图片</span>
          <button class="btn" @click="onPathOpen">打开</button>
        </div>
      </div>
    </div>

    <!-- 拖放悬停提示 -->
    <div v-if="dragOver" class="drop-overlay">
      <div class="drop-hint">📄 松开鼠标打开文件</div>
    </div>

    <!-- 轻提示 -->
    <div v-if="toast" class="toast" :class="toast.kind">{{ toast.text }}</div>
  </div>
</template>

<script setup lang="ts">
/**
 * 主界面：文件选择/转换 -> 预览拖拽定位 -> 导出盖章 PDF。
 * 印章库支持多枚 + 默认章，持久化在 %APPDATA%。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import PdfPreview from "./components/PdfPreview.vue";
import SealManager from "./components/SealManager.vue";
import * as backend from "./lib/backend";
import { decodeImage, generateSealImages, type SealImages } from "./lib/seal";
import { stampNormal, stampQifeng } from "./lib/stamp";
import { imageToPdf } from "./lib/convert";

const previewRef = ref<InstanceType<typeof PdfPreview> | null>(null);

/* ---------- 印章库 ---------- */
const library = ref<backend.Library>({ seals: [], default: null });
const currentSealId = ref("");
const managerOpen = ref(false);

const sealImagesCache = new Map<string, SealImages>();
const templateBitmaps = new Map<string, ImageBitmap>();

const sealUrl = ref<string | null>(null);

async function ensureSealImages(sealId: string): Promise<SealImages> {
  const cached = sealImagesCache.get(sealId);
  if (cached) return cached;
  let bmp = templateBitmaps.get(sealId);
  if (!bmp) {
    bmp = await decodeImage(await backend.getSealPng(sealId));
    templateBitmaps.set(sealId, bmp);
  }
  const imgs = await generateSealImages(bmp);
  sealImagesCache.set(sealId, imgs);
  return imgs;
}

async function selectSeal(id: string) {
  currentSealId.value = id;
  try {
    const imgs = await ensureSealImages(id);
    sealUrl.value = imgs.fullUrl;
  } catch (e) {
    console.error("生成印章失败", e);
    showToast(`生成印章失败: ${e}`, "error");
  }
}

function onSealChange() {
  if (currentSealId.value) selectSeal(currentSealId.value);
}

async function initLibrary() {
  const lib = await backend.listSeals();
  library.value = lib;
  if (lib.seals.length === 0) {
    // 首次运行：引导用户添加自己的印章图片
    managerOpen.value = true;
    showToast("请先添加一枚印章图片（透明背景 PNG 效果最佳）", "info");
    return;
  }
  await selectSeal(lib.default ?? lib.seals[0].id);
}

async function onLibraryUpdated(lib: backend.Library) {
  library.value = lib;
  if (lib.seals.length === 0) return;
  const ids = lib.seals.map((s) => s.id);
  if (!ids.includes(currentSealId.value)) {
    await selectSeal(lib.default ?? lib.seals[0].id);
  }
}

/* ---------- 文件加载 ---------- */
const pdfBytes = ref<Uint8Array | null>(null);
const fileName = ref("");
const originalStem = ref("");
const currentPage = ref(0);
const pageCount = ref(0);
const busyText = ref("");

const canNav = computed(() => pageCount.value > 1);
const pageLabel = computed(() =>
  pageCount.value > 0 ? `${currentPage.value + 1} / ${pageCount.value}` : "—",
);

async function onSelectFile() {
  const path = await openDialog({
    multiple: false,
    filters: [
      { name: "文档文件", extensions: ["pdf", "docx", "doc"] },
      { name: "图片文件", extensions: ["png", "jpg", "jpeg", "bmp"] },
    ],
  });
  if (!path) return;
  await loadFile(path);
}

/** 按路径打开文件对话框 */
const pathInputOpen = ref(false);
const pathInputValue = ref("");

async function onPathOpen() {
  const p = pathInputValue.value.trim();
  if (!p) return;
  pathInputOpen.value = false;
  await loadFile(p);
}

async function loadFile(path: string) {
  const lower = path.toLowerCase();
  const stem = path.replace(/\\/g, "/").split("/").pop()!.replace(/\.[^.]+$/, "");
  originalStem.value = stem;
  fileName.value = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

  try {
    let bytes: Uint8Array;
    if (lower.endsWith(".pdf")) {
      bytes = await backend.readFileBytes(path);
    } else if (lower.endsWith(".doc") || lower.endsWith(".docx")) {
      busyText.value = "正在通过 Word 转换文档…";
      try {
        const pdfPath = await backend.convertWordToPdf(path);
        bytes = await backend.readFileBytes(pdfPath);
      } finally {
        busyText.value = "";
      }
    } else if (/\.(png|jpg|jpeg|bmp)$/.test(lower)) {
      const ext = lower.slice(lower.lastIndexOf(".") + 1);
      bytes = await imageToPdf(await backend.readFileBytes(path), ext);
    } else {
      showToast("不支持的文件格式", "error");
      return;
    }
    await finishLoad(bytes);
  } catch (e) {
    busyText.value = "";
    showToast(`文件加载失败:\n${e}`, "error");
  }
}

async function finishLoad(bytes: Uint8Array) {
  pdfBytes.value = bytes;
  const pages = await previewRef.value!.loadPdf(bytes);
  currentPage.value = 0;
  pageCount.value = pages;
  pageScope.value = "current";
  customPagesText.value = "";
  customPagesError.value = "";

  if (mode.value === "qifeng" && pageCount.value < 2) {
    mode.value = "normal";
    showToast("骑缝章需要至少2页的文档，已切换为普通合同章", "info");
  }
}

function onPagesChanged(n: number) {
  pageCount.value = n;
}

/* ---------- 翻页 ---------- */
async function prevPage() {
  if (currentPage.value <= 0) return;
  currentPage.value -= 1;
  await previewRef.value?.setPage(currentPage.value);
}
async function nextPage() {
  if (currentPage.value >= pageCount.value - 1) return;
  currentPage.value += 1;
  await previewRef.value?.setPage(currentPage.value);
}

/* ---------- 位置 / 模式 / 参数 ---------- */
const mode = ref<"normal" | "qifeng">("normal");
const sizePct = ref(100);
const opacityPct = ref(70);
const qifengOffsetMm = ref(3);

/** 普通模式盖章范围 */
const pageScope = ref<"current" | "all" | "custom">("current");
const customPagesText = ref("");
const customPagesError = ref("");

function parsePageNums(text: string, total: number): number[] {
  const set = new Set<number>();
  for (const part of text.split(/[,，\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      let a = parseInt(m[1], 10);
      let b = parseInt(m[2], 10);
      if (a > b) [a, b] = [b, a];
      for (let p = a; p <= b; p++) if (p >= 1 && p <= total) set.add(p - 1);
    } else {
      const n = parseInt(part, 10);
      if (!isNaN(n) && n >= 1 && n <= total) set.add(n - 1);
    }
  }
  return [...set].sort((a, b) => a - b);
}

function currentPageNums(): number[] {
  if (pageScope.value === "all") return Array.from({ length: pageCount.value }, (_, i) => i);
  if (pageScope.value === "custom") return parsePageNums(customPagesText.value, pageCount.value);
  return [currentPage.value];
}

const posX = ref(70);
const posY = ref(80);

function onPosition(x: number, y: number) {
  posX.value = x;
  posY.value = y;
}

const positionLabel = computed(() =>
  mode.value === "qifeng"
    ? `位置: Y=${posY.value.toFixed(1)}%  (骑缝章固定右侧)`
    : `位置: X=${posX.value.toFixed(1)}%  Y=${posY.value.toFixed(1)}%`,
);

/* ---------- 导出 ---------- */
async function onExport() {
  if (!pdfBytes.value || !currentSealId.value) return;
  try {
    const imgs = await ensureSealImages(currentSealId.value);
    const pos = previewRef.value!.getPosition();
    const savePath = await saveDialog({
      defaultPath: `${originalStem.value || "已盖章"}_已盖章.pdf`,
      filters: [{ name: "PDF文件", extensions: ["pdf"] }],
    });
    if (!savePath) return;

    // 校验指定页
    customPagesError.value = "";
    if (mode.value === "normal" && pageScope.value === "custom") {
      if (!customPagesText.value.trim()) {
        customPagesError.value = "请输入页码";
        return;
      }
      const nums = parsePageNums(customPagesText.value, pageCount.value);
      if (nums.length === 0) {
        customPagesError.value = "页码无效";
        return;
      }
    }

    const common = {
      opacity: opacityPct.value / 100,
      sealScale: sizePct.value / 100,
    };

    busyText.value = "正在盖章导出…";
    let out: Uint8Array;
    try {
      if (mode.value === "qifeng") {
        out = await stampQifeng(pdfBytes.value, imgs.leftHalf, imgs.rightHalf, {
          ...common,
          yPct: pos.yPct,
          waterfallOffsetMm: qifengOffsetMm.value,
          userRot: previewRef.value?.userRot ?? 0,
        });
      } else {
        out = await stampNormal(pdfBytes.value, imgs.full, {
          ...common,
          pageNums: currentPageNums(),
          xPct: pos.xPct,
          yPct: pos.yPct,
          userRot: previewRef.value?.userRot ?? 0,
        });
      }
    } finally {
      busyText.value = "";
    }

    await backend.writeFileBytes(savePath, out);
    showToast(`导出成功: ${savePath}`, "success");
  } catch (e) {
    busyText.value = "";
    showToast(`导出失败:\n${e}`, "error");
  }
}

/* ---------- 轻提示 ---------- */
const toast = ref<{ text: string; kind: string } | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function showToast(text: string, kind: "success" | "error" | "info") {
  toast.value = { text, kind };
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = null), 4000);
}

/* ---------- 拖放打开（Tauri 原生拖放事件，提供文件路径，JS drop 事件不会触发） ---------- */
const dragOver = ref(false);
let unlistenDragDrop: (() => void) | null = null;

onMounted(async () => {
  initLibrary();
  // Tauri 的原生拖放代理拦截 OS 拖放并在此回调中给出文件路径；
  // JS 的 dragover/drop 事件不会触发（dragDropEnabled 默认开启）
  unlistenDragDrop = await getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type === "enter") {
      dragOver.value = event.payload.paths.length > 0;
    } else if (event.payload.type === "leave") {
      dragOver.value = false;
    } else if (event.payload.type === "drop") {
      dragOver.value = false;
      const path = event.payload.paths[0];
      if (path) loadFile(path);
    }
  });
});
onBeforeUnmount(() => {
  unlistenDragDrop?.();
});
</script>
