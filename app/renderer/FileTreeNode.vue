<template>
  <li
    class="tree-node"
    role="treeitem"
    :aria-expanded="!searchRoot && entry.kind === 'dir' ? String(open) : undefined"
    :aria-selected="String(selected)"
  >
    <template v-if="renaming">
      <div
        class="tree-row renaming"
        :class="{ selected }"
        :style="{ paddingLeft: 8 + depth * 14 + 'px' }"
        :data-path="entry.path"
      >
        <span class="twist" aria-hidden="true"></span>
        <FileTreeIcon :entry="entry" :open="open" />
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
    </template>
    <button
      v-else
      type="button"
      class="tree-row"
      :class="rowClass"
      :style="{ paddingLeft: 12 + depth * 14 + 'px' }"
      :title="entry.path"
      :data-path="entry.path"
      @click="onClick"
      @contextmenu="onContextMenu"
    >
      <svg v-if="!searchRoot" class="twist" aria-hidden="true" viewBox="0 0 12 12">
        <path v-if="entry.kind === 'dir'" :d="open ? 'M2 4L6 8L10 4' : 'M4 2L8 6L4 10'"
          stroke="currentColor" stroke-width="1.5" fill="none" />
      </svg>
      <FileTreeIcon :entry="entry" :open="open" />
      <span class="tree-name">{{ entry.name }}<small v-if="location">{{ location }}</small></span>
    </button>
    <p v-if="renaming && renameError" class="tree-rename-error">{{ renameError }}</p>
    <ul v-if="entry.kind === 'dir' && open" class="tree-children" role="group">
      <li
        v-if="isCreating"
        class="tree-create-row"
        role="treeitem"
        :style="{ paddingLeft: 8 + depth * 14 + 'px' }"
        @keydown.enter.prevent="onCommitCreate"
        @keydown.esc.prevent="onCancelCreate"
      >
        <span class="tree-create-slot" aria-hidden="true"></span>
        <input
          :value="createDraft"
          class="tree-create-input"
          type="text"
          spellcheck="false"
          autocomplete="off"
          aria-label="新建文档名称"
          @click.stop
          @mousedown.stop
          @input="onCreateInput"
          @keydown.enter.prevent="onCommitCreate"
          @keydown.esc.prevent="onCancelCreate"
        />
        <p v-if="createError" class="tree-create-error">{{ createError }}</p>
      </li>
      <li v-if="busy" class="tree-note">加载中…</li>
      <li v-else-if="err" class="tree-note">{{ err }}</li>
      <li v-else-if="children.length === 0 && !isCreating" class="tree-note">没有可打开的文档</li>
      <FileTreeNode
        v-for="child in children"
        :key="child.path"
        :entry="child"
        :depth="depth + 1"
        :show-hidden="showHidden"
      />
    </ul>
  </li>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue';
import type { FileTreeEntry } from '../electron/fileTreeModel';
import FileTreeNode from './FileTreeNode.vue';
import FileTreeIcon from './FileTreeIcon.vue';
import { displayDirFromPath } from './documentMeta';
import { FileTreeKey } from './fileTreeContext';

const props = defineProps<{ entry: FileTreeEntry; depth: number; showHidden?: boolean; searchRoot?: string }>();
const emit = defineEmits<{ (e: 'select'): void }>();
const location = computed(() => props.searchRoot
  ? displayDirFromPath(props.entry.path.slice(props.searchRoot.length).replace(/^[/\\]/, ''))
  : '');
const ctx = inject(FileTreeKey);

const activePath = computed(() => ctx?.activePath.value ?? '');
const selected = computed(() => !!ctx && ctx.selectedPath.value === props.entry.path);
const open = computed(() => !props.searchRoot && ctx?.expanded[props.entry.path] === true);
const children = computed(() => ctx?.cache[props.entry.path] ?? []);
const busy = computed(() => ctx?.loading[props.entry.path] === true && ctx?.cache[props.entry.path] === undefined);
const err = computed(() => (open.value ? ctx?.errors[props.entry.path] ?? '' : ''));
const renaming = computed(() => !!ctx && ctx.renamingPath.value === props.entry.path);
const renameDraft = computed(() => (renaming.value ? ctx?.renameDraft.value ?? '' : ''));
const renameError = computed(() => (renaming.value ? ctx?.renameError.value ?? '' : ''));
/** 开启显示隐藏项后，以点开头的条目名字用次要文字色淡化，和普通项区分。 */
const dotHidden = computed(() => props.showHidden === true && props.entry.name.startsWith('.'));
const rowClass = computed(() => ({
  current: props.entry.kind === 'file' && props.entry.path === activePath.value,
  selected: selected.value,
  dir: props.entry.kind === 'dir',
  'dot-hidden': dotHidden.value,
}));

/** 新建输入框落在这个目录顶部时，本节点负责渲染它。 */
const isCreating = computed(() => !!ctx && ctx.creatingPath.value === props.entry.path);
const createDraft = computed(() => (isCreating.value ? ctx?.createDraft.value ?? '' : ''));
const createError = computed(() => (isCreating.value ? ctx?.createError.value ?? '' : ''));

function onCreateInput(ev: Event): void {
  const value = ev.target instanceof HTMLInputElement ? ev.target.value : '';
  if (!ctx) return;
  ctx.createDraft.value = value;
}

function onCommitCreate(): void {
  void ctx?.commitCreate();
}

function onCancelCreate(): void {
  ctx?.cancelCreate();
}

function onClick(): void {
  if (props.searchRoot) return emit('select');
  if (!ctx) return;
  ctx.selectPath(props.entry.path);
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
/* 嵌套新建输入行：这些类由 FileTreeNode 模板渲染，必须在本组件 scoped 里定义，
   否则父组件 FileTree 的 scoped 属性打不中嵌套行，输入框会变成浏览器默认样式。 */
.tree-create-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  padding-top: 5px;
  padding-bottom: 5px;
}
.tree-create-slot {
  width: 16px;
  flex: 0 0 16px;
}
.tree-create-input {
  flex: 1;
  min-width: 0;
  margin: 0;
  padding: 2px 4px;
  border: 1px solid var(--app-accent, #0969da);
  border-radius: var(--app-radius-sm);
  background: var(--markly-background, #fff);
  color: var(--markly-text, #24292e);
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
}
.tree-create-error {
  flex: 1 0 100%;
  margin: 2px 0 0;
  padding: 0 4px;
  color: var(--markly-error, #cf222e);
  font-size: 11px;
  line-height: 1.4;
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
/* 以点开头的隐藏项：名字用次要文字色淡化，与普通项区分。 */
.tree-row.dot-hidden .tree-name { color: var(--markly-textSecondary, #57606a); }
.tree-row.current {
  background: color-mix(in srgb, var(--markly-primary, #0969da) 16%, transparent);
  font-weight: 600;
}
/* 右键/点击选中的对象：与 current 同色系，另加一圈细描边，和活动文件的粗体区分开。 */
.tree-row.selected {
  background: color-mix(in srgb, var(--markly-primary, #0969da) 16%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--markly-primary, #0969da) 55%, transparent);
}
/* 活动文件同时被选中：底色再深一档，保留粗体与描边，两种状态同时可辨。 */
.tree-row.current.selected {
  background: color-mix(in srgb, var(--markly-primary, #0969da) 26%, transparent);
}
.tree-row.dir { font-weight: 600; }
.tree-row.dir.current { font-weight: 600; }
.twist {
  flex: 0 0 10px;
  width: 10px;
  height: 10px;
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
.tree-name small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 11px;
  font-weight: 400;
  color: var(--markly-textSecondary, #57606a);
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
