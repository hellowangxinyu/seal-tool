<template>
  <div ref="wrapRef" class="preview-wrap">
    <div v-if="!doc" class="preview-placeholder">请选择文件以预览</div>

    <!-- 连续滚动：全部页竖向连排，滚到哪页就盖哪页 -->
    <div v-show="doc" ref="scrollRef" class="preview-scroll" @scroll.passive="onScroll">
      <div
        v-for="(b, i) in boxes"
        :key="i"
        :data-page="i"
        :ref="(el) => setPageEl(i, el as HTMLElement | null)"
        class="page-box"
        :class="{ active: i === currentPage }"
        :style="{ width: `${b.cssW}px`, height: `${b.cssH}px` }"
        @pointerdown="onPagePointerDown(i, $event)"
      >
        <canvas :ref="(el) => setCanvasRef(i, el as HTMLCanvasElement | null)" class="page-canvas" />
        <div v-if="!rendered.has(i)" class="page-ph">第 {{ i + 1 }} 页</div>
        <div class="page-no">{{ i + 1 }}</div>

        <!-- 每页独立印章：普通章任意盖章页都可单独拖动 -->
        <img
          v-if="doc && sealUrl && !qifeng && stampedPages.includes(i)"
          :src="sealUrl"
          class="seal-el"
          :class="{ dragging: draggingPage === i, active: i === currentPage, adjusted: isAdjusted(i) }"
          :style="sealStyle(i)"
          draggable="false"
          :title="isAdjusted(i) ? `第${i + 1}页已单独调整` : `第${i + 1}页，拖动可单独调整`"
          @pointerdown="onPointerDown(i, $event)"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
        />

        <!-- 当前页骑缝章：右半章固定右缘，只允许上下拖 -->
        <div
          v-if="doc && sealUrl && qifeng && i === currentPage"
          class="seal-el seal-half-box"
          :class="{ dragging }"
          :style="halfBoxStyle(i)"
          @pointerdown="onPointerDown(i, $event)"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
        >
          <img :src="sealUrl" :style="halfImgStyle(i)" draggable="false" />
        </div>

        <!-- 已单独调整的页：角标 -->
        <div v-if="!qifeng && isAdjusted(i)" class="page-adjusted-tag">已调整</div>
      </div>
    </div>

    <!-- 缩放工具条 -->
    <div v-if="doc" class="preview-tools">
      <button :class="{ on: fit === 'page' }" @click="setFit('page')" title="整页可见">适页</button>
      <button :class="{ on: fit === 'width' }" @click="setFit('width')" title="按宽度铺满">适宽</button>
      <span class="sep"></span>
      <button @click="zoomBy(-1)" title="缩小">−</button>
      <span class="zoom-val">{{ Math.round(zoom * 100) }}%</span>
      <button @click="zoomBy(1)" title="放大">＋</button>
    </div>

    <div v-if="doc" class="preview-hint">
      滚轮浏览全部 {{ pageCount }} 页 · 点页面切换盖章页 · 拖动任意一页的印章可单独调整该页位置
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * PDF 连续滚动预览 + 印章拖拽定位。
 * 坐标换算与旧版 seal_preview.py / 原单页实现一致：
 * - 页面竖向连排，可整页适配或按宽度铺满，另有 25%~300% 缩放
 * - 印章显示尺寸 = 42mm(119pt) / 页宽pt * 页面显示宽px * 缩放
 * - 位置以页面百分比存储，预览与导出共用同一套数值
 * 渲染按需进行（IntersectionObserver），滚远即释放位图避免多页占满内存。
 *
 * 位置来源（普通章）：App 持有 basePos（默认/统一位置）与 pagePos（单页覆盖），
 * 本组件只做受控显示，拖动时 emit position(pageIndex, xPct, yPct) 由 App 决定写哪一层。
 */
import {
  computed,
  markRaw,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch,
} from "vue";
// ?url 只引入资源地址字符串，不会提前加载 pdf.js 主库
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { SEAL_DIAMETER_PT } from "../lib/stamp";

