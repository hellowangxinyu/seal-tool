/**
 * 与 Rust 后端（Tauri commands）交互的薄封装。
 * 所有命令都是同步小操作（文件读写/配置），异步等待即可。
 */
import { invoke } from "@tauri-apps/api/core";

export interface SealInfo {
  id: string;
  name: string;
  file: string;
}

export interface Library {
  seals: SealInfo[];
  default: string | null;
}

export function listSeals(): Promise<Library> {
  return invoke("list_seals");
}

export function addSeal(id: string, name: string, pngB64: string): Promise<Library> {
  return invoke("add_seal", { id, name, pngB64 });
}

export function removeSeal(id: string): Promise<Library> {
  return invoke("remove_seal", { id });
}

export function renameSeal(id: string, name: string): Promise<Library> {
  return invoke("rename_seal", { id, name });
}

export function setDefaultSeal(id: string): Promise<Library> {
  return invoke("set_default_seal", { id });
}

/** 返回印章模板 PNG 的原始字节 */
export async function getSealPng(id: string): Promise<Uint8Array> {
  const b64 = await invoke<string>("get_seal_png", { id });
  return b64ToBytes(b64);
}

/** Word -> PDF，返回转换后 PDF 的路径 */
export function convertWordToPdf(path: string): Promise<string> {
  return invoke("convert_word_to_pdf", { path });
}

export async function readFileBytes(path: string): Promise<Uint8Array> {
  const b64 = await invoke<string>("read_file_b64", { path });
  return b64ToBytes(b64);
}

export async function writeFileBytes(path: string, bytes: Uint8Array): Promise<void> {
  await invoke("write_file_b64", { path, data: bytesToB64(bytes) });
}

export function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
