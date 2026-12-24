import { app, BrowserWindow, clipboard, ipcMain, dialog, Menu, nativeTheme, screen, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { fileURLToPath } from 'url';
import { JsonStore } from './jsonStore';
import { createHostBridge } from './hostBridge';
import { loadAppConfig, saveAppConfigPatch } from './config';
import { normalizeAppearancePatch, normalizeFontFamily, readAppearance } from './appearance';
import { getInstalledFontFamilies, listInstalledFontFamilies } from './systemFonts';
import { markdownToHtml } from '../../src/core/export/htmlExport';
import {
  isOpenableDocumentName,
  openDocumentFilters,
  saveDocumentFilters,
  userLaunchArgs,
} from './documentKind';
import { shouldOpenTextDocument, TEXT_SNIFF_BYTES } from './textSniff';
import { readFailureDetail } from './macFolderAccess';
import { readDocumentForReload } from './reloadDocument';
import { contentAfterReload, type ReloadIpc } from './reloadResult';
import { planSave, readDiskSnapshot, writeFileAtomic, type SaveIpc } from './saveDocument';
import { buttonToConflictChoice, buttonToDirtyChoice, settleDirty, type SettleResult } from './editPrompt';
import { normalizeCopyPayload } from './copyPayload';
import {
  exportMarkdownDocument,
  isAppExportFormat,
  suggestExportPath,
  type ExportIpcResult,
} from './exportDocument';
import { printHtmlToPdfFile } from './printPdf';
import {
  DEFAULT_MAX_OPEN_TABS,
  DEFAULT_READING_WIDTH,
  DEFAULT_SHOW_DOC_TOC,
  normalizeReaderPatch,
  readReaderPrefs,
  type ReaderPrefs,
} from './readerPrefs';
import { toSelectionClipboardText } from './selectionCopy';
import { listMarkdownFilesPage } from './dirMarkdown';
import { listFileTree, searchFileTree } from './fileTree';
import { filesystemRootOf, isPathUnderRoot } from './fileTreeModel';
import {
  attachOversizedWindowGuard,
  bindWindowRevealEvents,
  handleAppActivate,
  handleExternalFileOpen,
  revealAppWindow,
  scheduleHiddenWindowReveal,
} from './fileOpenWindow';
import { defaultWindowFrame, type Rect } from './windowFrame';
import {
  DIR_MD_PAGE_SIZE,
  parseRecentFiles,
  removeRecentFile,
  removeRecentSubtree,
  renameRecentFile,
  renameRecentSubtree,
  upsertRecentFile,
  type RecentFileRecord,
} from './recentFiles';
import { resolveFileTreeRoot } from './fileTreeModel';
import { openDialogProperties, splitOpenSelection } from './openSelection';
import { applyFileRename, destinationTaken } from './fileRename';
import { planTrash } from './trashFile';
import { fileInfoError, shapeFileInfo } from './fileInfo';
import { planNewDocument } from './newDocument';
import { createEmptyFile, ensureDirectoryExists } from './createEmptyFile';
import {
  BLANK_TAB_TITLE,
  adoptDiskContent,
  activateTab,
  closeTab,
  createInitialState,
  getActiveTab,
  isTabDirty,
  markTabSaved,
  nextTabId,
  openBlankTab,
  openFileTab,
  openSettingsTab,
  closeTabsForPath,
  closeTabsUnderPath,
  renameFileInTabs,
  renameSubtreeInTabs,
  leastRecentlyViewedId,
  noteTabViewed,
  revertTabContent,
  savedBaseline,
  setActiveContent,
  summarizeTabs,
  tabDisplayTitle,
  type TabsState,
} from './tabs';
import type { ExtensionConfig, ExtensionMessage } from '../../src/types';

const RECENT_STORE_KEY = 'recentFiles';
const FILE_TREE_ROOT_KEY = 'fileTreeRoot';

let mainWindow: BrowserWindow | null = null;
let exportBusy = false;
/** 唯一文档状态源：活动标签即"当前文档"，hostBridge 因此无需感知标签。 */
let tabs: TabsState = createInitialState(nextTabId());
/** 渲染进程正在编辑时，菜单里的保存才可用，撤销交给编辑器。 */
let rendererEditing = false;
/** 未保存都处理完之后，允许窗口真正关掉。 */
let allowClose = false;
let pendingFiles: string[] = [];
let store: JsonStore;
/** hostBridge 持有同一个对象引用，改这里的字段即刻影响下一次预览渲染。 */
let appConfig: ExtensionConfig;
/** 阅读偏好：选择即复制、自动换行、同时打开的标签上限。和 appConfig 一起从 ~/.markly/config.json 读出。 */
let readerPrefs: ReaderPrefs = {
  copyOnSelect: true,
  wordWrap: true,
  maxOpenTabs: DEFAULT_MAX_OPEN_TABS,
  readingWidth: DEFAULT_READING_WIDTH,
  showDocToc: DEFAULT_SHOW_DOC_TOC,
};
/** 查看时间。同一毫秒里连续打开也要分出先后。 */
let viewClock = 0;
/** 关掉未保存标签时用户选了取消，先别反复追问，等下次再开新标签。 */
let tabLimitHold = false;
let tabLimitQueued = false;

function activeFilePath(): string | null {
  const p = getActiveTab(tabs)?.filePath ?? '';
  return p || null;
}

function activeContent(): string {
  return getActiveTab(tabs)?.content ?? '';
}

function send(msg: ExtensionMessage): void {
  // darwin 关窗后 BrowserWindow 引用仍在但 webContents 已 destroyed；?. 不会救这种情形
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('host:push', msg);
  }
}

function pushTabs(): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('app:tabs', summarizeTabs(tabs));
  }
}

function updateWindowTitle(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const active = getActiveTab(tabs);
  const dirty = isTabDirty(active);
  // 空白文档标签不占标题，保持窗口叫 Markly。改过之后才带上名字和圆点。
  const named = !!active && !(active.kind === 'doc' && !active.filePath);
  const label = named ? tabDisplayTitle(active!) : dirty ? BLANK_TAB_TITLE : '';
  const mark = dirty ? '• ' : '';
  mainWindow.setTitle(label ? `${mark}${label} — Markly` : 'Markly');
}

