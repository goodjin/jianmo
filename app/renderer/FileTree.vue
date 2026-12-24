<template>
  <aside class="file-tree" :class="{ collapsed }" @click="onTreeBlankClick">
    <template v-if="!collapsed">
      <div v-if="root" class="file-root" :title="root">{{ rootName }}</div>
      <div v-if="root" class="tree-search">
        <svg aria-hidden="true" viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7">
          <circle cx="8.5" cy="8.5" r="5.8" />
          <path d="M13 13L18 18" />
        </svg>
        <input
          v-model="query"
          type="search"
          aria-label="搜索文件夹和文件"
          placeholder="搜索文件夹和文件"
          @keydown.esc.stop.prevent="query = ''"
        />
      </div>
      <div v-if="rootBusy" class="file-empty">加载中…</div>
      <div v-else-if="rootErr" class="file-empty">{{ rootErr }}</div>
      <div v-else-if="needle" class="tree-scroll">
        <ul v-if="matches.length" class="tree" role="tree" aria-label="搜索结果">
          <FileTreeNode
            v-for="entry in matches"
            :key="entry.path"
            :entry="entry"
            :depth="0"
            :search-root="root"
            @select="selectMatch(entry)"
          />
        </ul>
        <div v-if="searchNote" class="tree-note" role="status">{{ searchNote }}</div>
      </div>
      <template v-else>
        <p v-if="createNotice" class="tree-notice">{{ createNotice }}</p>
        <div class="tree-scroll">
          <ul ref="tree" class="tree" role="tree" aria-label="文件">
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
              />
              <p v-if="createError" class="tree-create-error">{{ createError }}</p>
            </li>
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
        <button type="button" role="menuitem" @click="copyFileName">复制{{ menu.kind === 'dir' ? '文件夹名' : '文件名' }}</button>
        <button type="button" role="menuitem" @click="copyFullPath">复制{{ menu.kind === 'dir' ? '文件夹路径' : '文件路径' }}</button>
        <button type="button" role="menuitem" @click="beginRename">重命名{{ menu.kind === 'dir' ? '文件夹' : '文件' }}</button>
        <button type="button" role="menuitem" @click="revealInFinder">打开所在文件夹</button>
        <button type="button" role="menuitem" @click="showFileInfo">查看文件信息</button>
        <button type="button" role="menuitem" class="tree-menu-danger" @click="askTrash">删除{{ menu.kind === 'dir' ? '文件夹' : '文件' }}</button>
      </div>
    </Teleport>
    <Teleport to="body">
      <div
        v-if="trashTarget"
        class="file-tree-trash-backdrop"
        role="presentation"
        @mousedown.self="cancelTrash"
      >
        <div
          class="file-tree-trash-dialog"
          role="dialog"
          aria-label="删除确认"
          @mousedown.stop
          @keydown.esc="onTrashDialogKeydown"
        >
          <p class="file-tree-trash-message">要把{{ trashTarget.kind === 'dir' ? '文件夹' : '文件' }}「{{ trashTarget.name }}」移到废纸篓吗？</p>
          <p v-if="trashError" class="file-tree-trash-error" role="alert">{{ trashError }}</p>
          <div class="file-tree-trash-actions">
            <button type="button" class="trash-cancel" :disabled="trashBusy" @click="cancelTrash">取消</button>
            <button
              type="button"
              class="trash-confirm tree-menu-danger"
              :disabled="trashBusy"
              @click="confirmTrash"
            >{{ trashBusy ? '正在移到废纸篓…' : '移到废纸篓' }}</button>
          </div>
        </div>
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
/** 右键或点击选中的文件/文件夹路径；空串表示没有选中。 */
const selectedPath = ref('');
const expanded = reactive<Record<string, boolean>>({});
const cache = reactive<Record<string, FileTreeEntry[] | undefined>>({});
const loading = reactive<Record<string, boolean>>({});
const errors = reactive<Record<string, string>>({});
const query = ref('');
const tree = ref<HTMLElement>();
const needle = computed(() => query.value.trim());
const matches = ref<FileTreeEntry[]>([]);
const searchNote = ref('');
const searchRevision = ref(0);

