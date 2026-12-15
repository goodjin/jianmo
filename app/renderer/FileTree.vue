<template>
  <aside class="file-tree" :class="{ collapsed }">
    <template v-if="!collapsed">
      <div v-if="root" class="file-root" :title="root">{{ rootName }}</div>
      <div v-if="rootBusy" class="file-empty">加载中…</div>
      <div v-else-if="rootErr" class="file-empty">{{ rootErr }}</div>
      <div v-else class="tree-scroll">
        <ul class="tree" role="tree" aria-label="文件">
          <li
            v-if="creatingPath && creatingPath === root"
            class="tree-create-row"
            role="treeitem"
            @keydown.enter.prevent="commitCreate"
            @keydown.esc.prevent="cancelCreate"
          >
            <span class="tree-create-slot" aria-hidden="true"></span>
            <input
              v-model="createDraft"
              class="tree-create-input"
              type="text"
              spellcheck="false"
              autocomplete="off"
              aria-label="新建文档名称"
              @keydown.enter.prevent="commitCreate"
              @keydown.esc.prevent="cancelCreate"
              @mousedown.stop
              @blur="commitCreate"
            />
            <p v-if="createError" class="tree-create-error">{{ createError }}</p>
          </li>
          <template v-else-if="creatingPath">
            <FileTreeNode
              v-for="entry in creatingPathEntries"
              :key="entry.path"
              :entry="entry"
              :depth="0"
              :show-hidden="showHidden"
            />
            <li
              class="tree-create-row"
              role="treeitem"
              @keydown.enter.prevent="commitCreate"
              @keydown.esc.prevent="cancelCreate"
            >
              <span class="tree-create-slot" aria-hidden="true"></span>
              <input
                v-model="createDraft"
                class="tree-create-input"
                type="text"
                spellcheck="false"
                autocomplete="off"
                aria-label="新建文档名称"
                @keydown.enter.prevent="commitCreate"
                @keydown.esc.prevent="cancelCreate"
                @mousedown.stop
                @blur="commitCreate"
              />
              <p v-if="createError" class="tree-create-error">{{ createError }}</p>
            </li>
          </template>
          <FileTreeNode
            v-for="entry in rootEntries"
            :key="entry.path"
            :entry="entry"
            :depth="0"
            :show-hidden="showHidden"
          />
          <li v-if="rootEntries.length === 0 && !creatingPath" class="tree-note">没有可打开的文档</li>
        </ul>
      </div>
    </template>
    <Teleport to="body">
      <div
        v-if="menu"
        class="tree-menu"
        role="menu"
        aria-label="文件操作"
        :style="{ top: menu.y + 'px', left: menu.x + 'px' }"
        @mousedown.stop
        @contextmenu.prevent
      >
        <template v-if="!menu.confirming">
          <button type="button" role="menuitem" @click="copyFileName">复制{{ menu.kind === 'dir' ? '文件夹名' : '文件名' }}</button>
          <button type="button" role="menuitem" @click="copyFullPath">复制{{ menu.kind === 'dir' ? '文件夹路径' : '文件路径' }}</button>
          <button type="button" role="menuitem" @click="beginRename">重命名{{ menu.kind === 'dir' ? '文件夹' : '文件' }}</button>
          <button type="button" role="menuitem" @click="revealInFinder">打开所在文件夹</button>
          <button type="button" role="menuitem" @click="showFileInfo">查看文件信息</button>
          <button type="button" role="menuitem" class="tree-menu-danger" @click="askTrash">删除{{ menu.kind === 'dir' ? '文件夹' : '文件' }}</button>
        </template>
        <template v-else>
          <p class="tree-menu-confirm">要把{{ menu.kind === 'dir' ? '文件夹' : '文件' }}「{{ menu.name }}」移到废纸篓吗？</p>
          <p v-if="menu.error" class="tree-menu-error">{{ menu.error }}</p>
          <button
            type="button"
            role="menuitem"
            class="tree-menu-danger"
            :disabled="menu.busy"
            @click="confirmTrash"
          >{{ menu.busy ? '正在移到废纸篓…' : '移到废纸篓' }}</button>
          <button type="button" role="menuitem" :disabled="menu.busy" @click="closeMenu">取消</button>
        </template>
      </div>
    </Teleport>
    <FileInfoDialog
      :target="infoTarget"
      :info="info"
      :busy="infoBusy"
      :error="infoError"
      @close="closeFileInfo"
    />
  </aside>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, provide, reactive, ref, toRef, watch } from 'vue';