/** 标签集合或活动标签变化后的统一广播：标题 + 标签条 + 正文。 */
function emitActiveDocument(): void {
  updateWindowTitle();
  pushTabs();
  send({ type: 'CONTENT_UPDATE', payload: { content: activeContent(), version: Date.now() } });
}

function viewedNow(): number {
  const next = Date.now();
  viewClock = next > viewClock ? next : viewClock + 1;
  return viewClock;
}

function stampActiveTab(): void {
  tabs = noteTabViewed(tabs, tabs.activeId, viewedNow());
}

/**
 * 打开的标签超过设置里的上限时，关掉最久没有查看的那一张。
 * 那张若还有没保存的修改，沿用关标签的询问。用户取消就停住，避免一直弹窗。
 */
function scheduleTabLimit(): void {
  if (tabLimitQueued || tabLimitHold) return;
  if (tabs.tabs.length <= readerPrefs.maxOpenTabs) return;
  tabLimitQueued = true;
  setTimeout(() => {
    void enforceTabLimit();
  }, 0);
}

async function enforceTabLimit(): Promise<void> {
  try {
    let guard = 0;
    while (tabs.tabs.length > readerPrefs.maxOpenTabs && guard < 40) {
      guard += 1;
      const id = leastRecentlyViewedId(tabs);
      if (!id) break;
      const before = tabs.tabs.length;
      console.info('[markly] 标签超过上限，关掉最久没查看的', {
        id,
        open: before,
        max: readerPrefs.maxOpenTabs,
      });
      await dropTab(id);
      if (tabs.tabs.length >= before) {
        tabLimitHold = true;
        break;
      }
    }
  } finally {
    tabLimitQueued = false;
  }
}

async function pickAndLoadFile(): Promise<string | null> {
  if (!mainWindow) return null;
  const currentRoot = readFileTreeRoot();
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '打开',
    filters: openDocumentFilters(),
    defaultPath: currentRoot || undefined,
    // macOS 可同时选文件和文件夹；别的系统两项一起会变成只能选文件夹。
    properties: openDialogProperties(process.platform),
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  const picked = splitOpenSelection(res.filePaths, directoryExists);
  if (picked.directory) {
    // 选了文件夹就只换左侧的树，不打开文件，也不要弹出「打开失败」。
    showChosenFolder(picked.directory);
    return null;
  }
  for (const p of picked.files) await loadFileAsking(p);
  emitActiveDocument();
  return picked.files[picked.files.length - 1] ?? null;
}

function readRecent(): RecentFileRecord[] {
  if (!store) return [];
  return parseRecentFiles(store.get(RECENT_STORE_KEY));
}

function writeRecent(list: RecentFileRecord[]): RecentFileRecord[] {
  if (store) store.set(RECENT_STORE_KEY, list);
  return list;
}

function directoryExists(dir: string): boolean {
  try {
    return !!dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function homeDir(): string {
  try {
    return app.getPath('home');
  } catch {
    return '';
  }
}

/** 没选过文件夹时，目录树从用户主目录开始，而不是整块磁盘。 */
function readFileTreeRoot(): string {
  const raw = store?.get(FILE_TREE_ROOT_KEY);
  const saved = typeof raw === 'string' ? raw.trim() : '';
  if (saved && !directoryExists(saved)) store?.delete(FILE_TREE_ROOT_KEY);
  const resolved = resolveFileTreeRoot(
    saved && directoryExists(saved) ? saved : '',
    homeDir(),
    directoryExists
  );
  return resolved ? path.resolve(resolved) : '';
}

/** 只接受真实存在的目录。非法路径不改已记住的根。 */
function commitFileTreeRoot(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return readFileTreeRoot();
  const resolved = path.resolve(trimmed);
  try {
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      store?.set(FILE_TREE_ROOT_KEY, resolved);
      return resolved;
    }
  } catch {
    /* ignore */
  }
  return readFileTreeRoot();
}

/** 记下文件夹并告诉左侧文件树。路径不是目录时不改已经记住的根。 */
function showChosenFolder(dir: string): string | null {
  const wanted = path.resolve(dir);
  const root = commitFileTreeRoot(dir);
  if (root !== wanted) return null;
  publishFileTreeRoot(root);
  return root;
}

/** 取消对话框时返回 null，避免把「没选」当成一次刷新。 */
async function chooseFileTreeRoot(): Promise<string | null> {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  const current = readFileTreeRoot();
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择文件夹',
    defaultPath: current || undefined,
    properties: ['openDirectory'],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  return showChosenFolder(res.filePaths[0]);
}

function publishFileTreeRoot(root: string): void {
  if (!root) return;
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('app:file-tree:root', root);
  }
}

function rememberRecent(p: string): void {
  if (!store || !p) return;
  writeRecent(upsertRecentFile(readRecent(), p, Date.now()));
}

type OpenClass = 'text' | 'binary' | 'missing' | 'unreadable';

/** 只读开头一小段。打不开或不是文件时不抛。 */
function classifyOpen(filePath: string): OpenClass {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return 'missing';
  }
  if (!stat.isFile()) return 'missing';
  let fh: number | null = null;
  try {
    const size = Math.min(TEXT_SNIFF_BYTES, stat.size);
    const buf = Buffer.alloc(size);
    if (size > 0) {
      fh = fs.openSync(filePath, 'r');
      fs.readSync(fh, buf, 0, size, 0);
    }
    return shouldOpenTextDocument(filePath, buf) ? 'text' : 'binary';
  } catch {
    return 'unreadable';
  } finally {
    if (fh !== null) {
      try {
        fs.closeSync(fh);
      } catch {
        /* ignore */
      }
    }
  }
}

let pendingBinaryNotice: string | null = null;

async function explainNotText(filePath: string): Promise<void> {
  console.info('[markly] 不是文本，不打开', filePath);
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingBinaryNotice = filePath;
    return;
  }
  const base = path.basename(filePath);
  await dialog.showMessageBox(mainWindow, {
    type: 'info',
    message: '这个文件不是文本',
    detail: `「${base}」打不开。这里只打开文本文件。`,
    buttons: ['好'],
    noLink: true,
  });
}

