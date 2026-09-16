<template>
  <div ref="wrapRef" class="preview-wrap">
    <div v-if="!doc" class="preview-placeholder">请选择文件以预览</div>
    <canvas
      v-show="doc"
      ref="canvasRef"
      class="page-canvas"
    />

    <!-- 普通章：整章拖拽 -->
    <img
      v-if="doc && sealUrl && !qifeng"
      :src="sealUrl"
      class="seal-el"
      :class="{ dragging }"
      :style="sealStyle"
      draggable="false"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
    />

    <!-- 骑缝章：右半章固定右缘，只允许上下拖 -->
    <div
      v-if="doc && sealUrl && qifeng"
      class="seal-el seal-half-box"
      :class="{ dragging }"
      :style="halfBoxStyle"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
    >
      <img :src="sealUrl" :style="halfImgStyle" draggable="false" />
    </div>

    <div v-if="doc && pageCount > 1" class="page-badge" :style="badgeStyle">
      第 {{ currentPage + 1 }} / {{ pageCount }} 页
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * PDF 页面预览 + 印章拖拽定位。
 * 坐标换算与旧版 seal_preview.py 保持一致：
 * - 页面按 0.95 边距适配控件大小
 * - 印章显示尺寸 = 42mm(119pt) / 页宽pt * 显示宽px * 缩放
 * - 位置以页面百分比存储，预览与导出共用同一套数值
 */