watch([needle, root, () => props.showHidden, () => props.collapsed, searchRevision], (
  [text, dir, hidden, collapsed], _, onCleanup
) => {
  matches.value = [];
  if (!text || !dir || collapsed) return;
  searchNote.value = '搜索中…';
  const search = electronApp()?.searchFileTree;
  let stale = false;
  let pending = false;
  const timer = setTimeout(async () => {
    pending = true;
    try {
      const result = parseFileTreeResult(await search?.(dir, text, !!hidden));
      if (stale) return;
      matches.value = result.entries;
      searchNote.value = result.error || (result.entries.length ? '' : '没有匹配的文件夹或文件');
    } catch {
      if (!stale) searchNote.value = '搜索失败，请重试';
    } finally {
      pending = false;
    }
  }, 200);
  onCleanup(() => {
    stale = true;
    clearTimeout(timer);
    if (pending) void search?.(dir, '', false).catch(() => {});
  });
});

async function selectMatch(entry: FileTreeEntry): Promise<void> {
  query.value = '';
  if (entry.kind === 'file') {
    await openFile(entry.path);
    return;
  }
  const currentRoot = root.value;
  for (const dir of [currentRoot, ...ancestorDirs(currentRoot, entry.path), entry.path]) {
    if (currentRoot !== root.value || needle.value) return;
    if (dir !== currentRoot) expanded[dir] = true;
    await fetchDir(dir);
  }
  await nextTick();
  const rows = tree.value?.querySelectorAll<HTMLElement>('.tree-row');
  if (rows) Array.from(rows).find(row => row.dataset.path === entry.path)?.focus();
}

const rootName = computed(() => displayNameFromPath(root.value).fileName || root.value);
const canGoUp = computed(() => canGoToParent(root.value));
const rootEntries = computed(() => (root.value ? cache[root.value] ?? [] : []));
const rootErr = computed(() => (root.value ? errors[root.value] ?? '' : ''));
const rootBusy = computed(
  () => !!root.value && loading[root.value] === true && cache[root.value] === undefined
);

interface FileMenuState {
  path: string;
  name: string;
  kind: 'dir' | 'file';
  x: number;
  y: number;
}

interface TrashState {
  path: string;
  name: string;
  kind: 'dir' | 'file';
}

const menu = ref<FileMenuState | null>(null);
const trashTarget = ref<TrashState | null>(null);
const trashBusy = ref(false);
const trashError = ref('');
/** 请求序号：异步回来时只认还开着且目标没变的那一次，过期的回包一律丢弃。 */
let trashSeq = 0;
/** 删除确认框自己消费了一次 Esc：document 级 keydown 冒泡回来时直接忽略，不波及后台新建/重命名。 */
let trashEscHandled = false;

/** 删除确认框上的 Esc：非执行中才关，并标记这次 Esc 已被确认框消费。 */
function onTrashDialogKeydown(ev: KeyboardEvent): void {
  if (ev.key !== 'Escape' || trashBusy.value) return;
  trashEscHandled = true;
  cancelTrash();
}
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
  selectedPath.value = '';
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