function flushBinaryNotice(): void {
  const pending = pendingBinaryNotice;
  if (!pending) return;
  pendingBinaryNotice = null;
  void explainNotText(pending);
}

/** 读盘并装入标签页（同路径复用、空白标签就地占用，见 tabs.openFileTab）。不负责广播。 */
function loadFile(p: string): void {
  let content: string;
  let mtimeMs: number | null = null;
  try {
    const stat = fs.statSync(p);
    if (!stat.isFile()) throw new Error('不是文件');
    content = fs.readFileSync(p, 'utf-8');
    mtimeMs = stat.mtimeMs;
  } catch (e) {
    content = `# 打开失败\n\n无法读取：\`${p}\`\n\n> ${readFailureDetail(p, e)}`;
  }
  const beforeCount = tabs.tabs.length;
  tabs = openFileTab(tabs, nextTabId(), p, content, mtimeMs);
  stampActiveTab();
  if (tabs.tabs.length > beforeCount) tabLimitHold = false;
  scheduleTabLimit();
  try {
    if (fs.existsSync(p) && fs.statSync(p).isFile()) rememberRecent(p);
  } catch {
    /* ignore */
  }
}

/**
 * 这份路径若有未保存的修改，先问。取消则留在原标签。
 * 二进制不建标签。拖进来时 quietBinary，只在日志里说一声。
 */
async function loadFileAsking(p: string, opts?: { quietBinary?: boolean }): Promise<void> {
  const resolved = path.resolve(p);
  const kind = classifyOpen(resolved);
  if (kind === 'binary') {
    if (opts?.quietBinary) console.info('[markly] 不是文本，不打开', resolved);
    else await explainNotText(resolved);
    return;
  }
  if (kind === 'missing' && opts?.quietBinary) return;
  const existing = tabs.tabs.find((tab) => tab.filePath && path.resolve(tab.filePath) === resolved);
  if (existing && isTabDirty(existing)) {
    const settled = await settleTab(existing.id);
    if (settled === 'cancel') {
      tabs = activateTab(tabs, existing.id);
      emitActiveDocument();
      return;
    }
  }
  loadFile(resolved);
}

/** 这个路径是目录还是文件。查不到时当文件。 */
function isDirectoryPath(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** 改名后标签和最近打开都换成新路径，窗口标题跟着变。 */
function renameOpenedFile(from: string, nextName: string): { ok: boolean; path: string; error: string } {
  const result = applyFileRename(from, nextName, {
    taken: (dest) =>
      destinationTaken(
        from,
        dest,
        (p) => {
          try {
            return fs.existsSync(p);
          } catch {
            return true;
          }
        },
        (a, b) => fs.realpathSync(a) === fs.realpathSync(b)
      ),
    exists: (p) => {
      try {
        return fs.existsSync(p);
      } catch {
        return false;
      }
    },
    rename: (a, b) => {
      try {
        fs.renameSync(a, b);
      } catch (error) {
        throw new Error(readFailureDetail(a, error));
      }
    },
  });
  if (!result.ok) return { ok: false, path: from, error: result.error };
  if (!result.unchanged) {
    const isDir = isDirectoryPath(result.to);
    tabs = isDir
      ? renameSubtreeInTabs(tabs, result.from, result.to)
      : renameFileInTabs(tabs, result.from, result.to);
    const recent = readRecent();
    writeRecent(isDir ? renameRecentSubtree(recent, result.from, result.to) : renameRecentFile(recent, result.from, result.to));
    emitActiveDocument();
  }
  return { ok: true, path: result.to, error: '' };
}

/** 移到系统废纸篓，不是直接抹掉。打开着的标签和最近打开记录一起清掉。 */
async function trashOpenedFile(raw: string): Promise<{ ok: boolean; path: string; error: string }> {
  const requested = String(raw ?? '').trim();
  const resolved = requested ? path.resolve(requested) : '';
  const plan = planTrash(resolved, (filePath) => {
    try {
      return fs.existsSync(filePath);
    } catch {
      return false;
    }
  });
  if (!plan.ok) return plan;
  const openDirty = tabs.tabs.find(
    (tab) =>
      tab.filePath &&
      (path.resolve(tab.filePath) === path.resolve(plan.path) ||
        (isDirectoryPath(plan.path) && isPathUnderRoot(path.resolve(plan.path), path.resolve(tab.filePath)))) &&
      isTabDirty(tab)
  );
  if (openDirty) {
    const settled = await settleTab(openDirty.id);
    if (settled === 'cancel') return { ok: false, path: plan.path, error: '已取消' };
  }
  try {
    await shell.trashItem(plan.path);
  } catch (error) {
    const detail = error instanceof Error ? error.message.trim() : '';
    return { ok: false, path: plan.path, error: detail || '无法移到废纸篓' };
  }
  let recent = removeRecentFile(removeRecentFile(readRecent(), requested), plan.path);
  if (isDirectoryPath(plan.path)) recent = removeRecentSubtree(recent, plan.path);
  writeRecent(recent);
  const before = tabs;
  tabs = closeTabsUnderPath(tabs, plan.path, nextTabId());
  if (plan.path !== requested) tabs = closeTabsUnderPath(tabs, plan.path, nextTabId());
  if (tabs !== before) emitActiveDocument();
  return { ok: true, path: plan.path, error: '' };
}

function fileMtime(filePath: string): number | null {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat.mtimeMs : null;
  } catch {
    return null;
  }
}

function sendEditCommand(command: 'undo' | 'redo' | 'save'): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('app:edit-command', command);
}