import {
  ancestorDirs,
  canGoToParent,
  filesystemRootOf,
  parentDir,
  parseFileTreeResult,
  isPathUnderRoot,
} from '../electron/fileTreeModel';
import type { FileTreeEntry, FileTreeListResult } from '../electron/fileTreeModel';
import { displayNameFromPath } from './documentMeta';
import { electronApp } from './electronBridge';
import FileTreeNode from './FileTreeNode.vue';
import { FileTreeKey, type FileTreeContext } from './fileTreeContext';
import { parseRenameResult, planRename } from '../electron/fileRename';
import { parseTrashResult } from '../electron/trashFile';
import { parseFileInfoResult } from './fileInfo';
import { parseNewDocument } from './newDocument';
import { planNewDocument } from '../electron/newDocument';
import FileInfoDialog from './FileInfoDialog.vue';

const props = defineProps<{ collapsed: boolean; activePath: string; showHidden?: boolean }>();
const emit = defineEmits<{
  (e: 'chrome', state: { canGoUp: boolean; hasRoot: boolean }): void;
}>();

const root = ref('');
const expanded = reactive<Record<string, boolean>>({});
const cache = reactive<Record<string, FileTreeEntry[] | undefined>>({});
const loading = reactive<Record<string, boolean>>({});
const errors = reactive<Record<string, string>>({});