import { computed, markRaw, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
// ?url 只引入资源地址字符串，不会提前加载 pdf.js 主库
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { SEAL_DIAMETER_PT } from "../lib/stamp";

const props = defineProps<{
  sealUrl: string | null;
  sealScale: number;
  sealOpacity: number;
  qifeng: boolean;
}>();

const emit = defineEmits<{
  position: [xPct: number, yPct: number];
  pages: [count: number];
}>();

const wrapRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

// pdf.js 的 PDFDocumentProxy 含 JS 私有字段，必须用 shallowRef + markRaw，
// 深度响应式 Proxy 会让 getPage() 抛 "Cannot read private member"
const doc = shallowRef<any>(null);
const currentPage = ref(0);
const pageCount = ref(0);
const pageWpt = ref(595);
const pageHpt = ref(842);
// 页面在控件中的显示区（CSS 像素）
const renderW = ref(0);
const renderH = ref(0);
const offsetX = ref(0);
const offsetY = ref(0);

const xPct = ref(70);
const yPct = ref(80);
const dragging = ref(false);
/** 预览手动转正角度（画布按此重绘为转正后的真实尺寸） */
const userRot = ref<0 | 90 | 180 | 270>(0);

async function rotate(dir: 1 | -1) {
  userRot.value = ((((userRot.value + dir * 90) % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  await renderPage(); // 重绘为转正后的尺寸并重新适配居中
}
async function rotateReset() {
  userRot.value = 0;
  await renderPage();
}

let pdfjsLib: typeof import("pdfjs-dist") | null = null;
let dragOffsetX = 0;
let dragOffsetY = 0;
let resizeObserver: ResizeObserver | null = null;
/** 骑缝模式下整份文档统一几何：每页视口尺寸可能不同，取最小保证跨页拼合一致 */
let unifiedWpt = 0;
let unifiedHpt = 0;

async function ensurePdfjs() {
  if (!pdfjsLib) {
    pdfjsLib = await import("pdfjs-dist");
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
  }
  return pdfjsLib;
}

/** 计算页面适配区域 */
function fit() {
  const wrap = wrapRef.value;
  if (!wrap) return;
  const availW = wrap.clientWidth;
  const availH = wrap.clientHeight;
  const scale = Math.min(availW / pageWpt.value, availH / pageHpt.value) * 0.95;
  renderW.value = pageWpt.value * scale;
  renderH.value = pageHpt.value * scale;
  offsetX.value = (availW - renderW.value) / 2;
  offsetY.value = (availH - renderH.value) / 2;
}

async function renderPage() {
  if (!doc.value || !canvasRef.value) return;
  try {
    const page = await doc.value.getPage(currentPage.value + 1);
    const v1 = page.getViewport({ scale: 1, rotation: userRot.value });
    if (props.qifeng && unifiedWpt > 0) {
      // 骑缝：整份文档统一用最小尺寸，保证左右半章跨页拼合一致
      pageWpt.value = unifiedWpt;
      pageHpt.value = unifiedHpt;
    } else {
      pageWpt.value = v1.width;
      pageHpt.value = v1.height;
    }
    fit();
    const dpr = window.devicePixelRatio || 1;
    const scale = (renderW.value / pageWpt.value) * dpr;
    const viewport = page.getViewport({ scale, rotation: userRot.value });
    const canvas = canvasRef.value;
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    canvas.style.width = `${renderW.value}px`;
    canvas.style.height = `${renderH.value}px`;
    // canvas 必须定位到居中偏移处，与印章叠加层的几何基准一致
    canvas.style.left = `${offsetX.value}px`;
    canvas.style.top = `${offsetY.value}px`;
    await page.render({
      canvasContext: canvas.getContext("2d")!,
      viewport,
    }).promise;
  } catch (e) {
    console.error("渲染页面失败", e);
  }
}

async function loadPdf(bytes: Uint8Array) {
  const lib = await ensurePdfjs();
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes); // pdf.js 会转移 Buffer，必须复制
  const loaded = await lib.getDocument({ data: copy }).promise;
  doc.value = markRaw(loaded);
  pageCount.value = loaded.numPages;
  currentPage.value = 0;
  userRot.value = 0;
  // 预取所有页视口，计算骑缝统一几何（最小宽×最小高）
  unifiedWpt = Infinity;
  unifiedHpt = Infinity;
  for (let i = 1; i <= loaded.numPages; i++) {
    const p = await loaded.getPage(i);
    const v = p.getViewport({ scale: 1 });
    unifiedWpt = Math.min(unifiedWpt, v.width);
    unifiedHpt = Math.min(unifiedHpt, v.height);
  }
  await renderPage(); // renderPage 内部会按当前页 fit
  emit("pages", pageCount.value);
  return pageCount.value;
}

async function setPage(i: number) {
  if (i < 0 || i >= pageCount.value) return;
  currentPage.value = i;
  await renderPage();
}

function resetPosition() {
  if (props.qifeng) {
    xPct.value = 95;
    yPct.value = 50;
  } else {
    xPct.value = 70;
    yPct.value = 80;
  }
  emit("position", xPct.value, yPct.value);
}

function getPosition() {
  return { xPct: xPct.value, yPct: yPct.value };
}

defineExpose({ loadPdf, setPage, resetPosition, getPosition, rotate, rotateReset, userRot });

/* ---------- 印章几何 ---------- */

/** 普通章边长 px（含旧版的 20px 下限 / 页面一半上限钳制） */
const sealSize = computed(() => {
  const raw = SEAL_DIAMETER_PT * (renderW.value / pageWpt.value) * props.sealScale;
  return Math.max(20, Math.min(raw, Math.min(renderW.value, renderH.value) * 0.5));
});

const sealStyle = computed(() => {
  const s = sealSize.value;
  const cx = offsetX.value + (renderW.value * xPct.value) / 100;
  const cy = offsetY.value + (renderH.value * yPct.value) / 100;
  return {
    left: `${cx - s / 2}px`,
    top: `${cy - s / 2}px`,
    width: `${s}px`,
    height: `${s}px`,
    opacity: props.sealOpacity,
  };
});

/** 骑缝章半章：高 = 章径，宽 = 高/2，右缘贴页面右侧留 2% 边距 */
const halfSize = computed(() => {
  const raw = SEAL_DIAMETER_PT * (renderW.value / pageWpt.value) * props.sealScale;
  const h = Math.max(20, Math.min(raw, renderH.value * 0.5));
  return { w: h / 2, h };
});

const halfBoxStyle = computed(() => {
  const { w, h } = halfSize.value;
  const cx = offsetX.value + renderW.value - renderW.value * 0.02;
  const cy = offsetY.value + (renderH.value * yPct.value) / 100;
  return {
    left: `${cx - w}px`,
    top: `${cy - h / 2}px`,
    width: `${w}px`,
    height: `${h}px`,
    opacity: props.sealOpacity,
  };
});

const halfImgStyle = computed(() => {
  const { h } = halfSize.value;
  return {
    width: `${h}px`,
    height: `${h}px`,
    marginLeft: `-${h / 2}px`,
  };
});

const badgeStyle = computed(() => ({
  left: `${offsetX.value}px`,
  top: `${offsetY.value}px`,
  width: `${renderW.value}px`,
}));

/* ---------- 拖拽 ---------- */

function pagePoint(ev: PointerEvent) {
  const wrap = wrapRef.value!;
  const rect = wrap.getBoundingClientRect();
  return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
}

function sealRect() {
  if (props.qifeng) {
    const { w, h } = halfSize.value;
    const cx = offsetX.value + renderW.value - renderW.value * 0.02;
    const cy = offsetY.value + (renderH.value * yPct.value) / 100;
    return { cx, cy, w, h };
  }
  const s = sealSize.value;
  const cx = offsetX.value + (renderW.value * xPct.value) / 100;
  const cy = offsetY.value + (renderH.value * yPct.value) / 100;
  return { cx, cy, w: s, h: s };
}

function onPointerDown(ev: PointerEvent) {
  if (ev.button !== 0) return;
  const r = sealRect();
  const p = pagePoint(ev);
  const inside =
    p.x >= r.cx - r.w / 2 && p.x <= r.cx + r.w / 2 &&
    p.y >= r.cy - r.h / 2 && p.y <= r.cy + r.h / 2;
  if (!inside) return;
  dragging.value = true;
  dragOffsetX = p.x - r.cx;
  dragOffsetY = p.y - r.cy;
  (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
  ev.preventDefault();
}

function onPointerMove(ev: PointerEvent) {
  if (!dragging.value) return;
  const p = pagePoint(ev);
  let cx = p.x - dragOffsetX;
  let cy = p.y - dragOffsetY;

  if (props.qifeng) {
    const { h } = halfSize.value;
    // 骑缝章锁 X，仅允许调整 Y
    cy = Math.max(offsetY.value + h / 2, Math.min(offsetY.value + renderH.value - h / 2, cy));
    yPct.value = Math.max(0, Math.min(100, ((cy - offsetY.value) / renderH.value) * 100));
  } else {
    const s = sealSize.value;
    cx = Math.max(offsetX.value + s / 2, Math.min(offsetX.value + renderW.value - s / 2, cx));
    cy = Math.max(offsetY.value + s / 2, Math.min(offsetY.value + renderH.value - s / 2, cy));
    xPct.value = Math.max(0, Math.min(100, ((cx - offsetX.value) / renderW.value) * 100));
    yPct.value = Math.max(0, Math.min(100, ((cy - offsetY.value) / renderH.value) * 100));
  }
  emit("position", xPct.value, yPct.value);
}

function onPointerUp(ev: PointerEvent) {
  if (!dragging.value) return;
  dragging.value = false;
  try {
    (ev.target as HTMLElement).releasePointerCapture(ev.pointerId);
  } catch {
    /* 忽略 */
  }
}

/* ---------- 生命周期 ---------- */

onMounted(() => {
  resizeObserver = new ResizeObserver(() => {
    if (!doc.value) return;
    renderPage();
  });
  if (wrapRef.value) resizeObserver.observe(wrapRef.value);
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  doc.value?.destroy?.();
});

watch(
  () => props.qifeng,
  () => {
    // 模式切换后重置到该模式的默认位置（与旧版一致）
    resetPosition();
    if (doc.value) renderPage(); // 骑缝/普通切换后按对应几何重绘
  },
);
</script>