async function askDirty(tabTitle: string): Promise<ReturnType<typeof buttonToDirtyChoice>> {
  const res = await dialog.showMessageBox({
    type: 'warning',
    message: `「${tabTitle}」有还没保存的修改`,
    buttons: ['保存', '不保存', '取消'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  return buttonToDirtyChoice(res.response);
}

async function saveTabById(id: string, forcedPath?: string): Promise<SaveIpc> {
  const tab = tabs.tabs.find((item) => item.id === id && item.kind === 'doc');
  if (!tab) return { ok: false, reason: 'no-tab', message: '没有可保存的文档' };

  let filePath = String(forcedPath ?? tab.filePath ?? '').trim();
  let force = Boolean(forcedPath);
  if (!filePath) {
    const picked = await dialog.showSaveDialog({
      title: '保存',
      defaultPath: '未命名.md',
      filters: saveDocumentFilters(),
    });
    if (picked.canceled || !picked.filePath) return { ok: false, reason: 'cancelled', message: '' };
    filePath = picked.filePath;
    force = true;
  }

  const resolved = path.resolve(filePath);
  const other = tabs.tabs.find(
    (item) => item.id !== id && item.filePath && path.resolve(item.filePath) === resolved
  );
  if (other) return { ok: false, reason: 'failed', message: '这个文件已经在另一个标签里打开了' };

  const disk = readDiskSnapshot(resolved);
  const plan = planSave({
    expectedMtimeMs: force ? null : (tab.diskMtimeMs ?? null),
    savedContent: force ? (disk.content ?? '') : savedBaseline(tab),
    disk,
    force,
  });
  if (plan.action === 'conflict') {
    const missing = plan.reason === 'missing';
    const res = await dialog.showMessageBox({
      type: 'warning',
      message: missing ? '这个文件已经不在了' : '这个文件在外面被改过',
      detail: '可以重新打开磁盘上的版本，或把现在的内容另存为。',
      buttons: ['重新打开', '另存为', '取消'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    const choice = buttonToConflictChoice(res.response);
    if (choice === 'cancel') return { ok: false, reason: 'cancelled', message: '' };
    if (choice === 'save-as') {
      const picked = await dialog.showSaveDialog({
        title: '另存为',
        defaultPath: path.basename(resolved),
        filters: saveDocumentFilters(),
      });
      if (picked.canceled || !picked.filePath) return { ok: false, reason: 'cancelled', message: '' };
      return saveTabById(id, picked.filePath);
    }
    const read = readDocumentForReload(tab.filePath || resolved);
    if (!read.ok) {
      return { ok: false, reason: 'failed', message: '磁盘上的版本没能读出来，屏幕上的字还在' };
    }
    tabs = adoptDiskContent(tabs, id, read.content, fileMtime(tab.filePath || resolved));
    emitActiveDocument();
    return { ok: false, reason: 'reloaded', message: '已重新打开磁盘上的版本' };
  }

  const wrote = writeFileAtomic(resolved, tab.content);
  if (!wrote.ok) return { ok: false, reason: 'failed', message: wrote.error || '无法写入文件' };
  tabs = markTabSaved(tabs, id, resolved, wrote.mtimeMs);
  rememberRecent(resolved);
  emitActiveDocument();
  return { ok: true, path: resolved };
}

async function settleTab(id: string): Promise<SettleResult> {
  const tab = tabs.tabs.find((item) => item.id === id);
  return settleDirty({
    dirty: isTabDirty(tab),
    ask: () => askDirty(tab ? tabDisplayTitle(tab) : '文档'),
    save: async () => (await saveTabById(id)).ok,
    discard: () => {
      const before = tabs;
      tabs = revertTabContent(tabs, id);
      if (tabs !== before) emitActiveDocument();
    },
  });
}

/**
 * 重新读当前文档。文件不在或读失败时不改标签里的正文。
 * 有未保存的修改时先问。读成功后基线换成磁盘上的正文。
 */
async function reloadActiveDocument(): Promise<ReloadIpc> {
  const active = getActiveTab(tabs);
  if (!active || active.kind !== 'doc' || !active.filePath.trim()) {
    return { ok: false, reason: 'no-file' };
  }
  const settled = await settleTab(active.id);
  if (settled === 'cancel') return { ok: false, reason: 'cancelled' };
  const current = tabs.tabs.find((item) => item.id === active.id) ?? active;
  const read = readDocumentForReload(current.filePath);
  const nextContent = contentAfterReload(current.content, read);
  if (read.ok) {
    tabs = adoptDiskContent(tabs, current.id, nextContent, fileMtime(current.filePath));
    emitActiveDocument();
    return { ok: true };
  }
  return { ok: false, reason: read.reason };
}

async function openExistingPath(p: string, quietBinary = false): Promise<string | null> {
  const raw = String(p ?? '').trim();
  if (!raw) return null;
  const resolved = path.resolve(raw);
  const kind = classifyOpen(resolved);
  if (kind === 'missing') {
    try {
      writeRecent(removeRecentFile(removeRecentFile(readRecent(), raw), resolved));
    } catch {
      /* ignore */
    }
    return null;
  }
  if (kind === 'binary') {
    if (quietBinary) console.info('[markly] 不是文本，不打开', resolved);
    else await explainNotText(resolved);
    return null;
  }
  await loadFileAsking(resolved, { quietBinary });
  emitActiveDocument();
  return resolved;
}

function newBlankTab(): void {
  const beforeCount = tabs.tabs.length;
  tabs = openBlankTab(tabs, nextTabId());
  stampActiveTab();
  if (tabs.tabs.length > beforeCount) tabLimitHold = false;
  emitActiveDocument();
  scheduleTabLimit();
}

function openSettings(): void {
  const beforeCount = tabs.tabs.length;
  tabs = openSettingsTab(tabs, nextTabId());
  stampActiveTab();
  if (tabs.tabs.length > beforeCount) tabLimitHold = false;
  emitActiveDocument();
  scheduleTabLimit();
}

function prefersDark(): boolean {
  return nativeTheme.shouldUseDarkColors;
}

function appearanceState(): Record<string, unknown> {
  const installed = getInstalledFontFamilies();
  return {
    ...readAppearance(appConfig, installed),
    prefersDark: prefersDark(),
    ...(installed !== undefined ? { systemFonts: [...installed] } : {}),
  };
}

/** 字体列表到了之后，记住的系统字体若这台电脑没有，就改回思源黑体。 */
function reconcileStoredReadingFont(installed: readonly string[]): void {
  const next = normalizeFontFamily(appConfig.editor.fontFamily, installed);
  if (next === appConfig.editor.fontFamily) return;
  appConfig.editor.fontFamily = next;
  saveAppConfigPatch({ editor: { fontFamily: next } });
  send({ type: 'CONFIG_CHANGE', payload: { config: appConfig } });
}

/** 外观设置落盘并广播；renderer 收到 CONFIG_CHANGE 后重出预览。 */
function updateAppearance(raw: unknown) {
  const patch = normalizeAppearancePatch(raw, getInstalledFontFamilies());
  if (patch) {
    if (patch.theme !== undefined) appConfig.editor.theme = patch.theme;
    if (patch.fontFamily !== undefined) appConfig.editor.fontFamily = patch.fontFamily;
    if (patch.fontSize !== undefined) {
      appConfig.editor.fontSize = patch.fontSize as ExtensionConfig['editor']['fontSize'];
    }
    saveAppConfigPatch({ editor: patch });
    send({ type: 'CONFIG_CHANGE', payload: { config: appConfig } });
  }
  return appearanceState();
}

function updateReaderPrefs(raw: unknown): ReaderPrefs {
  const patch = normalizeReaderPatch(raw);
  if (patch) {
    readerPrefs = { ...readerPrefs, ...patch };
    saveAppConfigPatch({
      reader: {
        copyOnSelect: readerPrefs.copyOnSelect,
        wordWrap: readerPrefs.wordWrap,
        maxOpenTabs: readerPrefs.maxOpenTabs,
        readingWidth: readerPrefs.readingWidth,
        showDocToc: readerPrefs.showDocToc,
      },
    });
    installAppMenu();
    if (patch.maxOpenTabs !== undefined) {
      tabLimitHold = false;
      scheduleTabLimit();
    }
    if (patch.readingWidth !== undefined || patch.showDocToc !== undefined || patch.wordWrap !== undefined) {
      send({ type: 'CONFIG_CHANGE', payload: { config: appConfig } });
    }
  }
  return { ...readerPrefs };
}

function writeSelectionClipboard(payload: unknown): boolean {
  const text = toSelectionClipboardText(payload);
  if (!text) return false;
  clipboard.writeText(text);
  return true;
}

function selectTab(id: string): void {
  const next = activateTab(tabs, String(id ?? ''));
  if (next === tabs) return;
  tabs = noteTabViewed(next, next.activeId, viewedNow());
  emitActiveDocument();
}

async function dropTab(id: string): Promise<void> {
  const target = String(id ?? '');
  const tab = tabs.tabs.find((item) => item.id === target);
  if (tab && isTabDirty(tab)) {
    const settled = await settleTab(target);
    if (settled === 'cancel') return;
  }
  const before = tabs;
  tabs = closeTab(tabs, target, nextTabId());
  if (tabs !== before) emitActiveDocument();
}

async function confirmQuitDirty(): Promise<boolean> {
  const ids = tabs.tabs.filter((tab) => isTabDirty(tab)).map((tab) => tab.id);
  for (const id of ids) {
    const settled = await settleTab(id);
    if (settled === 'cancel') return false;
  }
  return true;
}

/**
 * 把 Markdown 源 + 预览 HTML 写入系统剪贴板。
 * renderer 传入已抽好的载荷；缺 html 时本地 markdownToHtml 兜底（菜单在预览未就绪时仍能复制）。
 */
async function writeDocumentClipboard(payload?: { text?: unknown; html?: unknown }): Promise<boolean> {
  let fallbackHtml = '';
  const needsFallback = !(typeof payload?.html === 'string' && payload.html.length > 0);
  if (needsFallback) {
    try {
      fallbackHtml = await markdownToHtml(activeContent());
    } catch {
      fallbackHtml = '';
    }
  }
  const write = normalizeCopyPayload(payload, activeContent(), fallbackHtml);
  clipboard.write({ text: write.text, html: write.html });
  return true;
}

function exportFailureMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? '');
  return text.trim() || '导出失败';
}

async function reportExportError(error: string): Promise<ExportIpcResult> {
  console.error('[Markly] export failed', error);
  if (mainWindow && !mainWindow.isDestroyed()) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: '导出失败',
      message: '导出失败',
      detail: error,
    });
  }
  return { ok: false, error };
}

/**
 * 弹出保存对话框，HTML 写文件，PDF 用隐藏窗口打印。
 * 取消不提示；失败弹错误框，并把结果交回按钮（菜单调用时同样弹框）。
 */
async function runExport(format: unknown): Promise<ExportIpcResult> {
  if (!isAppExportFormat(format)) return reportExportError('请选择 PDF 或 HTML');
  const tab = getActiveTab(tabs);
  if (!tab || tab.kind === 'settings') return reportExportError('设置页不能导出');
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '窗口不可用' };
  if (exportBusy) return reportExportError('正在导出，请稍候');

  exportBusy = true;
  try {
    const documentsDir = app.getPath('documents');
    const suggested = suggestExportPath(tab.filePath || null, format, documentsDir);
    const picked = await dialog.showSaveDialog(mainWindow, {
      title: format === 'pdf' ? '导出 PDF' : '导出 HTML',
      defaultPath: suggested,
      filters: [{ name: format === 'pdf' ? 'PDF' : 'HTML', extensions: [format] }],
    });
    if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true };

    const outputPath = await exportMarkdownDocument({
      format,
      markdown: tab.content,
      tabKind: 'doc',
      sourcePath: tab.filePath || null,
      outputPath: picked.filePath,
      documentDir: tab.filePath ? path.dirname(tab.filePath) : '',
      includeToc: format === 'pdf' ? appConfig.export.pdf.includeToc !== false : true,
      htmlTheme: appConfig.export.html?.theme === 'print-friendly' ? 'print-friendly' : 'default',
      copyLocalImages: appConfig.export.html?.copyLocalImages !== false,
      assetsSubdirectory: appConfig.export.html?.assetsSubdirectory,
      mermaidScriptBundling:
        appConfig.export.diagram?.mermaidScriptBundling === 'external' ? 'external' : 'embedded',
      pdf: appConfig.export.pdf,
      printPdf: printHtmlToPdfFile,
    });
    return { ok: true, path: outputPath, format };
  } catch (error) {
    return reportExportError(exportFailureMessage(error));
  } finally {
    exportBusy = false;
  }
}