const props = defineProps<{
  sealUrl: string | null;
  sealScale: number;
  sealOpacity: number;
  qifeng: boolean;
  /** 本次要盖章的页（0 起始），普通章每页各自独立定位 */
  stampedPages: number[];
  /** 单独调整过的页位置（0 起始页 -> 百分比） */
  pagePos: Record<number, { xPct: number; yPct: number }>;
  /** 默认位置（未单独调整的页用这个） */
  basePos: { xPct: number; yPct: number };
}>();

const emit = defineEmits<{
  /** 某页印章被拖动（骑缝章只用 yPct） */
  position: [pageIndex: number, xPct: number, yPct: number];
  pages: [count: number];
  /** 当前页变化（滚动或点击） */
  pageChange: [index: number];
}>();

const wrapRef = ref<HTMLDivElement | null>(null);
const scrollRef = ref<HTMLDivElement | null>(null);

// pdf.js 的 PDFDocumentProxy 含 JS 私有字段，必须用 shallowRef + markRaw，
// 深度响应式 Proxy 会让 getPage() 抛 "Cannot read private member"
const doc = shallowRef<any>(null);
const currentPage = ref(0);
const pageCount = ref(0);
/** 每页原始视口（未手动旋转） */
const pageSizes = ref<{ wpt: number; hpt: number }[]>([]);
/**
 * 每页 PDF 自身声明的旋转角（/Rotate）。
 * 关键：调用 getViewport 时只要传了 rotation 参数就会【覆盖】页面自带旋转，
 * 传 0 等于把横向扫描件强行按竖向渲染，再被 CSS 拉伸进横向盒子 → 画面压扁变形。
 * 因此渲染时必须用「页面自带旋转 + 手动旋转」，不能只传手动角度。
 */
const pageRots = ref<number[]>([]);
/** 滚动容器可用尺寸（px） */
const availW = ref(0);
const availH = ref(0);

/** 骑缝章位置（仅 Y 可变，X 固定右缘） */
const qifengX = ref(95);
const qifengY = ref(50);
const dragging = ref(false);
/** 正在拖动的页（普通章逐页独立） */
const draggingPage = ref<number | null>(null);
/** 预览手动转正角度（所有页统一按此重绘） */
const userRot = ref<0 | 90 | 180 | 270>(0);

/** 适配方式：整页可见 / 按宽度铺满；在此之上再叠加 zoom */
const fit = ref<"page" | "width">("page");
const zoom = ref(1);
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 3;

let pdfjsLib: typeof import("pdfjs-dist") | null = null;
let resizeObserver: ResizeObserver | null = null;
let io: IntersectionObserver | null = null;
/** 骑缝模式下整份文档统一几何：每页视口尺寸可能不同，取最小保证跨页拼合一致 */
let unifiedWpt = 0;
let unifiedHpt = 0;
/** 已经取到真实尺寸的页（0 起始）；未取到的页先用首页尺寸占位 */
const sizeLoaded = new Set<number>();

const canvasEls = new Map<number, HTMLCanvasElement>();
const pageEls = new Map<number, HTMLElement>();
/** 已渲染的页 */
const rendered = reactive(new Set<number>());
const inflight = new Set<number>();
/** 每页渲染记录所属版面代际 */
const renderedKey = new Map<number, number>();
/** 版面代际：尺寸/旋转/缩放变化后自增，丢弃过期渲染 */
let layoutGen = 0;
let renderChain: Promise<void> = Promise.resolve();
let resizeTimer: ReturnType<typeof setTimeout> | null = null;
let scrollRaf = 0;

async function ensurePdfjs() {
  if (!pdfjsLib) {
    pdfjsLib = await import("pdfjs-dist");
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
  }
  return pdfjsLib;
}

/* ---------- 版面几何 ---------- */

/** 第 i 页的显示尺寸（pt，已含手动旋转；骑缝模式统一取最小页） */
function geomOf(i: number): { wpt: number; hpt: number } {
  let w = pageSizes.value[i]?.wpt ?? 595;
  let h = pageSizes.value[i]?.hpt ?? 842;
  if (props.qifeng && unifiedWpt > 0) {
    w = unifiedWpt;
    h = unifiedHpt;
  }
  const swap = userRot.value === 90 || userRot.value === 270;
  return swap ? { wpt: h, hpt: w } : { wpt: w, hpt: h };
}

