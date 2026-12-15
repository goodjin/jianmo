<template>
  <Teleport to="body">
    <div
      v-if="target"
      class="file-info-backdrop"
      role="presentation"
      @mousedown.self="$emit('close')"
    >
      <div
        class="file-info-dialog"
        role="dialog"
        aria-label="文件信息"
        @keydown.esc="$emit('close')"
      >
        <div class="file-info-head">
          <span class="file-info-title">文件信息</span>
          <button type="button" class="file-info-close" aria-label="关闭" @click="$emit('close')">×</button>
        </div>
        <div class="file-info-body">
          <p v-if="busy" class="file-info-status">读取中…</p>
          <p v-else-if="error" class="file-info-status is-error" role="alert">{{ error }}</p>
          <template v-else-if="info">
            <div class="file-info-row">
              <span class="file-info-label">名称</span>
              <span class="file-info-value">{{ info.name }}</span>
            </div>
            <div class="file-info-row">
              <span class="file-info-label">路径</span>
              <span class="file-info-value file-info-path">{{ info.path }}</span>
            </div>
            <div class="file-info-row">
              <span class="file-info-label">类型</span>
              <span class="file-info-value">{{ info.kind === 'dir' ? '文件夹' : typeText }}</span>
            </div>
            <div v-if="info.kind === 'file'" class="file-info-row">
              <span class="file-info-label">大小</span>
              <span class="file-info-value">{{ info.sizeLabel || '—' }}</span>
            </div>
            <div class="file-info-row">
              <span class="file-info-label">修改时间</span>
              <span class="file-info-value">{{ info.modifiedLabel || '—' }}</span>
            </div>
          </template>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { FileInfoResult } from './fileInfo';

const props = defineProps<{
  target: string;
  info: FileInfoResult | null;
  busy: boolean;
  error: string;
}>();

defineEmits<{ (e: 'close'): void }>();

/** 类型文案：扩展名大写；没有扩展名（如 Makefile）给「文件」。 */
const typeText = computed(() => {
  if (!props.info || props.info.kind !== 'file') return '文件';
  const ext = props.info.extension;
  if (!ext) return '文件';
  return `.${ext.toUpperCase()} 文件`;
});
</script>

<style scoped>
.file-info-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(15, 20, 26, 0.42);
}
.file-info-dialog {
  width: min(420px, calc(100vw - 48px));
  border-radius: var(--app-radius-md, 10px);
  background: var(--markly-background, #fff);
  border: 1px solid var(--markly-border-color, #d0d7de);
  box-shadow: 0 12px 40px rgba(15, 20, 26, 0.28);
  overflow: hidden;
}
.file-info-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 8px 12px 16px;
  border-bottom: 1px solid var(--markly-border-color, #d0d7de);
}
.file-info-title {
  font-size: 13px;
  font-weight: 650;
  color: var(--markly-text, #1f2328);
}
.file-info-close {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--app-radius-sm, 6px);
  background: transparent;
  color: var(--markly-textSecondary, #57606a);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}
.file-info-close:hover {
  background: var(--markly-surfaceHover, #eaeef2);
}
.file-info-body {
  padding: 14px 16px 18px;
}
.file-info-status {
  margin: 0;
  font-size: 13px;
  color: var(--markly-textSecondary, #57606a);
}
.file-info-status.is-error {
  color: var(--markly-error, #cf222e);
}
.file-info-row {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 6px 0;
  font-size: 13px;
  line-height: 1.5;
}
.file-info-row + .file-info-row {
  border-top: 1px solid color-mix(in srgb, var(--markly-border-color, #d0d7de) 45%, transparent);
}
.file-info-label {
  flex: 0 0 4em;
  color: var(--markly-textSecondary, #57606a);
}
.file-info-value {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--markly-text, #1f2328);
}
.file-info-path {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}
</style>