function requestRendererCopy(): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('app:copy-request');
    return;
  }
  void writeDocumentClipboard();
}

function installAppMenu(): void {
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac
        ? [
            {
              label: app.name,
              submenu: [
                { role: 'about' as const },
                { type: 'separator' as const },
                { label: '设置…', accelerator: 'CmdOrCtrl+,', click: () => openSettings() },
                { type: 'separator' as const },
                { role: 'quit' as const },
              ],
            },
          ]
        : []),
      {
        label: 'File',
        submenu: [
          { label: '新建标签页', accelerator: 'CmdOrCtrl+T', click: () => newBlankTab() },
          { label: '打开…', accelerator: 'CmdOrCtrl+O', click: () => void pickAndLoadFile() },
          {
            label: '打开文件夹…',
            accelerator: 'CmdOrCtrl+Shift+O',
            click: () => {
              void chooseFileTreeRoot();
            },
          },
          { type: 'separator' },
          {
            label: '保存',
            accelerator: 'CmdOrCtrl+S',
            enabled: rendererEditing,
            click: () => sendEditCommand('save'),
          },
          { type: 'separator' },
          { label: '导出 HTML…', click: () => void runExport('html') },
          { label: '导出 PDF…', click: () => void runExport('pdf') },
          { type: 'separator' },
          { label: '设置…', accelerator: 'CmdOrCtrl+,', click: () => openSettings() },
          { type: 'separator' },
          // Cmd/Ctrl+W 关标签（标签式应用惯例）；关窗口退到 Shift+Cmd/Ctrl+W
          { label: '关闭标签页', accelerator: 'CmdOrCtrl+W', click: () => void dropTab(tabs.activeId) },
          // 非 mac 保留 role 自带的 Ctrl+Q 退出，不挪到 Shift+Ctrl+W
          isMac
            ? { label: '关闭窗口', accelerator: 'Shift+CmdOrCtrl+W', role: 'close' as const }
            : { role: 'quit' as const },
        ],
      },
      {
        label: 'Edit',
        submenu: [
          { label: '撤销', accelerator: 'CmdOrCtrl+Z', click: () => sendEditCommand('undo') },
          { label: '重做', accelerator: 'Shift+CmdOrCtrl+Z', click: () => sendEditCommand('redo') },
          { label: '重做', accelerator: 'CmdOrCtrl+Y', visible: false, click: () => sendEditCommand('redo') },
          { type: 'separator' as const },
          { role: 'cut' as const },
          { role: 'copy' as const },
          { role: 'paste' as const },
          { role: 'selectAll' as const },
          { type: 'separator' as const },
          {
            label: '复制全文',
            accelerator: 'CmdOrCtrl+Shift+C',
            click: () => requestRendererCopy(),
          },
          { type: 'separator' as const },
          {
            label: '选择即复制',
            type: 'checkbox' as const,
            checked: readerPrefs.copyOnSelect,
            click: (item) => {
              updateReaderPrefs({ copyOnSelect: item.checked });
            },
          },
        ],
      },
    ])
  );
}