async function applyRoot(next: string, keepCreate = false): Promise<void> {
  const changed = next !== root.value;
  if (changed) query.value = '';
  root.value = next;
  if (!next) {
    clearTree();
    if (!keepCreate) cancelCreate();
    return;
  }
  if (changed) {
    // 树根真的要变了：进行中的新建输入框就不在界面上了，先收掉，避免回写错位置。
    // beginCreateInDir 自己管创建状态（切根成功后才设置），这里默认收掉。
    if (!keepCreate) cancelCreate();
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
  searchRevision.value++;
  const openDirs = Object.keys(expanded).filter((key) => expanded[key]);
  await fetchDir(root.value);
  for (const dir of openDirs) await fetchDir(dir);
}

function toggleDir(dir: string): void {
  createNotice.value = '';
  if (expanded[dir]) {
    expanded[dir] = false;
    return;
  }
  expanded[dir] = true;
  if (cache[dir] === undefined) void fetchDir(dir);
}

async function openFile(file: string): Promise<void> {
  createNotice.value = '';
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

function selectPath(path: string): void {
  selectedPath.value = path;
}

function openFileMenu(entry: FileTreeEntry, x: number, y: number): void {
  cancelRename();
  selectedPath.value = entry.path;
  const placed = placeMenu(x, y, 188);
  menu.value = {
    path: entry.path,
    name: entry.name,
    kind: entry.kind,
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
  if (!current) return;
  closeMenu();
  trashSeq += 1;
  trashTarget.value = { path: current.path, name: current.name, kind: current.kind };
  trashBusy.value = false;
  trashError.value = '';
}

function cancelTrash(): void {
  if (trashBusy.value) return;
  trashSeq += 1;
  trashTarget.value = null;
  trashBusy.value = false;
  trashError.value = '';
}

function closeTrashDialog(): void {
  trashTarget.value = null;
  trashBusy.value = false;
  trashError.value = '';
}

async function confirmTrash(): Promise<void> {
  const current = trashTarget.value;
  if (!current || trashBusy.value) return;
  const seq = ++trashSeq;
  trashBusy.value = true;
  trashError.value = '';
  const result = parseTrashResult(await electronApp()?.trashFile?.(current.path));
  // 异步回来时用户可能已经取消或换了对象，只认还开着且目标没变的那一次。
  if (seq !== trashSeq || !trashTarget.value || trashTarget.value.path !== current.path) return;
  if (!result.ok) {
    trashBusy.value = false;
    trashError.value = result.error;
    return;
  }
  closeTrashDialog();
  if (selectedPath.value && isPathUnderRoot(current.path, selectedPath.value)) {
    selectedPath.value = '';
  }
  forgetPath(current.path);
  const parent = parentDir(current.path);
  searchRevision.value++;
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
    const nextPath = result.path || plan.to;
    if (selectedPath.value && isPathUnderRoot(from, selectedPath.value)) {
      selectedPath.value = nextPath + selectedPath.value.slice(from.length);
    }
    forgetPath(from);
    const parent = parentDir(from);
    searchRevision.value++;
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
/** 新建流程里需要让用户在树区域看见的提示（目标读不出/已消失等），不依赖输入框是否渲染。 */
const createNotice = ref('');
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
  createNotice.value = '';
}

/** 在目标目录顶部进入新建：先挪根/展开到目标，成功后才落输入框，失败只给可见提示。 */
async function beginCreateInDir(dir: string): Promise<void> {
  const target = dir.trim();
  if (!target) return;
  cancelRename();
  closeMenu();
  closeFileInfo();
  createNotice.value = '';

  if (!root.value) {
    // 树还没根（初始化中）：直接把目标当根，根建好后再落输入框。
    await applyRoot(target, true);
    if (rootErr.value) {
      // 根读取失败时错误已在 rootErr 区域显示，不再重复塞到 createNotice。
      return;
    }
  } else if (!isPathUnderRoot(root.value, target)) {
    // 目标在当前树之外：挪根到目标目录，根切好后再落输入框。
    await applyRoot(target, true);
    if (rootErr.value) {
      // 同上：错误已在 rootErr 区域可见，不再重复。
      return;
    }
  } else {
    // 目标就在当前树里：连目标自身一起展开（祖先链 + 目标目录）。
    for (const ancestor of ancestorDirs(root.value, target)) {
      expanded[ancestor] = true;
      if (cache[ancestor] === undefined) {
        const page = await fetchDir(ancestor);
        if (page.error) {
          cancelCreate();
          createNotice.value = page.error;
          return;
        }
      }
    }
    expanded[target] = true;
    if (cache[target] === undefined) {
      const page = await fetchDir(target);
      // 目标读不出来（已删除/无权限）：不要假装能新建，清理状态并给出可见错误。
      if (page.error) {
        cancelCreate();
        createNotice.value = page.error;
        return;
      }
    }
  }

  // 一切就绪才落输入框，避免被中途的切根清掉。
  creatingPath.value = target;
  createDraft.value = NEW_DOC_DEFAULT_NAME;
  createError.value = '';
  createNotice.value = '';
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

function onTreeBlankClick(ev: MouseEvent): void {
  const target = ev.target;
  if (target instanceof Element && target.closest('.tree-row, .tree-create-row, input, button')) return;
  selectedPath.value = '';
}

function onDocPointerDown(ev: MouseEvent): void {
  // 只收起右键菜单浮层；删除确认框自己管点遮罩取消（它的 mousedown.self 会处理）。
  const target = ev.target;
  if (target instanceof Node && document.querySelector('.tree-menu')?.contains(target)) return;
  closeMenu();
}
function onDocKeyDown(ev: KeyboardEvent): void {
  if (ev.key !== 'Escape') return;
  // Esc 一次只关一层：最上层的删除确认框先关，它开着时右键菜单必然已经关闭。
  // 删除确认框在 @keydown.esc 上处理并置 trashEscHandled；这次 Esc 会冒泡到 document，
  // 这里看到标记就忽略，不会继续往下取消后台的新建/重命名输入框。
  if (trashEscHandled) {
    trashEscHandled = false;
    return;
  }
  if (trashTarget.value) {
    if (!trashBusy.value) cancelTrash();
    return;
  }
  // 没有确认框时，按优先级取消一个浮层：菜单 > 重命名 > 新建 > 信息弹窗。
  if (menu.value) {
    closeMenu();
    return;
  }
  // 取消重命名：改名输入框失焦由 blur 提交，取消只走 Esc（与基线一致）。
  if (renamingPath.value) {
    cancelRename();
    return;
  }
  if (creatingPath.value) {
    cancelCreate();
    return;
  }
  if (infoTarget.value) {
    closeFileInfo();
    return;
  }
  // 没有其它浮层时，Esc 清掉新建流程的提示（目录读不出/已消失），避免只能靠再次触发才消失。
  if (createNotice.value) createNotice.value = '';
}

const ctx: FileTreeContext = {
  activePath: toRef(props, 'activePath'),
  selectedPath,
  selectPath,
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
  closeTrashDialog();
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
.tree-search {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 8px 10px 0;
  padding: 0 8px;
  height: 28px;
  flex-shrink: 0;
  border: 1px solid var(--markly-border-color, #d0d7de);
  border-radius: var(--app-radius-md);
  background: var(--markly-background, #fff);
  color: var(--markly-textSecondary, #57606a);
}
.tree-search:focus-within { border-color: var(--markly-primary, #0969da); }
.tree-search input {
  min-width: 0;
  flex: 1;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--markly-text, #24292e);
  font: inherit;
  font-size: 12px;
}
.tree-search input::placeholder { color: var(--markly-textSecondary, #57606a); }
.file-empty {
  padding: 16px 12px;
  color: var(--markly-textSecondary, #57606a);
  font-size: 12px;
  line-height: 1.5;
}
.tree-notice {
  margin: 6px 8px 0;
  padding: 6px 8px;
  border: 1px solid var(--markly-error-border, rgba(207, 34, 46, 0.35));
  border-radius: 6px;
  background: var(--markly-error-bg, rgba(207, 34, 46, 0.08));
  color: var(--markly-error, #cf222e);
  font-size: 12px;
  line-height: 1.45;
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
/* 删除确认：居中模态，带遮罩，结构/样式对齐 FileInfoDialog。 */
.file-tree-trash-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(15, 20, 26, 0.42);
}
.file-tree-trash-dialog {
  width: min(420px, calc(100vw - 48px));
  border-radius: var(--app-radius-md, 10px);
  background: var(--markly-background, #fff);
  border: 1px solid var(--markly-border-color, #d0d7de);
  box-shadow: 0 12px 40px rgba(15, 20, 26, 0.28);
  overflow: hidden;
  padding: 14px 16px 16px;
}
.file-tree-trash-message {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--markly-text, #1f2328);
  overflow-wrap: anywhere;
}
.file-tree-trash-error {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--markly-error, #cf222e);
  overflow-wrap: anywhere;
}
.file-tree-trash-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 14px;
}
.file-tree-trash-actions button {
  padding: 5px 12px;
  border: 1px solid var(--markly-border-color, #d0d7de);
  border-radius: var(--app-radius-sm, 6px);
  background: var(--markly-background, #fff);
  color: var(--markly-text, #24292e);
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
}
.file-tree-trash-actions button:hover:not(:disabled) {
  background: var(--markly-surfaceHover, #eaeef2);
}
.file-tree-trash-actions button:disabled {
  opacity: 0.55;
  cursor: default;
}
.file-tree-trash-actions .tree-menu-danger {
  color: var(--markly-error, #cf222e);
}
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
</style>
