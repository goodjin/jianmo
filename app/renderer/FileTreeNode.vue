<template>
  <li
    class="tree-node"
    role="treeitem"
    :aria-expanded="entry.kind === 'dir' ? String(open) : undefined"
  >
    <div
      v-if="renaming"
      class="tree-row renaming"
      :style="{ paddingLeft: 8 + depth * 14 + 'px' }"
      :data-path="entry.path"
    >
      <span class="twist" aria-hidden="true"></span>
      <span class="tree-icon" :data-icon="iconKey" aria-hidden="true" v-html="iconSvg"></span>
      <input
        class="tree-rename"
        :value="renameDraft"
        aria-label="新文件名"
        @click.stop
        @mousedown.stop
        @input="onRenameInput"
        @keydown.enter.prevent="onCommitRename"
        @keydown.escape.prevent="onCancelRename"
        @blur="onCommitRename"
      />
    </div>
    <p v-if="renaming && renameError" class="tree-rename-error">{{ renameError }}</p>
    <button
      v-else
      type="button"
      class="tree-row"
      :class="{
        current: entry.kind === 'file' && entry.path === activePath,
        dir: entry.kind === 'dir',
      }"
      :style="{ paddingLeft: 12 + depth * 14 + 'px' }"
      :title="entry.path"
      :data-path="entry.path"
      @click="onClick"
      @contextmenu="onContextMenu"
    >
      <span class="twist" aria-hidden="true">{{ twist }}</span>
      <span class="tree-icon" :data-icon="iconKey" aria-hidden="true" v-html="iconSvg"></span>
      <span class="tree-name">{{ entry.name }}</span>
    </button>
    <ul v-if="entry.kind === 'dir' && open" class="tree-children" role="group">
      <li v-if="busy" class="tree-note">加载中…</li>
      <li v-else-if="err" class="tree-note">{{ err }}</li>
      <li v-else-if="children.length === 0" class="tree-note">没有可打开的文档</li>
      <FileTreeNode
        v-for="child in children"
        :key="child.path"
        :entry="child"
        :depth="depth + 1"
      />
    </ul>
  </li>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue';
import type { FileTreeEntry } from '../electron/fileTreeModel';
import FileTreeNode from './FileTreeNode.vue';
import { FileTreeKey } from './fileTreeContext';
import { fileIconKey, iconShape, type FileIconKey } from './fileIcon';

const props = defineProps<{ entry: FileTreeEntry; depth: number }>();
const ctx = inject(FileTreeKey);

const activePath = computed(() => ctx?.activePath.value ?? '');
const open = computed(() => ctx?.expanded[props.entry.path] === true);
const children = computed(() => ctx?.cache[props.entry.path] ?? []);
const busy = computed(() => ctx?.loading[props.entry.path] === true && ctx?.cache[props.entry.path] === undefined);
const err = computed(() => (open.value ? ctx?.errors[props.entry.path] ?? '' : ''));
const twist = computed(() => (props.entry.kind === 'dir' ? (open.value ? '▾' : '▸') : ''));
const iconKey = computed<FileIconKey>(() => fileIconKey(props.entry));
const iconSvg = computed(() => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none">${iconShape(iconKey.value)}</svg>`);
const renaming = computed(() => !!ctx && ctx.renamingPath.value === props.entry.path);
const renameDraft = computed(() => (renaming.value ? ctx?.renameDraft.value ?? '' : ''));
const renameError = computed(() => (renaming.value ? ctx?.renameError.value ?? '' : ''));

function onClick(): void {
  if (!ctx) return;
  if (props.entry.kind === 'dir') ctx.toggleDir(props.entry.path);
  else ctx.openFile(props.entry.path);
}

function onContextMenu(ev: MouseEvent): void {
  if (!ctx) return;
  ev.preventDefault();
  ctx.openFileMenu(props.entry, ev.clientX, ev.clientY);
}

function onRenameInput(ev: Event): void {
  const value = ev.target instanceof HTMLInputElement ? ev.target.value : '';
  ctx?.setRenameDraft(value);
}

function onCommitRename(): void {
  ctx?.commitRename();
}

function onCancelRename(): void {
  ctx?.cancelRename();
}
</script>

<style scoped>
.tree-node { list-style: none; }
.tree-children {
  list-style: none;
  margin: 0;
  padding: 0;
}
.tree-row {
  display: flex;
  align-items: center;
  gap: 4px;
  width: calc(100% - 12px);
  margin: 0 6px;
  padding-top: 5px;
  padding-bottom: 5px;
  padding-right: 12px;
  border-radius: var(--app-radius-sm);
  box-sizing: border-box;
  border: 0;
  background: transparent;
  color: var(--markly-text, #24292e);
  font: inherit;
  font-size: 12px;
  line-height: 1.45;
  text-align: left;
  cursor: pointer;
}
.tree-row:hover { background: var(--markly-surfaceHover, #eaeef2); }
.tree-row.current {
  background: color-mix(in srgb, var(--markly-primary, #0969da) 16%, transparent);
  font-weight: 600;
}
.tree-row.dir { font-weight: 600; }
.tree-row.dir.current { font-weight: 600; }
.twist {
  flex: 0 0 14px;
  width: 14px;
  text-align: center;
  color: var(--markly-textSecondary, #57606a);
}
.tree-icon {
  flex: 0 0 16px;
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--markly-textSecondary, #57606a);
}
.tree-icon svg { display: block; }
.tree-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tree-rename {
  flex: 1;
  min-width: 0;
  height: 22px;
  margin: 0;
  padding: 0 4px;
  border: 1px solid var(--markly-primary, #0969da);
  border-radius: var(--app-radius-sm);
  background: var(--markly-background, #fff);
  color: inherit;
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
}
.tree-rename-error {
  margin: 0;
  padding: 0 12px 4px 28px;
  color: #cf222e;
  font-size: 11px;
  line-height: 1.4;
}
.tree-note {
  padding: 4px 12px 6px 28px;
  color: var(--markly-textSecondary, #6a737d);
  font-size: 12px;
  line-height: 1.45;
  list-style: none;
}
</style>