function hasLiveMainWindow(): boolean {
  return !!mainWindow && !mainWindow.isDestroyed();
}

function displayFrameFor(bounds: Rect) {
  const display = screen.getDisplayMatching(bounds);
  return { bounds: display.bounds, workArea: display.workArea };
}

/** macOS 上保证图标留在程序坞。窗口被拉去所有桌面时，系统有时会把图标拿掉。 */
function showDockIcon(): void {
  if (process.platform !== 'darwin' || !app.dock) return;
  try {
    app.setActivationPolicy('regular');
  } catch (error) {
    console.error('[Markly] 无法显示在程序坞', error);
  }
  void Promise.resolve(app.dock.show()).catch((error) => {
    console.error('[Markly] 无法显示在程序坞', error);
  });
}

/** 把主窗口显示出来并拿到前台。窗口已经在前面时只是再聚焦一次。 */
function revealMainWindow(): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  revealAppWindow(
    win,
    { focus: (options) => app.focus(options), showDock: showDockIcon },
    process.platform,
    displayFrameFor,
    (fn, ms) => {
      setTimeout(fn, ms);
    }
  );
}

function attachForegroundRecovery(win: BrowserWindow): void {
  const revealThis = (): void => {
    if (mainWindow !== win || win.isDestroyed()) return;
    revealMainWindow();
  };
  // 第一次 show 若发生在应用还没激活时，macOS 会把它丢掉；加载完成和稍后补一次。
  bindWindowRevealEvents(win, revealThis);
  scheduleHiddenWindowReveal(
    () => mainWindow === win && !win.isDestroyed() && (!win.isVisible() || win.isMinimized()),
    (delayMs) => {
      if (delayMs > 0) console.error('[Markly] 窗口仍未显示，再次拉到前台');
      revealThis();
    },
    (fn, ms) => {
      setTimeout(fn, ms);
    },
    process.platform
  );
}