/** 每页的显示盒尺寸（CSS px）与 px/pt 比例 */
const boxes = computed(() =>
  pageSizes.value.map((_, i) => {
    const g = geomOf(i);
    const baseW = Math.max(160, availW.value - 28); // 左右留白
    const baseH = Math.max(160, availH.value - 24);
    let w = baseW;
    if (fit.value === "page") {
      // 整页可见：宽度不能超过「按高度算出的宽度」
      w = Math.min(baseW, (baseH * g.wpt) / g.hpt);
    }
    w = Math.max(120, Math.min(w * zoom.value, baseW * 4));
    const scale = w / g.wpt;
    return { cssW: w, cssH: g.hpt * scale, wpt: g.wpt, hpt: g.hpt, scale };
  }),
);

/* ---------- 按需渲染 ---------- */

function setCanvasRef(i: number, el: HTMLCanvasElement | null) {
  if (el) canvasEls.set(i, el);
  else canvasEls.delete(i);
}
function setPageEl(i: number, el: HTMLElement | null) {
  if (el) pageEls.set(i, el);
  else pageEls.delete(i);
}

function schedule(i: number) {
  const gen = layoutGen;
  renderChain = renderChain
    .then(async () => {
      if (gen !== layoutGen) return;
      await renderOne(i, gen);
    })
    .catch(() => {
      /* 单页失败不影响其余页 */
    });
}

async function renderOne(i: number, gen: number) {
  if (!doc.value) return;
  const canvas = canvasEls.get(i);
  const b = boxes.value[i];
  if (!canvas || !b) return;
  if (renderedKey.get(i) === gen) return; // 本代已渲染
  inflight.add(i);
  try {
    const page = await doc.value.getPage(i + 1);
    if (gen !== layoutGen) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // 必须叠加页面自带旋转：只传 userRot 会覆盖 /Rotate，横向页会被渲染成竖向后被拉伸变形
    const baseRot = pageRots.value[i] ?? 0;
    const totalRot = (((Math.round(baseRot) + userRot.value) % 360) + 360) % 360;
    const viewport = page.getViewport({ scale: b.scale * dpr, rotation: totalRot });
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    // 自检：canvas 像素比例应与容器盒一致。不一致时 .page-canvas 的 100% 拉伸会显示成变形，
    // 正常路径下两者都由 b.scale 推出、恒等；有偏差就说明几何源头不一致，留下痕迹便于排查。
    if (Math.abs(canvas.width / canvas.height - b.cssW / b.cssH) > 0.01) {
      console.warn(
        `[PdfPreview] 第${i + 1}页比例不一致: canvas ${canvas.width}x${canvas.height} ` +
          `(${(canvas.width / canvas.height).toFixed(3)}) vs 盒 ${b.cssW.toFixed(1)}x${b.cssH.toFixed(1)} ` +
          `(${(b.cssW / b.cssH).toFixed(3)})，rot=${totalRot} baseRot=${baseRot} scale=${b.scale.toFixed(4)}`,
      );
    }
    await page.render({ canvasContext: canvas.getContext("2d")!, viewport }).promise;
    if (gen !== layoutGen) return;
    renderedKey.set(i, gen);
    rendered.add(i);
  } catch {
    // 尺寸变化/滚动过快时 pdf.js 会中断渲染，忽略即可
    rendered.delete(i);
  } finally {
    inflight.delete(i);
  }
}

function free(i: number) {
  if (inflight.has(i)) return;
  const canvas = canvasEls.get(i);
  if (!canvas || canvas.width === 0) return;
  canvas.width = 0;
  canvas.height = 0;
  renderedKey.delete(i);
  rendered.delete(i);
}

/** 版面变化：作废全部渲染并重排可见页 */
function invalidate(immediate = false) {
  layoutGen += 1;
  renderedKey.clear();
  rendered.clear();
  const run = () => {
    const top = scrollRef.value?.scrollTop ?? 0;
    const vh = scrollRef.value?.clientHeight ?? 800;
    for (const [i, el] of pageEls) {
      const offTop = el.offsetTop;
      const offBottom = offTop + el.offsetHeight;
      // 视口 ± 一屏内的页重绘
      if (offBottom > top - vh && offTop < top + vh * 2) schedule(i);
    }
  };
  if (immediate) run();
  else {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(run, 120);
  }
}

