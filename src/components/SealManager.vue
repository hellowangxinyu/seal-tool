<template>
  <div class="modal-overlay" @click.self="$emit('close')">
    <div class="modal-card">
      <div class="modal-header">
        <h3>印章管理</h3>
        <button class="icon-btn" @click="$emit('close')">✕</button>
      </div>

      <div class="seal-grid">
        <div v-for="s in lib.seals" :key="s.id" class="seal-card" :class="{ current: s.id === lib.default }">
          <div class="seal-thumb">
            <img v-if="thumbs[s.id]" :src="thumbs[s.id]" draggable="false" />
            <span v-else class="thumb-loading">…</span>
            <span v-if="s.id === lib.default" class="default-badge">默认</span>
          </div>
          <div v-if="editing === s.id" class="rename-row">
            <input v-model="editingName" maxlength="30" @keyup.enter="confirmRename(s.id)" />
            <button class="btn tiny" @click="confirmRename(s.id)">确定</button>
          </div>
          <div v-else class="seal-name" :title="s.name">{{ s.name }}</div>
          <div class="seal-actions">
            <button class="btn tiny secondary" @click="setDefault(s.id)" :disabled="s.id === lib.default">设为默认</button>
            <button class="btn tiny secondary" @click="startRename(s)">重命名</button>
            <button class="btn tiny danger-ghost" @click="remove(s.id)">删除</button>
          </div>
        </div>
      </div>

      <div class="modal-footer">
        <span class="hint">印章图像使用透明背景 PNG 效果最佳</span>
        <button class="btn" @click="addSeal">＋ 添加印章</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 印章管理对话框：缩略图网格 + 添加/删除/重命名/设为默认。
 * 所有修改通过 Rust 命令落盘到 %APPDATA%。
 */
import { onMounted, onBeforeUnmount, ref } from "vue";
import { open as openDialog, confirm as confirmDialog } from "@tauri-apps/plugin-dialog";
import * as backend from "../lib/backend";
import { bytesToB64 } from "../lib/backend";

const emit = defineEmits<{
  close: [];
  updated: [lib: backend.Library];
}>();

const lib = ref<backend.Library>({ seals: [], default: null });
const thumbs = ref<Record<string, string>>({});
const editing = ref<string | null>(null);
const editingName = ref("");

function emitUpdated(l: backend.Library) {
  lib.value = l;
  emit("updated", l);
}

async function loadThumbs() {
  for (const s of lib.value.seals) {
    if (thumbs.value[s.id]) continue;
    try {
      const bytes = await backend.getSealPng(s.id);
      const blob = new Blob([bytes], { type: "image/png" });
      thumbs.value[s.id] = URL.createObjectURL(blob);
    } catch {
      /* 缩略图加载失败不阻塞 */
    }
  }
}

function revokeThumbs() {
  for (const url of Object.values(thumbs.value)) URL.revokeObjectURL(url);
  thumbs.value = {};
}

async function addSeal() {
  const path = await openDialog({
    multiple: false,
    filters: [{ name: "印章图片", extensions: ["png", "jpg", "jpeg", "bmp"] }],
  });
  if (!path) return;
  try {
    const bytes = await backend.readFileBytes(path);
    const name = path.replace(/\\/g, "/").split("/").pop()!.replace(/\.[^.]+$/, "");
    // 统一转成 PNG 存库（jpg/bmp 经 canvas 转换）
    const pngBytes = await toPng(bytes);
    const id = crypto.randomUUID();
    emitUpdated(await backend.addSeal(id, name || "未命名印章", bytesToB64(pngBytes)));
    await loadThumbs();
  } catch (e) {
    alert(`添加印章失败:\n${e}`);
  }
}

async function toPng(bytes: Uint8Array): Promise<Uint8Array> {
  // PNG 直接用；其他格式经 canvas 统一转 PNG（并保留透明度支持的假设：jpg 本无透明）
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return bytes;
  const bmp = await createImageBitmap(new Blob([bytes]));
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext("2d")!.drawImage(bmp, 0, 0);
  return await new Promise<Uint8Array>((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) return reject(new Error("图像转换失败"));
      resolve(new Uint8Array(await blob.arrayBuffer()));
    }, "image/png");
  });
}

async function remove(id: string) {
  const yes = await confirmDialog("确定删除该印章吗？", { title: "删除印章", kind: "warning" });
  if (!yes) return;
  try {
    const l = await backend.removeSeal(id);
    if (thumbs.value[id]) {
      URL.revokeObjectURL(thumbs.value[id]);
      delete thumbs.value[id];
    }
    emitUpdated(l);
  } catch (e) {
    alert(String(e));
  }
}

function startRename(s: backend.SealInfo) {
  editing.value = s.id;
  editingName.value = s.name;
}

async function confirmRename(id: string) {
  const name = editingName.value.trim();
  if (!name) return;
  try {
    emitUpdated(await backend.renameSeal(id, name));
    editing.value = null;
  } catch (e) {
    alert(String(e));
  }
}

async function setDefault(id: string) {
  try {
    emitUpdated(await backend.setDefaultSeal(id));
  } catch (e) {
    alert(String(e));
  }
}

onMounted(async () => {
  lib.value = await backend.listSeals();
  await loadThumbs();
});

onBeforeUnmount(revokeThumbs);
</script>