function createWindow(): void {
  const initial = defaultWindowFrame(screen.getPrimaryDisplay().workArea);
  mainWindow = new BrowserWindow({
    x: initial.x,
    y: initial.y,
    width: initial.width,
    height: initial.height,
    title: 'Markly',
    // 等内容能画出来再显示。macOS 从访达打开时，构造函数里立刻显示经常不会出现在屏幕上。
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  const created = mainWindow;
  created.on('close', (event) => {
    if (allowClose) return;
    const dirty = tabs.tabs.some((tab) => isTabDirty(tab));
    if (!dirty) return;
    event.preventDefault();
    void confirmQuitDirty().then((ok) => {
      if (!ok || created.isDestroyed()) return;
      allowClose = true;
      created.close();
    });
  });
  created.on('closed', () => {
    allowClose = false;
    if (mainWindow === created) mainWindow = null;
  });
  attachForegroundRecovery(created);
  attachOversizedWindowGuard(
    {
      isDestroyed: () => created.isDestroyed(),
      isFullScreen: () => created.isFullScreen(),
      isSimpleFullScreen: () => created.isSimpleFullScreen(),
      getBounds: () => created.getBounds(),
      setBounds: (bounds) => {
        created.setBounds(bounds);
      },
      on: (_event, listener) => {
        created.on('show', listener);
      },
    },
    displayFrameFor
  );
  // 拦截 iframe 内 target=_blank 的新窗口请求，转交系统浏览器；renderer 负责给外部 <a> 加 target=_blank
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  // 拖文档到界面（含预览 iframe 内部）会触发文件 URL 导航：拦下来当「打开文档」处理；
  // 其它导航一律阻止——应用窗口不能被拖拽或链接带离自己的界面。
  const guardNavigation = (ev: { preventDefault: () => void }, url: string): void => {
    ev.preventDefault();
    if (!/^file:\/\//i.test(url)) return;
    let dropped = '';
    try {
      dropped = fileURLToPath(url);
    } catch {
      return;
    }
    void loadFileAsking(dropped, { quietBinary: true }).then(() => emitActiveDocument());
  };
  mainWindow.webContents.on('will-navigate', (ev, url) => guardNavigation(ev, url));
  // 沙箱 iframe 里落下文件走的是 frame 级导航；老版本 Electron 没有该事件时自然不触发
  mainWindow.webContents.on(
    'will-frame-navigate' as never,
    ((ev: { preventDefault: () => void }, details: { url?: string }) =>
      guardNavigation(ev, String(details?.url ?? ''))) as never
  );
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  updateWindowTitle();
}

// macOS：通过 “用 Markly 打开” 触发；多选多个文件会连续触发多次，各自进一个标签
app.on('open-file', (e, p) => {
  e.preventDefault();
  handleExternalFileOpen(p, {
    appReady: app.isReady(),
    hasLiveWindow: hasLiveMainWindow(),
    // 冷启动：留给 app.whenReady() 消费（loadFile + createWindow）
    queueFile: (filePath) => pendingFiles.push(filePath),
    loadFile: (filePath) => loadFileAsking(filePath),
    createWindow,
    emitActiveDocument,
    revealWindow: revealMainWindow,
  });
});

app.whenReady().then(() => {
  showDockIcon();
  const stateDir = path.join(app.getPath('home'), '.markly');
  try {
    fs.mkdirSync(stateDir, { recursive: true });
  } catch {
    /* ignore */
  }
  store = new JsonStore({ name: 'markly-state', cwd: stateDir });

  appConfig = loadAppConfig();
  readerPrefs = readReaderPrefs(appConfig);
  void listInstalledFontFamilies()
    .then((installed) => reconcileStoredReadingFont(installed))
    .catch((err) => console.warn('[markly] 枚举系统字体失败', err));

  // 初始文件来源：open-file 待处理 > 命令行文档参数 > 初始空白标签（占位正文见 tabs.BLANK_TAB_CONTENT）
  // 开发时 argv 前两项是 Electron 和脚本，不能当成要打开的文档。
  const argFiles = userLaunchArgs(process.argv, app.isPackaged).filter((a) => {
    try {
      return fs.existsSync(a);
    } catch {
      return false;
    }
  });
  const initial = pendingFiles.length > 0 ? pendingFiles : argFiles;
  for (const p of initial) {
    const kind = classifyOpen(p);
    if (kind === 'binary') {
      pendingBinaryNotice = p;
      console.info('[markly] 不是文本，不打开', p);
      continue;
    }
    if (kind === 'missing' && !isOpenableDocumentName(p)) continue;
    loadFile(p);
  }
  pendingFiles = [];

  const bridge = createHostBridge({
    config: appConfig,
    store,
    sendToRenderer: send,
    getCurrentContent: () => activeContent(),
    getCurrentFilePath: () => activeFilePath(),
    getCurrentDocDir: () => {
      const p = activeFilePath();
      return p ? path.dirname(p) : process.cwd();
    },
    setCurrentContent: (s) => {
      const before = isTabDirty(getActiveTab(tabs));
      tabs = setActiveContent(tabs, s);
      if (before !== isTabDirty(getActiveTab(tabs))) {
        pushTabs();
        updateWindowTitle();
      }
    },
    getPrefersDark: prefersDark,
    getWordWrap: () => readerPrefs.wordWrap,
    getShowDocToc: () => readerPrefs.showDocToc,
    getReadingWidth: () => readerPrefs.readingWidth,
  });

  // 主题设为 auto 时，系统明暗切换要即时反映到预览与外壳
  nativeTheme.on('updated', () => {
    if (appConfig.editor.theme === 'auto') {
      send({ type: 'CONFIG_CHANGE', payload: { config: appConfig } });
    }
  });

  ipcMain.on('host:msg', (_e, msg) => {
    void bridge.handleMessage(msg);
  });
  ipcMain.on('host:store:get', (e, key) => {
    e.returnValue = store.get(key);
  });
  ipcMain.on('host:store:set', (e, key, val) => {
    store.set(key, val);
    e.returnValue = true;
  });
  ipcMain.handle('app:open-file', () => pickAndLoadFile());
  ipcMain.handle('app:open-path', (_e, filePath: unknown, quiet: unknown) =>
    openExistingPath(typeof filePath === 'string' ? filePath : '', quiet === true)
  );
  ipcMain.handle('app:reload-document', () => reloadActiveDocument());
  ipcMain.handle('app:save-document', () => saveTabById(tabs.activeId));
  ipcMain.handle('app:settle-edits', () => settleTab(tabs.activeId));
  ipcMain.on('app:editing', (_e, on: unknown) => {
    const next = on === true;
    if (next === rendererEditing) return;
    rendererEditing = next;
    installAppMenu();
  });
  ipcMain.handle('app:recent-files:list', () => readRecent());
  ipcMain.handle('app:recent-files:remove', (_e, filePath: unknown) => {
    const p = typeof filePath === 'string' ? filePath : '';
    return writeRecent(removeRecentFile(readRecent(), p));
  });
  ipcMain.handle('app:recent-files:clear', () => {
    writeRecent([]);
    return [];
  });
  ipcMain.handle('app:file-tree:root', () => readFileTreeRoot());
  ipcMain.handle('app:file-tree:pick', () => chooseFileTreeRoot());
  ipcMain.handle('app:file-tree:set-root', (_e, raw: unknown) =>
    commitFileTreeRoot(typeof raw === 'string' ? raw : '')
  );
  ipcMain.handle('app:reveal-in-folder', (_e, filePath: unknown) => {
    const raw = typeof filePath === 'string' ? filePath.trim() : '';
    if (!raw) return false;
    shell.showItemInFolder(path.resolve(raw));
    return true;
  });
  ipcMain.handle('app:rename-file', (_e, payload: unknown) => {
    const obj = payload && typeof payload === 'object' ? (payload as { from?: unknown; name?: unknown }) : {};
    const from = typeof obj.from === 'string' ? obj.from : '';
    const name = typeof obj.name === 'string' ? obj.name : '';
    return renameOpenedFile(from, name);
  });
  ipcMain.handle('app:trash-file', (_e, filePath: unknown) =>
    trashOpenedFile(typeof filePath === 'string' ? filePath : '')
  );
  ipcMain.handle('app:file-info', (_e, filePath: unknown) => {
    const target = typeof filePath === 'string' ? filePath.trim() : '';
    if (!target) return { ok: false, path: '', error: '没有要查看的项目' };
    const resolved = path.resolve(target);
    try {
      const stat = fs.statSync(resolved);
      return shapeFileInfo({
        path: resolved,
        isDirectory: stat.isDirectory(),
        size: stat.isFile() ? stat.size : undefined,
        mtimeMs: stat.mtimeMs,
      });
    } catch (error) {
      console.warn('[markly] 读取文件信息失败', { file: resolved, error });
      return { ok: false, path: resolved, error: fileInfoError(error, resolved) };
    }
  });
  ipcMain.handle('app:new-document', (_e, payload: unknown) => {
    const obj = payload && typeof payload === 'object' ? (payload as { dir?: unknown; name?: unknown }) : {};
    const dir = typeof obj.dir === 'string' ? obj.dir : '';
    const name = typeof obj.name === 'string' ? obj.name : '';
    const plan = planNewDocument(dir, name);
    if (!plan.ok) return { ok: false, path: '', error: plan.error };
    // 目标目录必须已存在且是文件夹，不 mkdir（避免静默重建已删除目录）。
    const dirCheck = ensureDirectoryExists(dir);
    if (!dirCheck.ok) return { ok: false, path: '', error: dirCheck.error };
    // 原子创建：同名（含大小写差异）由文件系统判定，绝不覆盖任何已有文件。
    const created = createEmptyFile(plan.path);
    if (!created.ok) return { ok: false, path: '', error: created.error };
    return { ok: true, path: created.path, error: '' };
  });
  const searches = new WeakMap<Electron.WebContents, AbortController>();
  ipcMain.handle('app:file-tree:search', ({ sender }, dir, query, showHidden) => {
    searches.get(sender)?.abort();
    if (typeof dir !== 'string' || typeof query !== 'string' || !query) return;
    const controller = new AbortController();
    searches.set(sender, controller);
    return searchFileTree(dir, query, showHidden === true, controller.signal);
  });
  ipcMain.handle('app:file-tree:list', (_e, dir: unknown, showHidden: unknown) => {
    // 目录树从文件系统根铺开，不再限制在曾经选过的文件夹里。
    const target = typeof dir === 'string' ? dir.trim() : '';
    const root = filesystemRootOf(target);
    if (!root) return listFileTree('', '');
    return listFileTree(target, root, showHidden === true);
  });
  ipcMain.handle('app:list-dir-markdown', (_e, payload?: { filePath?: unknown; offset?: unknown }) => {
    const filePath = typeof payload?.filePath === 'string' ? payload.filePath.trim() : '';
    const offset = typeof payload?.offset === 'number' && Number.isFinite(payload.offset) ? payload.offset : 0;
    const dir = filePath ? path.dirname(filePath) : '';
    return listMarkdownFilesPage(dir, offset, DIR_MD_PAGE_SIZE);
  });
  ipcMain.handle('app:copy-document', (_e, payload?: { text?: unknown; html?: unknown }) =>
    writeDocumentClipboard(payload)
  );
  ipcMain.handle('app:export-document', (_e, format: unknown) => runExport(format));
  // 圆角框点选：原文写入剪贴板，空字符串也要能复制，不能退回整篇文档
  ipcMain.handle('app:copy-text', (_e, text: unknown) => {
    if (typeof text !== 'string') return false;
    clipboard.writeText(text);
    return true;
  });
  ipcMain.handle('app:copy-selection', (_e, payload: unknown) => writeSelectionClipboard(payload));
  ipcMain.on('host:current-file-path', (e) => {
    e.returnValue = activeFilePath();
  });

  // 标签页：renderer 只持有视图（id/title/filePath），增删切都回主进程改唯一状态源
  ipcMain.on('app:tabs:state', (e) => {
    e.returnValue = summarizeTabs(tabs);
  });
  ipcMain.handle('app:tabs:new', () => {
    newBlankTab();
    return summarizeTabs(tabs);
  });
  ipcMain.handle('app:tabs:activate', (_e, id: unknown) => {
    selectTab(typeof id === 'string' ? id : '');
    return summarizeTabs(tabs);
  });
  ipcMain.handle('app:tabs:close', (_e, id: unknown) => {
    dropTab(typeof id === 'string' ? id : '');
    return summarizeTabs(tabs);
  });
  ipcMain.handle('app:tabs:settings', () => {
    openSettings();
    return summarizeTabs(tabs);
  });

  // 外观设置：读当前值 + 落盘补丁
  ipcMain.on('app:settings:get', (e) => {
    e.returnValue = appearanceState();
  });
  ipcMain.handle('app:settings:update', (_e, patch: unknown) => updateAppearance(patch));
  ipcMain.handle('app:fonts:list', () => listInstalledFontFamilies());
  ipcMain.on('app:reader:get', (e) => {
    e.returnValue = { ...readerPrefs };
  });
  ipcMain.handle('app:reader:update', (_e, patch: unknown) => updateReaderPrefs(patch));

  // 应用菜单：File → Open（Cmd/Ctrl+O）+ Edit（系统复制角色，否则 macOS 上 Cmd+C 无效）
  installAppMenu();

  // open-file 若赶在本回调之前已经建过窗口，这里不能再盖一个空白窗口。
  // 那种窗口可能先起来、文件稍后才读进标签，所以要再推一次正文。
  if (hasLiveMainWindow()) {
    emitActiveDocument();
    revealMainWindow();
  } else {
    createWindow();
  }
  flushBinaryNotice();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  // 点程序坞，或系统在启动后把应用变为当前应用。ready 之前不能创建窗口。
  handleAppActivate({
    appReady: app.isReady(),
    hasLiveWindow: hasLiveMainWindow(),
    createWindow,
    revealWindow: revealMainWindow,
  });
});