/* ---------- 加载 ---------- */

async function loadPdf(bytes: Uint8Array) {
  const lib = await ensurePdfjs();
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes); // pdf.js 会转移 Buffer，必须复制
  const loaded = await lib.getDocument({ data: copy }).promise;
  doc.value?.destroy?.();
  doc.value = markRaw(loaded);
  pageCount.value = loaded.numPages;
  currentPage.value = 0;
  userRot.value = 0;

  // 先只解析首页拿尺寸，其余页懒加载：几百页的 PDF 一次性把所有页 getPage() 会连续
  // 分配大量解析结构，遇到超大扫描件容易把 WebView2 内存顶到极限（表现为整机卡死）。
  // 先用首页尺寸占位，滚动到哪页再补真实尺寸。
  const first = await loaded.getPage(1);
  const fv = first.getViewport({ scale: 1 });
  unifiedWpt = fv.width;
  unifiedHpt = fv.height;
  pageSizes.value = Array.from({ length: loaded.numPages }, () => ({ wpt: fv.width, hpt: fv.height }));
  pageRots.value = Array.from({ length: loaded.numPages }, () => first.rotate ?? 0);
  sizeLoaded.add(0);

  // 后台慢慢补全其余页的真实尺寸（不阻塞首屏）
  void fillSizesInBackground(loaded);

  layoutGen += 1;
  renderedKey.clear();
  rendered.clear();
  await nextTick();
  measure();
  observePages();
  if (scrollRef.value) scrollRef.value.scrollTop = 0;
  emit("pages", pageCount.value);
  emit("pageChange", 0);
  return pageCount.value;
}

/**
 * 后台逐页补全真实尺寸。
 *
 * 为什么要这样：以前是在 loadPdf 里 for 循环把所有页 getPage() 一遍。几十页还行，
 * 上百页的超大扫描件会连续创建解析对象，WebView2 内存一路顶上去，最坏直接把整机拖到卡死。
 * 现在改成每次只取一页、取完就让出主线程，并且只改 pageSizes 不触发重渲染。
 */
async function fillSizesInBackground(loaded: Awaited<ReturnType<Awaited<ReturnType<typeof ensurePdfjs>>["getDocument"]>["promise"]>) {
  const total = loaded.numPages;
  if (total <= 1) return;
  for (let i = 2; i <= total; i++) {
    if (doc.value !== (loaded as unknown as typeof doc.value)) return; // 期间换了文档
    try {
      const p = await loaded.getPage(i);
      const v = p.getViewport({ scale: 1 });
      const wpt = v.width;
      const hpt = v.height;
      if (props.qifeng) {
        unifiedWpt = Math.min(unifiedWpt, wpt);
        unifiedHpt = Math.min(unifiedHpt, hpt);
      }
      const cur = pageSizes.value[i - 1];
      // 尺寸确实不同才写回，避免无谓的响应式触发
      if (!cur || Math.abs(cur.wpt - wpt) > 0.5 || Math.abs(cur.hpt - hpt) > 0.5) {
        pageSizes.value[i - 1] = { wpt, hpt };
        pageRots.value[i - 1] = p.rotate ?? 0;
      }
      sizeLoaded.add(i - 1);
      p.cleanup?.();
    } catch {
      /* 单页失败不影响其余 */
    }
    // 让出主线程，保证 UI 和渲染不被长任务卡住
    await new Promise((r) => setTimeout(r, 0));
  }
  // 尺寸补齐后重排一次，长文档滚动位置才准
  if (doc.value === (loaded as unknown as typeof doc.value)) invalidate();
}

function measure() {
  const el = scrollRef.value;
  if (!el) return;
  if (el.clientWidth > 0) availW.value = el.clientWidth;
  if (el.clientHeight > 0) availH.value = el.clientHeight;
}