const rootName = computed(() => displayNameFromPath(root.value).fileName || root.value);
const canGoUp = computed(() => canGoToParent(root.value));
const rootEntries = computed(() => (root.value ? cache[root.value] ?? [] : []));
const rootErr = computed(() => (root.value ? errors[root.value] ?? '' : ''));
const rootBusy = computed(
  () => !!root.value && loading[root.value] === true && cache[root.value] === undefined
);
/** 新建目标目录相对当前树根的位置：'' = 树根本身，'/docs' = 树根下 docs，'/other' = 树外。 */
const creatingPathEntries = computed(() => {
  const target = creatingPath.value;
  if (!target || !root.value) return [];
  if (target === root.value) return rootEntries.value;
  if (!isPathUnderRoot(root.value, target)) {
    // 目标在当前树外：挪根到目标目录，此时它就是根，entries 会是空的（根到了输入框在顶部）。
    return [];
  }
  // 目标在树里：沿目标目录路径逐层取出祖先条目，输入框落在它最上面。
  const relative = target.slice(root.value.length).replace(/^\//, '');
  const segments = relative ? relative.split('/') : [];
  const entries: FileTreeEntry[] = [];
  let dir = root.value;
  for (const segment of segments) {
    const entry = (cache[dir] ?? []).find((item) => item.name === segment);
    if (!entry) break;
    entries.push(entry);
    dir = entry.path;
  }
  return entries;
});

interface FileMenuState {
  path: string;
  name: string;
  kind: 'dir' | 'file';
  x: number;
  y: number;
  confirming: boolean;
  busy: boolean;
  error: string;
}

const menu = ref<FileMenuState | null>(null);
const renamingPath = ref('');
const renameDraft = ref('');
const renameError = ref('');
let ignoreRenameBlur = false;
let renameBusy = false;
/** 文件信息小弹窗：点「查看文件信息」后打开，展示名称/路径/类型/大小/修改时间。 */
const infoTarget = ref('');
const info = ref<FileInfoResult | null>(null);
const infoBusy = ref(false);
const infoError = ref('');
/** 请求序号：异步回来时只认还开着且目标没变的那一次，过期的回包（含错误与 finally）一律丢弃。 */
let infoSeq = 0;

function clearTree(): void {
  for (const key of Object.keys(expanded)) delete expanded[key];
  for (const key of Object.keys(cache)) delete cache[key];
  for (const key of Object.keys(loading)) delete loading[key];
  for (const key of Object.keys(errors)) delete errors[key];
}

/** 切换是否显示隐藏项时加一，进行中的旧读取不要再写回树。 */
let listEpoch = 0;

async function fetchDir(dir: string): Promise<FileTreeListResult> {
  const epoch = listEpoch;
  const showHidden = props.showHidden === true;
  loading[dir] = true;
  try {
    const list = electronApp()?.listFileTree;
    const raw = list ? (showHidden ? await list(dir, true) : await list(dir)) : undefined;
    const page = parseFileTreeResult(raw);
    if (epoch !== listEpoch) return page;
    cache[dir] = page.entries;
    errors[dir] = page.error;
    return page;
  } catch {
    const page = { dir, entries: [], error: '无法读取该文件夹' };
    if (epoch !== listEpoch) return page;
    cache[dir] = [];
    errors[dir] = page.error;
    return page;
  } finally {
    if (epoch === listEpoch) loading[dir] = false;
  }
}

async function reloadOpenDirs(): Promise<void> {
  if (!root.value) return;
  const openDirs = Object.keys(expanded).filter((key) => expanded[key] && key !== root.value);
  await fetchDir(root.value);
  for (const dir of openDirs) {
    if (expanded[dir]) await fetchDir(dir);
  }
}

async function reveal(filePath: string): Promise<void> {
  if (!root.value || !filePath || !isPathUnderRoot(root.value, filePath)) return;
  for (const dir of ancestorDirs(root.value, filePath)) {
    expanded[dir] = true;
    if (cache[dir] === undefined) await fetchDir(dir);
  }
  await nextTick();
  try {
    document.querySelector('.file-tree .tree-row.current')?.scrollIntoView({ block: 'nearest' });
  } catch {
    /* jsdom 没有完整的 scrollIntoView */
  }
}

async function applyRoot(next: string): Promise<void> {
  const changed = next !== root.value;
  root.value = next;
  if (!next) {
    clearTree();
    return;
  }
  if (changed) {
    // 树根真的要变了：进行中的新建输入框就不在界面上了，先收掉，避免回写错位置。
    cancelCreate();
    clearTree();
  }
  await fetchDir(next);
  await reveal(props.activePath);
}

/** 打开的文档如果在当前目录下面，就展开到它；否则把树根挪到文档所在目录。 */
async function followActiveFile(): Promise<void> {
  const file = props.activePath;
  if (!file) return;
  if (root.value && isPathUnderRoot(root.value, file)) {
    await reveal(file);
    return;
  }
  const next = parentDir(file) || filesystemRootOf(file);
  if (!next) return;
  await applyRoot(next);
}

async function goUp(): Promise<void> {
  const parent = parentDir(root.value);
  if (!canGoToParent(root.value) || !parent) return;
  const committed = await electronApp()?.setFileTreeRoot?.(parent);
  const next = typeof committed === 'string' && committed.trim() ? committed.trim() : parent;
  await applyRoot(next);
}

/**
 * 第一次打开停在主进程给的目录（默认是用户主目录）。
 * 当前文档不在这个目录里时，改到文档所在目录，方便在树里看到它。
 * 用户刚选了文件夹时 rootEpoch 加一。初次加载若在这之后才返回，就不要再改到文档旁边。
 */
let rootEpoch = 0;

async function loadInitialRoot(): Promise<void> {
  const seen = rootEpoch;
  const fromHost = await electronApp()?.fileTreeRoot?.();
  if (seen !== rootEpoch) return;
  const hostRoot = typeof fromHost === 'string' ? fromHost.trim() : '';
  const file = props.activePath;
  let initial = hostRoot;
  if (file && initial && !isPathUnderRoot(initial, file)) {
    initial = parentDir(file) || initial;
  }
  if (!initial) initial = parentDir(file) || filesystemRootOf(file);
  if (seen !== rootEpoch) return;
  if (initial) await applyRoot(initial);
}

function showChosenFolder(next: string): void {
  const dir = next.trim();
  if (!dir) return;
  rootEpoch += 1;
  void applyRoot(dir);
}

async function onRefresh(): Promise<void> {
  if (!root.value) return;
  const openDirs = Object.keys(expanded).filter((key) => expanded[key]);
  await fetchDir(root.value);
  for (const dir of openDirs) await fetchDir(dir);
}

function toggleDir(dir: string): void {
  if (expanded[dir]) {
    expanded[dir] = false;
    return;
  }
  expanded[dir] = true;
  if (cache[dir] === undefined) void fetchDir(dir);
}

async function openFile(file: string): Promise<void> {
  const opened = await electronApp()?.openPath?.(file);
  if (opened) return;
  const parent = parentDir(file);
  if (parent) await fetchDir(parent);
}

function closeMenu(): void {
  menu.value = null;
}

function placeMenu(x: number, y: number, height: number): { x: number; y: number } {
  const pad = 8;
  const width = 220;
  const maxX = Math.max(pad, window.innerWidth - width - pad);
  const maxY = Math.max(pad, window.innerHeight - height - pad);
  return {
    x: Math.min(Math.max(pad, x), maxX),
    y: Math.min(Math.max(pad, y), maxY),
  };
}

function openFileMenu(entry: FileTreeEntry, x: number, y: number): void {
  cancelRename();
  const placed = placeMenu(x, 188);
  menu.value = {
    path: entry.path,
    name: entry.name,
    kind: entry.kind,
    confirming: false,
    busy: false,
    error: '',
    ...placed,
  };
}

/** 改名后树里对旧路径的展开记录已经失效，丢掉它们，让旧目录重新读盘。 */
function forgetPath(target: string): void {
  for (const key of Object.keys(expanded)) {
    if (isPathUnderRoot(target, key)) delete expanded[key];
  }
  delete cache[target];
}

function askTrash(): void {
  const current = menu.value;
  if (!current || current.confirming) return;
  const placed = placeMenu(current.x, current.y, 132);
  menu.value = { ...current, confirming: true, busy: false, error: '', ...placed };
}

async function confirmTrash(): Promise<void> {
  const current = menu.value;
  if (!current?.confirming || current.busy) return;
  menu.value = { ...current, busy: true, error: '' };
  const result = parseTrashResult(await electronApp()?.trashFile?.(current.path));
  if (!menu.value || menu.value.path !== current.path || !menu.value.confirming) return;
  if (!result.ok) {
    menu.value = { ...menu.value, busy: false, error: result.error };
    return;
  }
  closeMenu();
  forgetPath(current.path);
  const parent = parentDir(current.path);
  if (parent) await fetchDir(parent);
}

function beginRename(): void {
  const current = menu.value;
  if (!current) return;
  closeMenu();
  ignoreRenameBlur = false;
  renamingPath.value = current.path;
  renameDraft.value = current.name;
  renameError.value = '';
  void focusRenameInput();
}

function cancelRename(): void {
  if (!renamingPath.value) return;
  ignoreRenameBlur = true;
  renamingPath.value = '';
  renameError.value = '';
  queueMicrotask(() => {
    ignoreRenameBlur = false;
  });
}

async function focusRenameInput(): Promise<void> {
  await nextTick();
  const input = document.querySelector<HTMLInputElement>('.file-tree .tree-rename');
  input?.focus();
  input?.select();
}

async function commitRename(): Promise<void> {
  if (ignoreRenameBlur || renameBusy || !renamingPath.value) return;
  const from = renamingPath.value;  const name = renameDraft.value;
  const plan = planRename(from, name, () => false);
  if (!plan.ok) {
    renameError.value = plan.error;
    await focusRenameInput();
    return;
  }
  if (plan.unchanged) {
    cancelRename();
    return;
  }
  renameBusy = true;
  try {
    const result = parseRenameResult(await electronApp()?.renameFile?.(from, name));
    if (!renamingPath.value || renamingPath.value !== from) return;
    if (!result.ok) {
      renameError.value = result.error;
      await focusRenameInput();
      return;
    }
    renamingPath.value = '';
    renameError.value = '';
    forgetPath(from);
    const parent = parentDir(from);
    if (parent) await fetchDir(parent);
  } finally {
    renameBusy = false;
  }
}

async function copyMenuText(text: string): Promise<void> {
  const current = text;
  closeMenu();
  if (!current) return;
  await electronApp()?.copyExactText?.(current);
}

function copyFullPath(): void {
  void copyMenuText(menu.value?.path ?? '');
}

function copyFileName(): void {
  void copyMenuText(displayNameFromPath(menu.value?.path).fileName);
}

function revealInFinder(): void {
  const target = menu.value?.path ?? '';
  closeMenu();
  if (!target) return;
  void electronApp()?.revealInFolder?.(target);
}

function showFileInfo(): void {
  const current = menu.value;
  if (!current) return;
  closeMenu();
  infoTarget.value = current.path;
  info.value = null;
  infoError.value = '';
  infoBusy.value = true;
  const seq = ++infoSeq;
  const api = electronApp();
  if (!api?.fileInfo) {
    // 桥接没暴露 fileInfo（老宿主）：不要永远停在「读取中…」，给一句能显示的说明。
    infoBusy.value = false;
    infoError.value = '当前版本不支持查看文件信息';
    return;
  }
  api.fileInfo(current.path)
    .then((raw) => {
      const result = parseFileInfoResult(raw);
      // 异步回来时用户可能已经关了弹窗或换了对象，只认还开着且目标没变的那一次。
      if (seq !== infoSeq || !infoTarget.value || infoTarget.value !== current.path) return;
      if (!result.ok) {
        infoError.value = result.error;
        return;
      }
      info.value = result;
    })
    .catch(() => {
      if (seq !== infoSeq || infoTarget.value !== current.path) return;
      infoError.value = '读取不到文件信息';
    })
    .finally(() => {
      // 仅当这次请求仍是当前请求时才收 busy，避免过期请求把新请求的「读取中…」提前收掉。
      if (seq === infoSeq) infoBusy.value = false;
    });
}

function closeFileInfo(): void {
  infoSeq += 1;
  infoTarget.value = '';
  info.value = null;
  infoError.value = '';
  infoBusy.value = false;
}

/** 新建文档：输入框挂在目标目录的「未命名.md」行上，按目录路径加前缀，只渲染在树顶。 */
const NEW_DOC_DEFAULT_NAME = '未命名.md';

/** 正在新建的目录路径（行渲染在它最上面）；空串表示当前没有在创建。 */
const creatingPath = ref('');
const createDraft = ref('');
const createError = ref('');
let createBusy = false;

function selectStem(): void {
  const input = document.querySelector<HTMLInputElement>('.file-tree .tree-create-input');
  if (!input) return;
  input.focus();
  const dot = input.value.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
}

async function focusCreateInput(): Promise<void> {
  await nextTick();
  selectStem();
}

function cancelCreate(): void {
  if (!creatingPath.value) return;
  creatingPath.value = '';
  createDraft.value = '';
  createError.value = '';
}

/** 在目标目录顶部进入新建：目标不在当前树里就先挪根/展开到它，再聚焦输入框。 */
async function beginCreateInDir(dir: string): Promise<void> {
  const target = dir.trim();
  if (!target) return;
  cancelRename();
  closeMenu();
  closeFileInfo();
  creatingPath.value = target;
  createDraft.value = NEW_DOC_DEFAULT_NAME;
  createError.value = '';
  if (!root.value) {
    // 树还没根（初始化中）：直接把目标当根，根到了输入框就在顶部。
    await applyRoot(target);
  } else if (!isPathUnderRoot(root.value, target)) {
    // 目标在当前树之外：挪根到目标目录，输入框渲染在根顶部。
    await applyRoot(target);
  } else {
    // 目标就在当前树里：连目标自身一起展开（祖先链 + 目标目录），再聚焦。
    for (const ancestor of ancestorDirs(root.value, target)) {
      expanded[ancestor] = true;
      if (cache[ancestor] === undefined) await fetchDir(ancestor);
    }
    expanded[target] = true;
    if (cache[target] === undefined) {
      const page = await fetchDir(target);
      // 目标读不出来（已删除/无权限）：不要假装能新建，给出可读错误并收掉输入框。
      if (page.error) {
        createError.value = page.error;
        await focusCreateInput();
        return;
      }
    }
  }
  await focusCreateInput();
}

function createInRoot(): void {
  void beginCreateInDir(root.value);
}

async function commitCreate(): Promise<void> {
  if (createBusy || !creatingPath.value) return;
  const dir = creatingPath.value;
  const name = createDraft.value;
  const plan = planNewDocument(dir, name);
  if (!plan.ok) {
    createError.value = plan.error;
    await focusCreateInput();
    return;
  }
  createBusy = true;
  try {
    const result = parseNewDocument(await electronApp()?.newDocument?.(dir, name));
    if (!creatingPath.value || creatingPath.value !== dir) return;
    if (!result.ok) {
      createError.value = result.error;
      await focusCreateInput();
      return;
    }
    creatingPath.value = '';
    createDraft.value = '';
    createError.value = '';
    forgetPath(plan.path);
    const parent = parentDir(plan.path);
    if (parent) await fetchDir(parent);
    await openFile(plan.path);
  } finally {
    createBusy = false;
  }
}

function onDocPointerDown(ev: MouseEvent): void {
  // 只收起浮层，不取消重命名：改名输入框失焦由 blur 提交，点击别处即提交。
  // 取消只走 Esc（见 onDocKeyDown）。
  const target = ev.target;
  if (target instanceof Node && document.querySelector('.tree-menu')?.contains(target)) return;
  closeMenu();
}
function onDocKeyDown(ev: KeyboardEvent): void {
  if (ev.key !== 'Escape') return;
  closeMenu();
  // Esc 是「关掉当前浮层」的统一出口：先收起菜单，再取消重命名 / 新建 / 信息弹窗。
  // 一次只取消一个，从上到下，保证正在输入的状态优先退出。
  if (menu.value) return;
  if (renamingPath.value) {
    cancelRename();
    return;
  }
  if (creatingPath.value) {
    cancelCreate();
    return;
  }
  if (infoTarget.value) closeFileInfo();
}

const ctx: FileTreeContext = {
  activePath: toRef(props, 'activePath'),
  expanded,
  cache,
  loading,
  errors,
  toggleDir,
  openFile: (file) => void openFile(file),
  renamingPath,
  renameDraft,
  renameError,
  openFileMenu,
  setRenameDraft: (value) => {
    renameDraft.value = value;
  },
  commitRename: () => void commitRename(),
  cancelRename,
  creatingPath,
  createDraft,
  createError,
  beginCreateInDir,
  commitCreate: () => void commitCreate(),
  cancelCreate,
};
provide(FileTreeKey, ctx);

let treeReady = false;
let stopRootWatch: (() => void) | undefined;

watch(
  [canGoUp, root],
  () => {
    emit('chrome', { canGoUp: canGoUp.value, hasRoot: !!root.value });
  },
  { immediate: true }
);

defineExpose({
  goUp,
  refresh: onRefresh,
  beginCreateInDir,
  createInRoot,
  cancelCreate,
  infoState: () => ({ target: infoTarget.value, info: info.value, busy: infoBusy.value, error: infoError.value }),
});

watch(
  () => props.activePath,
  () => {
    if (!treeReady) return;
    void followActiveFile();
  }
);

watch(
  () => props.collapsed,
  (collapsed) => {
    if (collapsed) closeMenu();
  }
);

watch(
  () => props.showHidden === true,
  () => {
    listEpoch += 1;
    for (const key of Object.keys(cache)) delete cache[key];
    for (const key of Object.keys(loading)) delete loading[key];
    void reloadOpenDirs();
  }
);

watch(renamingPath, (path) => {
  if (path) void focusRenameInput();
});

onMounted(() => {
  document.addEventListener('mousedown', onDocPointerDown);
  document.addEventListener('keydown', onDocKeyDown);
  stopRootWatch = electronApp()?.onFileTreeRoot?.((next) => {
    showChosenFolder(next);
  });
  void loadInitialRoot().finally(() => {
    treeReady = true;
  });
});

onUnmounted(() => {
  document.removeEventListener('mousedown', onDocPointerDown);
  document.removeEventListener('keydown', onDocKeyDown);
  stopRootWatch?.();
  stopRootWatch = undefined;
  closeFileInfo();
});
</script>

<style scoped>
.file-tree {
  grid-column: 1;
  grid-row: 2;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border-right: 1px solid var(--markly-border-color, #d0d7de);
  background: var(--markly-surface, #fafbfc);
  color: var(--markly-text, #24292e);
}
.file-root {
  padding: 8px 12px 0;
  font-size: 11px;
  line-height: 1.4;
  color: var(--markly-textSecondary, #57606a);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex-shrink: 0;
}
.file-empty {
  padding: 16px 12px;
  color: var(--markly-textSecondary, #57606a);
  font-size: 12px;
  line-height: 1.5;
}
.tree-scroll {
  /* 只在文件树里滚。名字超出用省略号，不要再出一条横条和正文连成一条。 */
  overflow-x: hidden;
  overflow-y: auto;
  min-width: 0;
  min-height: 0;
  flex: 1;
  padding: 6px 0 12px;
}
.tree {
  list-style: none;
  margin: 0;
  padding: 0;
}
.tree-note {
  padding: 8px 12px;
  color: var(--markly-textSecondary, #6a737d);
  font-size: 12px;
  line-height: 1.45;
  list-style: none;
}
.tree-menu {
  position: fixed;
  z-index: 80;
  min-width: 148px;
  margin: 0;
  padding: 4px;
  border: 1px solid var(--markly-border-color, #d0d7de);
  border-radius: var(--app-radius-md);
  background: var(--markly-background, #fff);
  box-shadow: 0 8px 24px rgba(31, 35, 40, 0.16);
}
.tree-menu button {
  display: block;
  width: 100%;
  margin: 0;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--app-radius-sm);
  background: transparent;
  color: var(--markly-text, #24292e);
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
}
.tree-menu button:hover {
  background: var(--markly-surfaceHover, #eaeef2);
}
.tree-menu button:disabled {
  opacity: 0.55;
  cursor: default;
}
.tree-menu-danger {
  color: var(--markly-error, #cf222e);
}
.tree-menu-confirm,
.tree-menu-error {
  margin: 0;
  padding: 6px 10px;
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.tree-menu-error {
  color: var(--markly-error, #cf222e);
  padding-top: 0;
}
.tree-create-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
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
</style>