function observePages() {
  io?.disconnect();
  if (typeof IntersectionObserver === "undefined") return;
  io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const i = Number((e.target as HTMLElement).dataset.page);
        if (Number.isNaN(i)) continue;
        if (e.isIntersecting) schedule(i);
        else free(i);
      }
    },
    { root: scrollRef.value, rootMargin: "200px 0px" },
  );
  for (const el of pageEls.values()) io.observe(el);
}

/* ---------- 翻页 / 滚动 ---------- */

function setCurrent(i: number) {
  if (i < 0 || i >= pageCount.value || i === currentPage.value) return;
  currentPage.value = i;
  emit("pageChange", i);
}

/** 滚动到指定页（顶部对齐） */
async function goTo(i: number) {
  if (i < 0 || i >= pageCount.value) return;
  setCurrent(i);
  const el = pageEls.get(i);
  const box = scrollRef.value;
  if (!el || !box) return;
  box.scrollTo({ top: Math.max(0, el.offsetTop - 8), behavior: "smooth" });
}

/** 滚动时按「最接近视口中心的页」更新当前页 */
function onScroll() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    const box = scrollRef.value;
    if (!box || dragging.value) return;
    const mid = box.scrollTop + box.clientHeight / 2;
    let best = currentPage.value;
    let bestD = Infinity;
    for (const [i, el] of pageEls) {
      const c = el.offsetTop + el.offsetHeight / 2;
      const d = Math.abs(c - mid);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    setCurrent(best);
  });
}

/** 点页面任意位置即把该页设为「当前盖章页」 */
function onPagePointerDown(i: number, ev: PointerEvent) {
  if (ev.button !== 0) return;
  setCurrent(i);
}

/* ---------- 位置 ---------- */

/** 第 i 页实际生效的位置：单页覆盖优先，否则用默认位置 */
function posOf(i: number): { xPct: number; yPct: number } {
  return props.pagePos[i] ?? props.basePos;
}

/** 该页是否被单独调整过 */
function isAdjusted(i: number) {
  return !!props.pagePos[i];
}

function resetPosition() {
  // 骑缝章：回到固定默认位（X 固定右缘，只有 Y 可调）
  qifengX.value = 95;
  qifengY.value = 50;
  emit("position", currentPage.value, qifengX.value, qifengY.value);
  return posOf(currentPage.value);
}

function getPosition() {
  if (props.qifeng) return { xPct: qifengX.value, yPct: qifengY.value };
  return posOf(currentPage.value);
}

async function rotate(dir: 1 | -1) {
  userRot.value = ((((userRot.value + dir * 90) % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  invalidate(true);
}
async function rotateReset() {
  userRot.value = 0;
  invalidate(true);
}

/* ---------- 缩放 ---------- */

function setFit(m: "page" | "width") {
  fit.value = m;
  zoom.value = 1;
  invalidate(true);
}
function zoomBy(dir: 1 | -1) {
  const step = 0.15;
  const next = Math.round((zoom.value + dir * step) * 100) / 100;
  zoom.value = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, next));
  invalidate(true);
}

defineExpose({ loadPdf, goTo, resetPosition, getPosition, rotate, rotateReset, userRot, setFit, zoomBy });

/* ---------- 印章几何 ---------- */

/** 第 i 页上印章边长 px（含 16px 下限 / 页面一半上限钳制） */
function sealSizeFor(i: number) {
  const b = boxes.value[i];
  if (!b) return 20;
  const raw = SEAL_DIAMETER_PT * b.scale * props.sealScale;
  return Math.max(16, Math.min(raw, Math.min(b.cssW, b.cssH) * 0.5));
}

function sealStyle(i: number) {
  const b = boxes.value[i];
  const s = sealSizeFor(i);
  const p = posOf(i);
  return {
    left: `${(b ? (b.cssW * p.xPct) / 100 : 0) - s / 2}px`,
    top: `${(b ? (b.cssH * p.yPct) / 100 : 0) - s / 2}px`,
    width: `${s}px`,
    height: `${s}px`,
    opacity: props.sealOpacity,
  };
}

/** 骑缝章半章：高 = 章径，宽 = 高/2，右缘贴页面右侧留 2% 边距 */
function halfBoxStyle(i: number) {
  const b = boxes.value[i];
  const s = sealSizeFor(i);
  const w = s / 2;
  return {
    left: `${(b ? b.cssW - b.cssW * 0.02 : 0) - w}px`,
    top: `${(b ? (b.cssH * qifengY.value) / 100 : 0) - s / 2}px`,
    width: `${w}px`,
    height: `${s}px`,
    opacity: props.sealOpacity,
  };
}

function halfImgStyle(i: number) {
  const s = sealSizeFor(i);
  return { width: `${s}px`, height: `${s}px`, marginLeft: `-${s / 2}px` };
}

/* ---------- 拖拽（逐页独立） ---------- */

let dragOffsetX = 0;
let dragOffsetY = 0;

function parentRect(el: EventTarget | null): DOMRect | null {
  const node = el as HTMLElement | null;
  const parent = node?.parentElement;
  return parent ? parent.getBoundingClientRect() : null;
}

function onPointerDown(pageIndex: number, ev: PointerEvent) {
  if (ev.button !== 0) return;
  ev.stopPropagation(); // 不要触发页面的「切换当前页」（自己会切）
  setCurrent(pageIndex);
  const r = parentRect(ev.currentTarget);
  const b = boxes.value[pageIndex];
  if (!r || !b) return;
  const p = props.qifeng ? { xPct: qifengX.value, yPct: qifengY.value } : posOf(pageIndex);
  const cx = r.left + (b.cssW * p.xPct) / 100;
  const cy = r.top + (b.cssH * p.yPct) / 100;
  dragging.value = true;
  draggingPage.value = pageIndex;
  dragOffsetX = ev.clientX - cx;
  dragOffsetY = ev.clientY - cy;
  (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
  ev.preventDefault();
}

function onPointerMove(ev: PointerEvent) {
  if (!dragging.value || draggingPage.value === null) return;
  const pageIndex = draggingPage.value;
  const r = parentRect(ev.currentTarget);
  const b = boxes.value[pageIndex];
  if (!r || !b) return;
  const s = sealSizeFor(pageIndex);
  let cx = ev.clientX - r.left - dragOffsetX;
  let cy = ev.clientY - r.top - dragOffsetY;

  if (props.qifeng) {
    // 骑缝章锁 X，仅允许调整 Y
    cy = Math.max(s / 2, Math.min(b.cssH - s / 2, cy));
    qifengY.value = Math.max(0, Math.min(100, (cy / b.cssH) * 100));
    emit("position", pageIndex, qifengX.value, qifengY.value);
  } else {
    cx = Math.max(s / 2, Math.min(b.cssW - s / 2, cx));
    cy = Math.max(s / 2, Math.min(b.cssH - s / 2, cy));
    const xPct = Math.max(0, Math.min(100, (cx / b.cssW) * 100));
    const yPct = Math.max(0, Math.min(100, (cy / b.cssH) * 100));
    emit("position", pageIndex, xPct, yPct);
  }
}

function onPointerUp(ev: PointerEvent) {
  if (!dragging.value) return;
  dragging.value = false;
  draggingPage.value = null;
  try {
    (ev.target as HTMLElement).releasePointerCapture(ev.pointerId);
  } catch {
    /* 忽略 */
  }
}

/* ---------- 生命周期 ---------- */

onMounted(() => {
  measure();
  resizeObserver = new ResizeObserver(() => {
    const prevW = availW.value;
    const prevH = availH.value;
    measure();
    if (!doc.value) return;
    if (availW.value !== prevW || Math.abs(availH.value - prevH) > 2) invalidate();
  });
  if (scrollRef.value) resizeObserver.observe(scrollRef.value);
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  io?.disconnect();
  if (resizeTimer) clearTimeout(resizeTimer);
  doc.value?.destroy?.();
});

watch(
  () => props.qifeng,
  (isQifeng) => {
    // 仅在切到骑缝章时回到该模式的默认位置；
    // 切回普通章不动用户的逐页调整（那是另一套位置数据）
    if (!isQifeng) {
      if (doc.value) invalidate(true);
      return;
    }
    resetPosition();
    if (doc.value) invalidate(true);
  },
);
</script>
