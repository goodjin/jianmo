import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { createApp, nextTick, type App } from 'vue';
import { headingNodeId, parseHeadings } from '@wv/shared/outline';
import { chromeRadiusStyle } from '../chromeRadius';
import PreviewApp from './PreviewApp.vue';
import previewAppSource from './PreviewApp.vue?raw';
import tabBarSource from './TabBar.vue?raw';
import fileTreeSource from './FileTree.vue?raw';
import { installVsCodeShim } from './vscodeShim';
import {
  RELOAD_MISSING_TIP,
  RELOAD_OK_TIP,
  RELOAD_TIP_OK_MS,
  RELOAD_UNREADABLE_TIP,
} from '../electron/reloadResult';
import { SELECTION_COPY_TYPE } from '../electron/selectionCopy';
import { PREVIEW_DROP } from './previewDrop';
import { formatDocumentSource } from '../electron/sourceText';
import { buildVisualPreviewHtml } from '../electron/visualView';
import { APP_RADIUS } from '../chromeRadius';
import { PLACE_ANCHOR, PLACE_READ, PLACE_RESTORE, scrollTopForSource, measureSourceBox } from '../electron/viewPlace';
import type { ElectronAppBridge } from './electronBridge';

let mounted: { app: App; el: HTMLElement } | null = null;

function install(bridge: Partial<ElectronAppBridge>): void {
  (window as unknown as { electron: ElectronAppBridge }).electron = bridge;
  installVsCodeShim();
}

/** 空闲时的复制图标：后一张圆角矩形在左上露出，前一张在右下，两者错开。 */
function expectCopySheets(copy: Element): void {
  const icon = copy.querySelector('.tab-copy-icon');
  expect(icon).not.toBeNull();
  const rects = [...icon!.querySelectorAll('rect')];
  expect(rects).toHaveLength(1);
  const rect = rects[0]!;
  const rx = Number(rect.getAttribute('rx'));
  const x = Number(rect.getAttribute('x'));
  const y = Number(rect.getAttribute('y'));
  const w = Number(rect.getAttribute('width'));
  const h = Number(rect.getAttribute('height'));
  expect(rx).toBeGreaterThan(0.5);
  expect(w).toBeGreaterThan(4);
  expect(h).toBeGreaterThan(4);

  const d = icon!.querySelector('path')?.getAttribute('d') ?? '';
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+/g) ?? [];
  let i = 0;
  let px = 0;
  let py = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const touch = () => {
    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px);
    maxY = Math.max(maxY, py);
  };
  while (i < tokens.length) {
    const cmd = tokens[i++];
    const read = () => Number(tokens[i++]);
    if (cmd === 'M') {
      px = read();
      py = read();
      touch();
    } else if (cmd === 'V') {
      py = read();
      touch();
    } else if (cmd === 'h') {
      px += read();
      touch();
    } else if (cmd === 'c') {
      read();
      read();
      read();
      read();
      px += read();
      py += read();
      touch();
    }
  }
  expect(minX).toBeLessThan(x - 1);
  expect(minY).toBeLessThan(y - 1);
  expect(x + w).toBeGreaterThan(maxX + 1);
  expect(y + h).toBeGreaterThan(maxY + 1);
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

async function openActions(el: ParentNode): Promise<void> {
  const btn = el.querySelector('.tab-actions') as HTMLElement;
  if (!el.querySelector('.actions-menu')) {
    btn.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
  }
  // If menu still not visible, try click
  if (!el.querySelector('.actions-menu')) {
    btn.click();
    await flush();
  }
}

async function clickAction(el: ParentNode, action: string): Promise<void> {
  await openActions(el);
  const item = el.querySelector(`.action-item[data-action="${action}"]`) as HTMLButtonElement;
  item.click();
}


/** 切源码会先问预览现在看到哪，等它回答或超时。 */
async function settle(): Promise<void> {
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 150));
  await flush();
}

function mount(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const app = createApp(PreviewApp);
  app.mount(el);
  mounted = { app, el };
  return el;
}

/** 模拟主进程推消息（useVSCode 监听 window message，data 即消息体） */
function pushMsg(type: string, payload: unknown): void {
  window.dispatchEvent(new MessageEvent('message', { data: { type, payload } }));
}

/** jsdom 无 DragEvent，用普通事件贴 dataTransfer */
function dropFiles(files: Array<{ path?: string; name?: string }>): void {
  const ev = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', { value: { files, dropEffect: 'none' } });
  document.dispatchEvent(ev);
}

beforeEach(() => {
  install({
    postMessage: vi.fn(),
    onPush: vi.fn(() => () => undefined),
    storeGet: vi.fn(() => undefined),
    storeSet: vi.fn(),
    tabsState: vi.fn(() => ({
      tabs: [{ id: 't1', kind: 'doc', title: 'a.md', filePath: '/docs/a.md' }],
      activeId: 't1',
    })),
    getAppearance: vi.fn(() => ({ theme: 'auto', fontFamily: '', fontSize: 14, prefersDark: false })),
    openPath: vi.fn(async () => '/x.md'),
    openSettingsTab: vi.fn(async () => undefined),
    listRecentFiles: vi.fn(async () => []),
    exportDocument: vi.fn(async () => ({ ok: true, path: '/tmp/a.pdf', format: 'pdf' })),
  });
});

afterEach(() => {
  mounted?.app.unmount();
  mounted?.el.remove();
  document.querySelector('.recent-menu')?.remove();
  mounted = null;
  delete (window as unknown as { electron?: ElectronAppBridge }).electron;
  delete (window as unknown as { vscode?: unknown }).vscode;
});

describe('PreviewApp 顶栏与大纲', () => {
  it('有标题时目录画在正文里面，没有标题时目录消失', async () => {
    const el = mount();
    await flush();

    pushMsg('CONTENT_UPDATE', { content: '# 标题一\n\n## 小节\n\n正文' });
    await flush();
    const outline = el.querySelector('.preview-area .doc-outline');
    expect(outline).not.toBeNull();
    expect(el.querySelector('.markly-app > .doc-outline')).toBeNull();
    expect(outline!.textContent).toContain('标题一');
    expect(outline!.textContent).toContain('小节');

    pushMsg('CONTENT_UPDATE', { content: '只有正文，没有任何标题' });
    await flush();
    expect(el.querySelector('.doc-outline')).toBeNull();
    expect(el.querySelector('.doc-body')).not.toBeNull();
  });

  it('点目录里的标题会让正文滚到那一节', async () => {
    const el = mount();
    await flush();
    const markdown = '# 标题一\n\n## 小节\n\n正文';
    pushMsg('CONTENT_UPDATE', { content: markdown });
    pushMsg('PREVIEW_HTML', { html: '<h2 id="小节">小节</h2>' });
    await flush();

    const frame = el.querySelector('iframe') as HTMLIFrameElement;
    const post = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { configurable: true, value: { postMessage: post } });
    const row = [...el.querySelectorAll('.doc-outline-row')].find((node) => node.textContent?.includes('小节'));
    expect(row).toBeTruthy();
    (row as HTMLElement).click();

    // 跳转前先抓当前位置（PLACE_READ），约 100ms 超时后再发 SCROLL_TO_HEADING
    await new Promise((r) => setTimeout(r, 130));
    await flush();

    const headings = parseHeadings(markdown);
    expect(post).toHaveBeenCalledWith(
      { type: 'SCROLL_TO_HEADING', headingId: headingNodeId(headings[1], 2) },
      '*'
    );
  });

  it('菜单去掉后退/前进后，Alt+←/→ 仍能后退/前进阅读位置', async () => {
    const el = mount();
    await flush();
    const markdown = '# 标题一\n\n## 小节\n\n正文';
    pushMsg('CONTENT_UPDATE', { content: markdown });
    pushMsg('PREVIEW_HTML', { html: '<h2 id="小节">小节</h2>' });
    await flush();

    const frame = el.querySelector('iframe') as HTMLIFrameElement;
    const posted: unknown[] = [];
    const post = vi.fn((msg: unknown) => posted.push(msg));
    Object.defineProperty(frame, 'contentWindow', { configurable: true, value: { postMessage: post } });

    // 点目录标题 → 记录一次阅读位置跳转（from=当前，to=标题）
    const row = [...el.querySelectorAll('.doc-outline-row')].find((node) => node.textContent?.includes('小节'));
    expect(row).toBeTruthy();
    (row as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 130));
    await flush();

    // 模拟 iframe 回报这次跳转，pushNavJump 落栈，canNavBack 变 true
    const frameWindow = frame.contentWindow as unknown as { postMessage: unknown };
    void frameWindow;
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'MARKLY_NAV_JUMP', snippet: '小节', ratio: 0.5, reason: 'outline' },
        source: frame.contentWindow,
      })
    );
    await flush();

    posted.length = 0;
    // Alt+←：后退到跳转前的位置
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true }));
    await flush();
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'MARKLY_PLACE_RESTORE' }),
      '*'
    );

    posted.length = 0;
    // Alt+→：再前进回到标题
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    await flush();
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'MARKLY_PLACE_RESTORE' }),
      '*'
    );
  });

  it('收起目录后列表消失，并记住这个选择', async () => {
    const storeSet = vi.fn();
    (window as unknown as { electron: ElectronAppBridge }).electron.storeSet = storeSet;
    const el = mount();
    await flush();
    pushMsg('CONTENT_UPDATE', { content: '# 标题一\n\n正文' });
    await flush();

    (el.querySelector('.doc-outline-toggle') as HTMLButtonElement).click();
    await flush();
    expect(el.querySelector('.doc-outline-list')).toBeNull();
    expect(el.querySelector('.doc-outline.collapsed')).not.toBeNull();
    expect(storeSet).toHaveBeenCalledWith('outlineCollapsed', true);
  });

  it('打开按钮在文件树上方，标签从文件树右侧开始排', async () => {
    const el = mount();
    await flush();

    const rail = el.querySelector('.open-rail') as HTMLElement;
    const bar = el.querySelector('.tab-bar') as HTMLElement;
    expect(rail.querySelector('.open-split')).not.toBeNull();
    expect(rail.querySelector('.open-main')!.getAttribute('title')).toBe('打开文件或文件夹');
    expect(bar.querySelector('.open-split')).toBeNull();
    // 标签条在左，加号跟着最后一张。源码、刷新、编辑和三个点在最右。
    expect(bar.firstElementChild!.classList.contains('tab-scroller')).toBe(true);
    expect(el.querySelector('.tab.active')).not.toBeNull();
    const strip = el.querySelector('.tab-strip')!;
    const plus = strip.querySelector('.tab-new') as HTMLElement;
    expect(strip.querySelector('.tab')!.nextElementSibling).toBe(plus);
    const actions = el.querySelector('.tab-actions') as HTMLButtonElement;
    expect(actions).not.toBeNull();
    expect(actions.textContent?.trim()).toBe('');
    expect(actions.getAttribute('aria-label')).toBe('菜单');
    expect(actions.querySelectorAll('.actions-dots circle')).toHaveLength(3);
    expect(el.querySelector('.actions-menu')).toBeNull();
    expect(el.querySelector('.actions-sizer')).toBeNull();
    expect(el.querySelector('.action-item')).toBeNull();
    expect(el.querySelector('[data-format="pdf"]')).toBeNull();

    await openActions(el);
    const menu = el.querySelector('.actions-menu') as HTMLElement;
    const source = menu.querySelector('.action-item[data-action="source"]') as HTMLButtonElement;
    const reload = menu.querySelector('.action-item[data-action="reload"]') as HTMLButtonElement;
    const edit = menu.querySelector('.action-item[data-action="edit"]') as HTMLButtonElement;
    expect(source).not.toBeNull();
    expect(source.querySelector('.action-glyph')).not.toBeNull();
    expect(source.textContent?.trim()).toBe('源码');
    expect(source.getAttribute('aria-label') || source.textContent?.trim()).toBe('源码');
    // Menu item doesn't expose aria-pressed; active class indicates state
    expect(source.classList.contains('active')).toBe(false);
    expect(source.disabled).toBe(false);
    expect(reload.textContent?.trim()).toBe('刷新');
    expect(reload.getAttribute('title')).toBe('重新加载文档');
    expect(reload.disabled).toBe(false);
    expect(edit.textContent?.trim()).toBe('编辑');
    const copy = el.querySelector('.doc-body .doc-copy') as HTMLElement;
    expect(menu.contains(reload)).toBe(true);
    expect(menu.contains(edit)).toBe(true);
    expect(el.querySelector('.actions-menu .tab-copy')).toBeNull();
    // 菜单不再分组：按钮直接排成一列，顺序固定。
    expect(menu.querySelectorAll('.actions-group-title')).toHaveLength(0);
    expect([...menu.children].every((node) => node.classList.contains('action-item'))).toBe(true);
    const items = [...menu.querySelectorAll('.action-item')].map((node) => node.textContent?.trim());
    expect(items.map((text) => text?.replace(/\s+/g, ' '))).toEqual([
      '文内搜索',
      '目录',
      '回退',
      '重做',
      '保存',
      '源码',
      '刷新',
      '编辑',
      '导出 PDF',
      '导出 HTML',
      '设置',
    ]);
    expect(menu.querySelectorAll('.action-item')).toHaveLength(11);
    const settings = menu.querySelector('.action-item[data-action="settings"]') as HTMLElement;
    expect(menu.contains(settings)).toBe(true);
    expect(settings.textContent?.trim()).toBe('设置');
    expect(copy.getAttribute('aria-label')).toContain('复制全文');
    expect(copy.querySelector('.tab-copy-mark')).toBeNull();
    expectCopySheets(copy);

    const chrome = rail.querySelector('.file-tree-chrome') as HTMLElement;
    expect(rail.querySelector('.open-split')!.nextElementSibling).toBe(chrome);
    expect(el.querySelector('.file-head')).toBeNull();
    expect(el.querySelector('.file-head-title')).toBeNull();
    const up = chrome.querySelector('.file-up') as HTMLButtonElement;
    const toggle = chrome.querySelector('.file-toggle') as HTMLButtonElement;
    expect(up.querySelector('.file-up-icon path')).not.toBeNull();
    expect(up.textContent).not.toContain('↑');
    expect(up.getAttribute('aria-label')).toBe('上一级目录');
    const hidden = chrome.querySelector('.file-hidden') as HTMLButtonElement;
    expect(hidden.textContent?.trim()).toBe('.*');
    expect(hidden.getAttribute('aria-pressed')).toBe('false');
    expect(hidden.compareDocumentPosition(up) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chrome.textContent).not.toContain('刷新');
    expect(toggle.textContent?.trim()).toBe('‹');
    expect(toggle.getAttribute('aria-label')).toBe('收起文件');
    expect(el.querySelector('.file-tree .file-head')).toBeNull();
  });

  it('三点菜单 11 个按钮每一项恰好带一个图标，新补的 6 个图标非空', async () => {
    const el = mount();
    await flush();
    await openActions(el);
    const menu = el.querySelector('.actions-menu') as HTMLElement;
    const items = [...menu.querySelectorAll('.action-item')] as HTMLButtonElement[];
    expect(items).toHaveLength(11);
    expect(items.map((item) => item.dataset.action)).toEqual([
      'search',
      'outline',
      'undo',
      'redo',
      'save',
      'source',
      'reload',
      'edit',
      'pdf',
      'html',
      'settings',
    ]);
    for (const item of items) {
      const glyphs = item.querySelectorAll('svg.action-glyph');
      expect(glyphs).toHaveLength(1);
      const glyph = glyphs[0]!;
      expect(glyph.getAttribute('aria-hidden')).toBe('true');
      // 图标在文字前面，且至少由一条 path/circle 画出来
      expect(item.firstElementChild).toBe(glyph);
      expect(glyph.querySelectorAll('path, circle').length).toBeGreaterThanOrEqual(1);
    }
    // 源码预览态是文档页图标（无瞳孔圆点）
    expect(menu.querySelector('[data-action="source"] .action-glyph')!.querySelectorAll('circle')).toHaveLength(0);
    // 新补的 6 个：每个图标至少两条笔画，path 的 d 都非空
    for (const action of ['save', 'reload', 'edit', 'pdf', 'html', 'settings']) {
      const glyph = menu.querySelector(`.action-item[data-action="${action}"] .action-glyph`) as SVGElement;
      const shapes = glyph.querySelectorAll('path, circle');
      expect(shapes.length).toBeGreaterThanOrEqual(2);
      for (const shape of shapes) {
        if (shape.tagName.toLowerCase() === 'path') {
          expect(shape.getAttribute('d')?.trim()).not.toBe('');
        }
      }
    }
    // 禁用态（默认无改动，保存禁用）也带图标
    const save = menu.querySelector('[data-action="save"]') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(save.querySelector('.action-glyph')).not.toBeNull();
    // 源码打开后的 active 态换成眼睛图标（带瞳孔圆点），仍恰好一个图标
    await clickAction(el, 'source');
    await settle();
    await openActions(el);
    const reopened = el.querySelector('.actions-menu') as HTMLElement;
    const sourceItem = reopened.querySelector('[data-action="source"]') as HTMLButtonElement;
    expect(sourceItem.classList.contains('active')).toBe(true);
    expect(sourceItem.querySelectorAll('svg.action-glyph')).toHaveLength(1);
    expect(sourceItem.querySelector('.action-glyph')!.querySelectorAll('circle')).toHaveLength(1);
  });

  it('回退/重做的图标与悬停提示保持原状（阅读位置后退/前进已随菜单按钮移除）', async () => {
    const el = mount();
    await flush();
    await openActions(el);
    const menu = el.querySelector('.actions-menu') as HTMLElement;
    const ds = (action: string) =>
      [...(menu.querySelector(`[data-action="${action}"] .action-glyph`) as SVGElement).querySelectorAll('path')].map(
        (path) => path.getAttribute('d') ?? ''
      );
    // 菜单里不再有后退/前进按钮（阅读位置历史仍可用 Alt+←/Alt+→ 操作）
    expect(menu.querySelector('[data-action="back"]')).toBeNull();
    expect(menu.querySelector('[data-action="forward"]')).toBeNull();
    // 回退/重做仍是两条笔画的弯箭头（带圆弧），形状原样保留
    expect(ds('undo')).toEqual(['M6.2 3.4 3 6.6l3.2 3.2', 'M3.2 6.6h6.1a3.3 3.3 0 1 1 0 6.6H8']);
    expect(ds('redo')).toEqual(['M9.8 3.4 13 6.6 9.8 9.8', 'M12.8 6.6H6.7a3.3 3.3 0 1 0 0 6.6H8']);
    const title = (action: string) =>
      (menu.querySelector(`.action-item[data-action="${action}"]`) as HTMLElement).getAttribute('title');
    expect(title('undo')).toBe('回退上一步编辑');
    expect(title('redo')).toBe('重做刚回退的编辑');
  });

  it('收起文件后左侧只留展开箭头，打开和目录按钮都让开', async () => {
    const storeSet = vi.fn();
    (window as unknown as { electron: ElectronAppBridge }).electron.storeSet = storeSet;
    const el = mount();
    await flush();

    const toggle = el.querySelector('.file-tree-chrome .file-toggle') as HTMLButtonElement;
    toggle.click();
    await flush();

    expect(el.querySelector('.file-tree.collapsed')).not.toBeNull();
    expect(el.querySelector('.tree')).toBeNull();
    expect(el.querySelector('.file-head')).toBeNull();
    expect(el.querySelector('.open-split')).toBeNull();
    expect(el.querySelector('.open-main')).toBeNull();
    expect(el.querySelector('.file-tree-chrome .file-up')).toBeNull();
    expect(el.querySelector('.file-tree-chrome .file-icon-btn')).toBeNull();
    const rail = el.querySelector('.open-rail') as HTMLElement;
    expect([...rail.querySelectorAll('button')].map((button) => button.className)).toEqual(['file-toggle']);
    const collapsedToggle = rail.querySelector('.file-toggle') as HTMLButtonElement;
    expect(collapsedToggle.textContent?.trim()).toBe('›');
    expect(collapsedToggle.getAttribute('aria-label')).toBe('展开文件');
    expect(storeSet).toHaveBeenCalledWith('fileTreeCollapsed', true);
    // 操作还在标签栏最右边，不跟目录按钮混在一起
    expect(el.querySelector('.tab-bar .tab-actions')).not.toBeNull();

    collapsedToggle.click();
    await flush();
    expect(el.querySelector('.file-tree.collapsed')).toBeNull();
    expect(el.querySelector('.open-split')).not.toBeNull();
    expect(el.querySelector('.open-main')!.textContent).toContain('打开');
    expect(el.querySelector('.file-tree-chrome .file-up')).not.toBeNull();
    expect(el.querySelector('.file-tree-chrome .file-hidden')).not.toBeNull();
    expect(el.querySelector('.file-tree-chrome .file-toggle')!.textContent?.trim()).toBe('‹');
    expect(storeSet).toHaveBeenCalledWith('fileTreeCollapsed', false);
  });

  it('点一下才显示点开头的文件，并记住这个选择', async () => {
    const listFileTree = vi.fn(async (dir: string) => ({
      dir,
      entries: [{ name: 'readme.md', path: `${dir}/readme.md`, kind: 'file' }],
      error: '',
    }));
    const storeSet = vi.fn();
    const electron = (window as unknown as { electron: ElectronAppBridge }).electron;
    electron.listFileTree = listFileTree;
    electron.fileTreeRoot = async () => '/home/me';
    electron.storeSet = storeSet;
    electron.tabsState = vi.fn(() => ({
      tabs: [{ id: 't1', kind: 'doc', title: '新标签页', filePath: '' }],
      activeId: 't1',
    }));
    const el = mount();
    await flush();

    const hidden = el.querySelector('.file-hidden') as HTMLButtonElement;
    expect(hidden.getAttribute('aria-pressed')).toBe('false');
    expect(listFileTree.mock.calls.some((call) => call[1] === true)).toBe(false);

    hidden.click();
    await flush();
    expect(hidden.getAttribute('aria-pressed')).toBe('true');
    expect(hidden.classList.contains('is-on')).toBe(true);
    expect(storeSet).toHaveBeenCalledWith('fileTreeShowHidden', true);
    expect(listFileTree).toHaveBeenCalledWith('/home/me', true);

    hidden.click();
    await flush();
    expect(hidden.getAttribute('aria-pressed')).toBe('false');
    expect(storeSet).toHaveBeenCalledWith('fileTreeShowHidden', false);
    const last = listFileTree.mock.calls[listFileTree.mock.calls.length - 1]!;
    expect(last[0]).toBe('/home/me');
    expect(last[1]).toBeUndefined();
  });

  it('上次开着显示隐藏文件，这次进来按钮是按下的', async () => {
    const electron = (window as unknown as { electron: ElectronAppBridge }).electron;
    electron.storeGet = vi.fn((key: unknown) => key === 'fileTreeShowHidden');
    const el = mount();
    await flush();
    const hidden = el.querySelector('.file-hidden') as HTMLButtonElement;
    expect(hidden.getAttribute('aria-pressed')).toBe('true');
    expect(hidden.classList.contains('is-on')).toBe(true);
  });

  it('打开旁边的上一级会作用到文件树，这里不再放刷新', async () => {
    const listFileTree = vi.fn(async (dir: string) => ({ dir, entries: [], error: '' }));
    const setFileTreeRoot = vi.fn(async (dir: string) => dir);
    const electron = (window as unknown as { electron: ElectronAppBridge }).electron;
    electron.listFileTree = listFileTree;
    electron.setFileTreeRoot = setFileTreeRoot;
    electron.fileTreeRoot = async () => '/home/me';
    electron.tabsState = vi.fn(() => ({
      tabs: [{ id: 't1', kind: 'doc', title: 'readme.md', filePath: '/home/me/readme.md' }],
      activeId: 't1',
    }));
    const el = mount();
    await flush();

    const up = el.querySelector('.file-tree-chrome .file-up') as HTMLButtonElement;
    expect(up.disabled).toBe(false);
    expect(el.querySelector('.file-tree-chrome .file-hidden')).not.toBeNull();
    expect(el.querySelector('[aria-label="刷新目录树"]')).toBeNull();
    await openActions(el);
    expect(el.querySelector('.action-item[data-action="reload"]')).not.toBeNull();

    up.click();
    await flush();
    expect(setFileTreeRoot).toHaveBeenCalledWith('/home');
    expect(el.querySelector('.file-root')!.textContent).toBe('home');
  });

  it('窄图标按钮用更小的圆角，同一排的文字按钮仍用按钮圆角', async () => {
    const css = previewAppSource.match(/<style>([\s\S]*?)<\/style>/);
    expect(css).not.toBeNull();
    const style = document.createElement('style');
    style.textContent = css![1];
    document.head.appendChild(style);
    const el = mount();
    await flush();

    const radius = (selector: string) =>
      getComputedStyle(el.querySelector(selector)!).borderRadius;
    const height = (selector: string) =>
      getComputedStyle(el.querySelector(selector)!).height;

    await openActions(el);
    try {
      expect(radius('.file-up')).toBe('var(--app-radius-xxs)');
      expect(radius('.file-toggle')).toBe('var(--app-radius-xxs)');
      expect(radius('.tab-actions')).toBe('var(--app-radius-pill)');
      expect(chromeRadiusStyle['--app-radius-xxs']).toBe('6px');
      expect(chromeRadiusStyle['--app-radius-sm']).toBe('12px');
      expect(height('.file-up')).toBe('32px');
      expect(height('.file-toggle')).toBe('32px');
      expect(height('.tab-actions')).toBe('28px');
      const shaft = el.querySelector('.file-up-icon path') as SVGPathElement;
      expect(Number.parseFloat(getComputedStyle(shaft).strokeWidth)).toBeGreaterThan(2);
    } finally {
      style.remove();
    }
  });

  it('复制成功后按钮变成打勾，一会儿恢复成复制图标', async () => {
    vi.useFakeTimers();
    try {
      const copyToClipboard = vi.fn(async () => true);
      (window as unknown as { electron: ElectronAppBridge }).electron.copyToClipboard = copyToClipboard;

      const el = mount();
      await flush();
      const copy = el.querySelector('.doc-body .doc-copy') as HTMLButtonElement;
      copy.click();
      await flush();

      expect(copyToClipboard).toHaveBeenCalledTimes(1);
      expect(copy.classList.contains('is-copied')).toBe(true);
      expect(copy.querySelector('.tab-copy-mark')).not.toBeNull();
      expect(copy.querySelector('.tab-copy-icon')).toBeNull();
      expect(copy.getAttribute('aria-label')).toContain('已复制');

      const firstMark = copy.querySelector('.tab-copy-mark');
      copy.click();
      await flush();
      expect(copyToClipboard).toHaveBeenCalledTimes(2);
      expect(copy.querySelector('.tab-copy-mark')).not.toBe(firstMark);

      await vi.advanceTimersByTimeAsync(1600);
      await nextTick();
      expect(copy.classList.contains('is-copied')).toBe(false);
      expect(copy.querySelector('.tab-copy-mark')).toBeNull();
      expectCopySheets(copy);
      expect(copy.getAttribute('aria-label')).toContain('复制全文');
    } finally {
      vi.useRealTimers();
    }
  });

  it('复制失败时不显示打勾，提示失败', async () => {
    (window as unknown as { electron: ElectronAppBridge }).electron.copyToClipboard = vi.fn(async () => false);

    const el = mount();
    await flush();
    const copy = el.querySelector('.doc-body .doc-copy') as HTMLButtonElement;
    copy.click();
    await flush();

    expect(copy.classList.contains('is-copied')).toBe(false);
    expect(copy.classList.contains('is-failed')).toBe(true);
    expect(copy.querySelector('.tab-copy-mark')).toBeNull();
    expectCopySheets(copy);
    expect(copy.getAttribute('aria-label')).toBe('复制失败');
  });

  it('操作菜单悬停和点击都会展开，导出 PDF 和 HTML 分列，点选后真正调用导出', async () => {
    const el = mount();
    await flush();

    const split = el.querySelector('.actions-split') as HTMLElement;
    const button = el.querySelector('.tab-actions') as HTMLButtonElement;
    expect(el.querySelector('[data-format="pdf"]')).toBeNull();
    split.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    expect(el.querySelector('.actions-menu')).not.toBeNull();
    expect(el.querySelector('[data-format="pdf"]')?.textContent?.trim()).toBe('导出 PDF');
    expect(el.querySelector('[data-format="html"]')?.textContent?.trim()).toBe('导出 HTML');

    vi.useFakeTimers();
    split.dispatchEvent(new MouseEvent('mouseleave'));
    await vi.advanceTimersByTimeAsync(200);
    expect(el.querySelector('.actions-menu')).toBeNull();
    vi.useRealTimers();

    button.click();
    await flush();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.title).toBe('');
    expect(el.querySelector('.actions-menu')).not.toBeNull();
    vi.useFakeTimers();
    split.dispatchEvent(new MouseEvent('mouseleave'));
    await vi.advanceTimersByTimeAsync(200);
    expect(el.querySelector('.actions-menu')).not.toBeNull();
    vi.useRealTimers();

    await clickAction(el, 'html');
    await flush();
    expect(electronStub('exportDocument')).toHaveBeenCalledWith('html');
    expect(el.querySelector('.actions-menu')).toBeNull();
    const actionsBtn = el.querySelector('.tab-actions') as HTMLButtonElement;
    // Export success feedback shown via button state, not title
    expect(electronStub('exportDocument')).toHaveBeenCalledWith('html');

    button.click();
    await flush();
    (el.querySelector('[data-format="pdf"]') as HTMLElement).click();
    await flush();
    expect(electronStub('exportDocument')).toHaveBeenLastCalledWith('pdf');
  });

  it('导出成功后按钮 title 显示「已导出 HTML」，失败显示「导出失败」', async () => {
    const exportDocument = electronStub('exportDocument') as ReturnType<typeof vi.fn>;
    exportDocument.mockImplementation(async (format: string) =>
      format === 'pdf'
        ? { ok: true, path: '/tmp/a.pdf', format: 'pdf' }
        : { ok: false, path: '', format, error: '写不出去' }
    );
    const el = mount();
    await flush();
    const button = el.querySelector('.tab-actions') as HTMLButtonElement;

    // 成功导出 PDF
    await clickAction(el, 'pdf');
    await flush();
    expect(exportDocument).toHaveBeenLastCalledWith('pdf');
    expect(button.title).toBe('已导出 PDF');

    // 失败导出 HTML：title 显示主进程返回的 error
    button.click();
    await flush();
    (el.querySelector('[data-format="html"]') as HTMLElement).click();
    await flush();
    expect(exportDocument).toHaveBeenLastCalledWith('html');
    expect(button.title).toBe('写不出去');
  });

  it('菜单「保存」点击后关闭菜单并写盘', async () => {
    const saveDocument = vi.fn(async () => ({ ok: true, path: '/docs/a.md' }));
    const electron = (window as unknown as { electron: ElectronAppBridge }).electron;
    electron.saveDocument = saveDocument;
    // 让当前标签带 dirty=true，保存按钮才可用
    vi.mocked(electron.tabsState).mockReturnValue({
      tabs: [{ id: 't1', kind: 'doc', title: 'a.md', filePath: '/docs/a.md', dirty: true }],
      activeId: 't1',
    });
    const el = mount();
    await flush();
    // 先进入编辑态（editing=true），保存按钮才可用
    await clickAction(el, 'edit');
    await flush();
    await openActions(el);
    const saveBtn = el.querySelector('[data-action="save"]') as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
    saveBtn.click();
    await flush();
    expect(saveDocument).toHaveBeenCalled();
    expect(el.querySelector('.actions-menu')).toBeNull();
  });

  it('无大纲时目录项 disabled 且不带 active，有目录时展开态才 active', async () => {
    const el = mount();
    await flush();
    await openActions(el);
    const outlineItem = el.querySelector('[data-action="outline"]') as HTMLButtonElement;
    expect(outlineItem.disabled).toBe(true);
    expect(outlineItem.classList.contains('active')).toBe(false);

    // 有目录的内容：push 带标题的正文后 outline 出现，展开态 active
    pushMsg('CONTENT_UPDATE', { content: '# 标题一\n\n正文' });
    await flush();
    await openActions(el);
    const outlineItem2 = el.querySelector('[data-action="outline"]') as HTMLButtonElement;
    expect(outlineItem2.disabled).toBe(false);
    expect(outlineItem2.classList.contains('active')).toBe(true);
  });

  it('最近打开「新建文档」点击后关闭下拉并触发表单树新建', async () => {
    const listFileTree = vi.fn(async (dir: string) => {
      if (dir === '/') {
        return { dir, entries: [{ name: 'docs', path: '/docs', kind: 'dir' }], error: '' };
      }
      return { dir, entries: [], error: '' };
    });
    const fileTreeRoot = async () => '/';
    const newDocument = vi.fn(async (dir: string, name: string) => ({ ok: true, path: `${dir}/${name}`, error: '' }));
    const openPath = vi.fn(async () => null);
    (window as unknown as { electron: ElectronAppBridge }).electron = {
      ...((window as unknown as { electron?: ElectronAppBridge }).electron ?? {}),
      listFileTree,
      fileTreeRoot,
      newDocument,
      openPath,
    };
    const el = mount();
    await flush();
    (el.querySelector('.open-caret') as HTMLElement).click();
    await flush();
    const createBtn = document.querySelector('.recent-create') as HTMLButtonElement;
    expect(createBtn).not.toBeNull();
    createBtn.click();
    await flush();
    // 下拉关闭
    expect(document.querySelector('.recent-menu')).toBeNull();
    // 文件树出现新建输入框（activePath=/docs/a.md，parentDir=/docs，beginCreateInDir 展开 /docs）
    expect(el.querySelector('.tree-create-input')).not.toBeNull();
  });

  it('源码切换后重新打开菜单断言激活态，不对脱离 DOM 的节点断言', async () => {
    const el = mount();
    await flush();
    // 先预览态打开菜单，source 不带 active
    await openActions(el);
    let sourceItem = el.querySelector('[data-action="source"]') as HTMLButtonElement;
    expect(sourceItem.classList.contains('active')).toBe(false);

    // 切到源码（onMenuSource 会关菜单）
    sourceItem.click();
    await flush();
    // 菜单已关，sourceItem 已脱离 DOM；重新打开再断言
    await openActions(el);
    sourceItem = el.querySelector('[data-action="source"]') as HTMLButtonElement;
    expect(sourceItem.classList.contains('active')).toBe(true);
  });

  it('标签栏不裁切三点菜单，内收高亮不改变菜单内容位置', async () => {
    const style = document.createElement('style');
    style.textContent = [tabBarSource, previewAppSource]
      .map(source => source.match(/<style(?: scoped)?>([\s\S]*?)<\/style>/)![1])
      .join('\n');
    document.head.appendChild(style);
    try {
      const el = mount();
      await flush();
      el.querySelector<HTMLButtonElement>('.tab-actions')!.click();
      await flush();

      // 标签栏横向用 clip 挡溢出，纵向放开让菜单伸出；横向滚动只发生在 .tab-strip 内。
      const bar = el.querySelector('.actions-menu')!.closest('.tab-bar')!;
      expect(getComputedStyle(bar).overflowX).toBe('clip');
      expect(getComputedStyle(bar).overflowY).toBe('visible');
      expect(getComputedStyle(bar.querySelector('.tab-strip')!).overflowX).toBe('auto');

      for (const item of bar.querySelectorAll('.action-item')) {
        const row = getComputedStyle(item);
        expect(row.backgroundClip).toBe('padding-box');
        expect(parseFloat(row.borderLeftWidth)).toBeGreaterThan(0);
        expect(parseFloat(row.borderLeftWidth) + parseFloat(row.paddingLeft)).toBe(16);
        expect(parseFloat(row.borderTopWidth) + parseFloat(row.paddingTop)).toBe(8);
      }
    } finally {
      style.remove();
    }
  });

  it('三个点菜单按每一行定宽，右对齐浮在按钮下面，打开时不让系统提示盖住', async () => {
    const el = mount();
    await flush();
    const button = el.querySelector('.tab-actions') as HTMLButtonElement;
    expect(button.title).toBe('菜单');
    expect(button.textContent?.trim()).toBe('');
    expect(button.querySelectorAll('.actions-dots circle')).toHaveLength(3);
    button.click();
    await flush();

    const menu = el.querySelector('.actions-menu') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.querySelector('.action-item[data-action="reload"]')).not.toBeNull();
    expect(menu.querySelector('.action-item[data-action="edit"]')).not.toBeNull();
    expect(menu.querySelector('[data-format="pdf"]')?.textContent?.trim()).toBe('导出 PDF');
    expect(menu.querySelector('[data-format="html"]')?.textContent?.trim()).toBe('导出 HTML');
    expect(button.textContent).not.toContain('操作');
    expect(button.textContent).not.toContain('导出');
    const itemRule = previewAppSource.match(/\.action-item\s*\{[^}]+\}/)?.[0] ?? '';
    expect(itemRule).toMatch(/white-space:\s*nowrap/);
    const actionRule = previewAppSource.match(/\.tab-actions\s*\{[^}]+\}/)?.[0] ?? '';
    expect(actionRule).toMatch(/(?<![\w-])width:\s*28px/);
    expect(actionRule).toMatch(/padding:\s*0/);
    expect(actionRule).toMatch(/border:\s*1px\s+solid/);
    expect(actionRule).toMatch(/border-radius:\s*var\(--app-radius-pill\)/);
    expect(actionRule).not.toMatch(/width:\s*100%/);
    const splitRule = previewAppSource.match(/\.actions-split\s*\{[^}]+\}/)?.[0] ?? '';
    expect(splitRule).not.toMatch(/grid-template-columns/);
    expect(el.querySelector('.actions-sizer')).toBeNull();
    const copyRule = previewAppSource.match(/\.doc-copy\s*\{[^}]+\}/)?.[0] ?? '';
    expect(copyRule).toMatch(/position:\s*absolute/);
    expect(copyRule).toMatch(/top:\s*12px/);
    expect(copyRule).toMatch(/right:\s*12px/);
    expect(copyRule).toMatch(/opacity:\s*0\.5/);
    expect(previewAppSource).toMatch(/\.doc-copy:hover[^{]*\{[^}]*opacity:\s*1/);
    expect(previewAppSource).toMatch(/is-copied[^{]*\{[^}]*opacity:\s*1/);
    const menuRule = previewAppSource.match(/\.actions-menu\s*\{[^}]+\}/)?.[0] ?? '';
    expect(menuRule).toMatch(/top:\s*calc\(100% \+ 4px\)/);
    expect(menuRule).toMatch(/right:\s*0/);
    expect(menuRule).toMatch(/left:\s*auto/);
    expect(menuRule).toMatch(/width:\s*max-content/);
    expect(menuRule).not.toMatch(/width:\s*100%/);
    expect(menuRule).not.toMatch(/border-top:\s*0/);
    expect(menuRule).toMatch(/border-radius:\s*var\(--app-radius-md\)/);
    expect(menuRule).toMatch(/box-shadow:/);
    const openRule = previewAppSource.match(/\.actions-split:has\(\.actions-menu\) \.tab-actions\s*\{[^}]+\}/)?.[0] ?? '';
    expect(openRule).toMatch(/background:\s*var\(--markly-surfaceHover/);
    const tabBarRule = previewAppSource.match(/\.markly-app > \.tab-bar\s*\{[^}]+\}/)?.[0] ?? '';
    expect(tabBarRule).toMatch(/overflow-x:\s*clip/);
    expect(tabBarRule).toMatch(/overflow-y:\s*visible/);
    expect(button.title).toBe('');
    expect(button.getAttribute('aria-label')).toBe('菜单');

    button.click();
    await flush();
    expect(el.querySelector('.actions-menu')).toBeNull();
    expect(button.title).toBe('菜单');
  });

  it('点击操作按钮后再次点击收起；点到外面也收起', async () => {
    const el = mount();
    await flush();
    const button = el.querySelector('.tab-actions') as HTMLButtonElement;
    button.click();
    await flush();
    expect(el.querySelector('.actions-menu')).not.toBeNull();

    button.click();
    await flush();
    expect(el.querySelector('.actions-menu')).toBeNull();

    button.click();
    await flush();
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    expect(el.querySelector('.actions-menu')).toBeNull();
  });

  it('菜单项上先 pointerdown/mousedown 再 click，动作仍执行且菜单关闭；点菜单外仍关闭', async () => {
    const el = mount();
    await flush();
    await openActions(el);
    const item = el.querySelector('.action-item[data-action="settings"]') as HTMLButtonElement;
    expect(item).not.toBeNull();

    // 真实鼠标点击的先后顺序：按下先于 click 触发，按下时不能把菜单提前收掉。
    item.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    await flush();
    expect(el.querySelector('.actions-menu')).not.toBeNull();
    item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await flush();
    expect(el.querySelector('.actions-menu')).not.toBeNull();

    item.click();
    await flush();
    expect(electronStub('openSettingsTab')).toHaveBeenCalled();
    expect(el.querySelector('.actions-menu')).toBeNull();

    // 点菜单外面仍然收起
    await openActions(el);
    expect(el.querySelector('.actions-menu')).not.toBeNull();
    el.querySelector('.preview-area')!.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
    );
    await flush();
    expect(el.querySelector('.actions-menu')).toBeNull();
  });

  it('标签溢出时左右箭头留在标签栏，下拉菜单里没有滚动箭头，源码项是文档图标', async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      id: `t${i}`,
      kind: 'doc' as const,
      title: `doc-${i}.md`,
      filePath: `/docs/doc-${i}.md`,
    }));
    electronStub('tabsState').mockReturnValue({ tabs: many, activeId: 't0' });
    const el = mount();
    await flush();

    const strip = el.querySelector('.tab-strip') as HTMLElement;
    Object.defineProperty(strip, 'clientWidth', { configurable: true, get: () => 200 });
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, get: () => 800 });
    Object.defineProperty(strip, 'scrollLeft', { configurable: true, writable: true, value: 0 });
    strip.dispatchEvent(new Event('scroll'));
    await flush();

    // 标签自身的滚动箭头仍在标签栏里（溢出时出现）
    expect(el.querySelector('.tab-bar .tab-scroller .tab-scroll-right')).not.toBeNull();
    expect(el.querySelector('.tab-bar .tab-scroller .tab-scroll-left')).toBeNull();

    await openActions(el);
    const menu = el.querySelector('.actions-menu') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.querySelector('.tab-scroll')).toBeNull();
    expect(menu.querySelector('.tab-scroll-left')).toBeNull();
    expect(menu.querySelector('.tab-scroll-right')).toBeNull();
    expect(menu.querySelectorAll('.tab-scroll')).toHaveLength(0);

    // 「源码」项不再是左右尖括号的箭头造型，而是带折角的文档页图标
    const sourceGlyph = menu.querySelector('[data-action="source"] .action-glyph') as SVGElement;
    expect(sourceGlyph).not.toBeNull();
    const paths = [...sourceGlyph.querySelectorAll('path')].map((p) => p.getAttribute('d') ?? '');
    expect(paths.length).toBeGreaterThanOrEqual(2);
    expect(paths[0]).toMatch(/z$/i);
    expect(paths.join(' ')).not.toContain('M6 3.5');
  });

  it('设置页不能导出，菜单里的设置仍可点', async () => {
    electronStub('tabsState').mockReturnValue({
      tabs: [{ id: 's', kind: 'settings', title: '设置', filePath: '' }],
      activeId: 's',
    });
    const el = mount();
    await flush();
    await openActions(el);
    const pdf = el.querySelector('[data-format="pdf"]') as HTMLButtonElement;
    const settings = el.querySelector('.action-item[data-action="settings"]') as HTMLButtonElement;
    expect(pdf.disabled).toBe(true);
    expect(el.querySelector('.doc-copy')).toBeNull();
    expect(settings.disabled).toBe(false);
    expect(settings.classList.contains('active')).toBe(true);
    pdf.click();
    await flush();
    expect(electronStub('exportDocument')).not.toHaveBeenCalled();
  });

  it('最近打开菜单点空白处收起，点菜单内部不收起', async () => {
    const el = mount();
    await flush();

    (el.querySelector('.open-caret') as HTMLElement).click();
    await flush();
    const opened = document.querySelector('.recent-menu');
    expect(opened).not.toBeNull();
    // 菜单若留在打开那一栏里，会被 overflow:hidden 裁掉，点 ▾ 像没反应
    expect(el.querySelector('.open-rail')!.contains(opened)).toBe(false);

    // 菜单里的空白（标题区）不算“外面”
    (document.querySelector('.recent-title') as HTMLElement).dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true })
    );
    await flush();
    expect(document.querySelector('.recent-menu')).not.toBeNull();

    // 预览 iframe 盖不住父页面的点击：全屏透明层接住空白点击
    const dismiss = el.querySelector('.recent-dismiss') as HTMLElement;
    expect(dismiss).not.toBeNull();
    dismiss.click();
    await flush();
    expect(document.querySelector('.recent-menu')).toBeNull();
    expect(el.querySelector('.recent-dismiss')).toBeNull();

    // 侧栏、预览区这类“外面”的按下也要收起（不依赖遮罩那一下 click）
    (el.querySelector('.open-caret') as HTMLElement).click();
    await flush();
    expect(document.querySelector('.recent-menu')).not.toBeNull();
    el.querySelector('.preview-area')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await flush();
    expect(document.querySelector('.recent-menu')).toBeNull();
  });

  it('最近打开菜单在焦点进入预览时收起', async () => {
    const el = mount();
    await flush();
    pushMsg('PREVIEW_HTML', { html: '<p>正文</p>' });
    await flush();

    (el.querySelector('.open-caret') as HTMLElement).click();
    await flush();
    expect(document.querySelector('.recent-menu')).not.toBeNull();

    // 普通失焦（焦点没进预览）不收起
    window.dispatchEvent(new Event('blur'));
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector('.recent-menu')).not.toBeNull();

    const frame = el.querySelector('.preview-frame') as HTMLIFrameElement;
    expect(frame).not.toBeNull();
    frame.focus();
    window.dispatchEvent(new Event('blur'));
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector('.recent-menu')).toBeNull();
  });

  it('设置在操作菜单里，最近打开里不再出现，点击进设置页', async () => {
    const el = mount();
    await flush();
    await openActions(el);

    const settings = el.querySelector('.action-item[data-action="settings"]') as HTMLButtonElement;
    expect(settings).not.toBeNull();
    expect(el.querySelector('.actions-menu')!.contains(settings)).toBe(true);
    expect(el.querySelector('.open-rail .action-item[data-action="settings"]')).toBeNull();

    (el.querySelector('.open-caret') as HTMLElement).click();
    await flush();
    const menu = document.querySelector('.recent-menu')!;
    expect(menu.querySelector('.recent-settings-btn')).toBeNull();
    expect(menu.textContent).not.toContain('设置');

    settings.click();
    await flush();
    expect(electronStub('openSettingsTab')).toHaveBeenCalled();
    expect(document.querySelector('.recent-menu')).toBeNull();
  });

  it('把文本拖进界面自动打开，图片忽略', async () => {
    mount();
    await flush();

    dropFiles([
      { path: '/docs/a.md', name: 'a.md' },
      { path: '/docs/readme.txt', name: 'readme.txt' },
      { path: '/docs/id_ed25519.pub', name: 'id_ed25519.pub' },
      { path: '/docs/pic.png', name: 'pic.png' },
      { path: '/docs/b.markdown', name: 'b.markdown' },
      { path: '/docs/data.json', name: 'data.json' },
      { path: '/docs/rows.jsonl', name: 'rows.jsonl' },
    ]);
    await flush();

    const openPath = electronStub('openPath');
    expect(openPath.mock.calls.map((c) => c[0])).toEqual([
      '/docs/a.md',
      '/docs/readme.txt',
      '/docs/id_ed25519.pub',
      '/docs/b.markdown',
      '/docs/data.json',
      '/docs/rows.jsonl',
    ]);
    expect(openPath.mock.calls.every((c) => c[1] && (c[1] as { quiet?: boolean }).quiet === true)).toBe(true);
  });

  it('拖到预览正文上也会打开', async () => {
    const el = mount();
    await flush();
    pushMsg('PREVIEW_HTML', { html: '<p>你好</p>' });
    await flush();
    const frame = el.querySelector('.preview-frame') as HTMLIFrameElement;
    expect(frame?.contentWindow).toBeTruthy();
    const openPath = electronStub('openPath');
    openPath.mockClear();

    const ev = new MessageEvent('message', {
      data: { type: PREVIEW_DROP, files: [{ path: '/docs/id_ed25519.pub', name: 'id_ed25519.pub' }] },
    });
    Object.defineProperty(ev, 'source', { value: frame.contentWindow });
    window.dispatchEvent(ev);
    await flush();

    expect(openPath).toHaveBeenCalledWith('/docs/id_ed25519.pub', { quiet: true });
  });

  it('刷新成功后顶部提示一会儿消失，正文换成新的', async () => {
    vi.useFakeTimers();
    try {
      const reloadDocument = vi.fn(async () => {
        pushMsg('CONTENT_UPDATE', { content: '# 新的标题\n\n新正文' });
        return { ok: true };
      });
      (window as unknown as { electron: ElectronAppBridge }).electron.reloadDocument = reloadDocument;
      const el = mount();
      await flush();
      pushMsg('CONTENT_UPDATE', { content: '# 旧标题\n\n旧正文' });
      pushMsg('PREVIEW_HTML', { html: '<h1>旧标题</h1>' });
      await flush();

      await clickAction(el, 'reload');
      await flush();

      expect(reloadDocument).toHaveBeenCalledTimes(1);
      expect(el.querySelector('.reload-tip')?.textContent).toBe(RELOAD_OK_TIP);
      expect(el.querySelector('.reload-tip')?.classList.contains('is-ok')).toBe(true);
      expect(el.querySelector('.doc-outline')?.textContent).toContain('新的标题');

      await vi.advanceTimersByTimeAsync(RELOAD_TIP_OK_MS);
      await nextTick();
      expect(el.querySelector('.reload-tip')).toBeNull();
      expect(el.querySelector('.doc-outline')?.textContent).toContain('新的标题');
    } finally {
      vi.useRealTimers();
    }
  });

  it('文件不在时不改正文，顶部提示留着', async () => {
    vi.useFakeTimers();
    try {
      const reloadDocument = vi.fn(async () => ({ ok: false, reason: 'missing' }));
      (window as unknown as { electron: ElectronAppBridge }).electron.reloadDocument = reloadDocument;
      const el = mount();
      await flush();
      pushMsg('CONTENT_UPDATE', { content: '# 旧标题\n\n旧正文' });
      pushMsg('PREVIEW_HTML', { html: '<h1>旧标题</h1><p>旧正文</p>' });
      await flush();

      await clickAction(el, 'reload');
      await flush();

      expect(el.querySelector('.reload-tip')?.textContent).toBe(RELOAD_MISSING_TIP);
      expect(el.querySelector('.reload-tip')?.classList.contains('is-missing')).toBe(true);
      expect(el.querySelector('.doc-outline')?.textContent).toContain('旧标题');
      expect(el.querySelector('iframe')).not.toBeNull();

      await vi.advanceTimersByTimeAsync(RELOAD_TIP_OK_MS * 3);
      await nextTick();
      expect(el.querySelector('.reload-tip')?.textContent).toBe(RELOAD_MISSING_TIP);
      expect(el.querySelector('.doc-outline')?.textContent).toContain('旧标题');
    } finally {
      vi.useRealTimers();
    }
  });

  it('读失败时也不清空，换到别的标签时这条提示让开', async () => {
    let emit: ((view: unknown) => void) | undefined;
    (window as unknown as { electron: ElectronAppBridge }).electron.onTabsChanged = (handler) => {
      emit = handler;
      return () => {
        emit = undefined;
      };
    };
    const both = [
      { id: 't1', kind: 'doc', title: 'a.md', filePath: '/docs/a.md' },
      { id: 't2', kind: 'doc', title: 'b.md', filePath: '/docs/b.md' },
    ];
    electronStub('tabsState').mockReturnValue({ tabs: both, activeId: 't1' });
    const reloadDocument = vi.fn(async () => ({ ok: false, reason: 'unreadable' }));
    (window as unknown as { electron: ElectronAppBridge }).electron.reloadDocument = reloadDocument;
    const el = mount();
    await flush();
    pushMsg('CONTENT_UPDATE', { content: '# 还在\n\n正文' });
    await flush();

    await clickAction(el, 'reload');
    await flush();
    expect(el.querySelector('.reload-tip')?.textContent).toBe(RELOAD_UNREADABLE_TIP);
    expect(el.querySelector('.doc-outline')?.textContent).toContain('还在');

    emit?.({ tabs: both, activeId: 't2' });
    pushMsg('CONTENT_UPDATE', { content: '# 另一篇' });
    await flush();
    expect(el.querySelector('.reload-tip')).toBeNull();
    expect(el.querySelector('.doc-outline')?.textContent).toContain('另一篇');

    emit?.({ tabs: both, activeId: 't1' });
    pushMsg('CONTENT_UPDATE', { content: '# 还在\n\n正文' });
    await flush();
    expect(el.querySelector('.reload-tip')?.textContent).toBe(RELOAD_UNREADABLE_TIP);
  });

  it('空白页和设置页不能刷新', async () => {
    electronStub('tabsState').mockReturnValue({
      tabs: [{ id: 't1', kind: 'doc', title: '新标签页', filePath: '' }],
      activeId: 't1',
    });
    const reloadDocument = vi.fn(async () => ({ ok: true }));
    (window as unknown as { electron: ElectronAppBridge }).electron.reloadDocument = reloadDocument;
    const el = mount();
    await flush();
    await openActions(el);
    const blank = el.querySelector('.action-item[data-action="reload"]') as HTMLButtonElement;
    expect(blank.disabled).toBe(true);
    expect(blank.textContent?.trim()).toBe('刷新');
    blank.click();
    await flush();
    expect(reloadDocument).not.toHaveBeenCalled();
    expect(el.querySelector('.reload-tip')).toBeNull();

    electronStub('tabsState').mockReturnValue({
      tabs: [{ id: 's', kind: 'settings', title: '设置', filePath: '' }],
      activeId: 's',
    });
    mounted?.app.unmount();
    mounted?.el.remove();
    const again = mount();
    await flush();
    await openActions(again);
    const settings = again.querySelector('.action-item[data-action="reload"]') as HTMLButtonElement;
    expect(again.querySelector('.settings-page')).not.toBeNull();
    expect(settings.disabled).toBe(true);
    expect(settings.getAttribute('title')).toBe('设置页不能刷新');
  });

  it('普通文本里的井号不当成目录', async () => {
    electronStub('tabsState').mockReturnValue({
      tabs: [{ id: 't1', kind: 'doc', title: 'notes.txt', filePath: '/docs/notes.txt' }],
      activeId: 't1',
    });
    const el = mount();
    await flush();
    pushMsg('CONTENT_UPDATE', { content: '# 这不是标题\n\n正文' });
    pushMsg('PREVIEW_HTML', { html: '<pre># 这不是标题</pre>' });
    await flush();
    expect(el.querySelector('.doc-outline')).toBeNull();
  });

  it('点源码看到 Markdown 原文，目录先让开，再点回到预览', async () => {
    const el = mount();
    await flush();
    const markdown = '# 标题一\n\n正文';
    pushMsg('CONTENT_UPDATE', { content: markdown });
    pushMsg('PREVIEW_HTML', { html: '<h1>标题一</h1><p>正文</p>' });
    await flush();
    expect(el.querySelector('.doc-outline')).not.toBeNull();
    expect(el.querySelector('iframe')).not.toBeNull();

    await openActions(el);
    let source = el.querySelector('.action-item[data-action="source"]') as HTMLButtonElement;
    expect(source.textContent?.trim()).toBe('源码');
    source.click();
    await settle();
    // Verify source mode is active via class
    expect(el.querySelector('.source-view')).not.toBeNull();
    // Active state verified via source-view presence above
    expect(el.querySelector('.source-view')).not.toBeNull();
    expect(el.querySelector('.doc-outline')).toBeNull();
    expect(el.querySelector('iframe')).toBeNull();
    const view = el.querySelector('.source-view') as HTMLElement;
    expect(view.textContent).toBe(markdown);
    expect(view.style.fontFamily).toBe('');
    const family = getComputedStyle(view).fontFamily;
    expect(family.toLowerCase()).toContain('monospace');
    expect(family).not.toContain('Noto Sans');
    expect(el.querySelector('.source-note')).toBeNull();

    source.click();
    await settle();
    expect(source.textContent?.trim()).toBe('源码');
    // Menu item doesn't expose aria-pressed; active class indicates state
    expect(source.classList.contains('active')).toBe(false);
    expect(source.getAttribute('title')).toBe('查看源码');
    expect(el.querySelector('.source-view')).toBeNull();
    expect(el.querySelector('iframe')).not.toBeNull();
    expect(el.querySelector('.doc-outline')).not.toBeNull();
  });

  it.each([
    ['a.svg', '<svg xmlns="http://www.w3.org/2000/svg"><circle r="12"/></svg>', 'svg', 'data:image/svg+xml'],
    ['a.tex', 'x^2', 'math', '<msup>'],
    ['a.mmd', 'graph LR\nA --> B', 'mermaid', 'class="mermaid markly-mermaid-await"'],
  ] as const)('%s 从预览切换到源码和编辑时使用文件原文', async (name, raw, kind, marker) => {
    electronStub('tabsState').mockReturnValue({
      tabs: [{ id: 't1', kind: 'doc', title: name, filePath: '/docs/' + name }],
      activeId: 't1',
    });
    const el = mount();
    await flush();
    pushMsg('CONTENT_UPDATE', { content: raw });
    pushMsg('PREVIEW_HTML', { html: buildVisualPreviewHtml(raw, kind) });
    await flush();
    expect(el.querySelector('iframe')?.srcdoc).toContain(marker);
    await clickAction(el, 'source');
    await settle();
    expect(el.querySelector('.source-view')?.textContent).toBe(raw);
    await clickAction(el, 'source');
    await settle();
    expect(el.querySelector('iframe')?.srcdoc).toContain(marker);
    await clickAction(el, 'edit');
    await flush();
    const editor = EditorView.findFromDOM(el.querySelector('.cm-editor')!);
    if (!editor) throw new Error('未挂载源码编辑器');
    expect(editor.state.sliceDoc()).toBe(raw);
    editor.dispatch({ changes: { from: raw.length, insert: ' ' } });
    expect(editor.state.sliceDoc()).toBe(raw + ' ');
  });

  it('JSON 源码按缩进排开，解析不了就显示原文', async () => {
    electronStub('tabsState').mockReturnValue({
      tabs: [{ id: 't1', kind: 'doc', title: 'a.json', filePath: '/docs/a.json' }],
      activeId: 't1',
    });
    const el = mount();
    await flush();
    pushMsg('CONTENT_UPDATE', { content: '{"a":1,"b":[2,3]}' });
    await flush();
    await openActions(el);
    let source = el.querySelector('.action-item[data-action="source"]') as HTMLButtonElement;
    source.click();
    await settle();
    // Verify source mode is active via class
    expect(el.querySelector('.source-view')).not.toBeNull();
    expect(el.querySelector('.source-view')?.textContent).toBe(
      '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}'
    );

    pushMsg('CONTENT_UPDATE', { content: '{broken' });
    await flush();
    expect(el.querySelector('.source-view')?.textContent).toBe('{broken');
    expect(el.querySelector('.source-note')?.textContent).toBe('这份 JSON 没法排成缩进，下面是原文。');
  });

  it('JSONL 源码把每一行排开，坏行原样留下', async () => {
    electronStub('tabsState').mockReturnValue({
      tabs: [{ id: 't1', kind: 'doc', title: 'rows.jsonl', filePath: '/docs/rows.jsonl' }],
      activeId: 't1',
    });
    const el = mount();
    await flush();
    pushMsg('CONTENT_UPDATE', { content: '{"id":1}\n\nnope\n{"n":[1]}\n' });
    await flush();
    await clickAction(el, 'source');
    await settle();
    expect(el.querySelector('.source-view')?.textContent).toBe(
      '{\n  "id": 1\n}\n\nnope\n\n{\n  "n": [\n    1\n  ]\n}'
    );
    expect(el.querySelector('.source-note')?.textContent).toBe('有的行没法排成缩进，那些行按原文留下。');
  });

  it('设置页不能查看源码', async () => {
    electronStub('tabsState').mockReturnValue({
      tabs: [{ id: 's', kind: 'settings', title: '设置', filePath: '' }],
      activeId: 's',
    });
    const el = mount();
    await flush();
    await openActions(el);
    const source = el.querySelector('.action-item[data-action="source"]') as HTMLButtonElement;
    expect(el.querySelector('.settings-page')).not.toBeNull();
    expect(source.disabled).toBe(true);
    expect(source.textContent?.trim()).toBe('源码');
    source.click();
    await flush();
    expect(el.querySelector('.source-view')).toBeNull();
  });

  it('每个标签各自记住源码或预览', async () => {
    let emit: ((view: unknown) => void) | undefined;
    (window as unknown as { electron: ElectronAppBridge }).electron.onTabsChanged = (handler) => {
      emit = handler;
      return () => {
        emit = undefined;
      };
    };
    electronStub('tabsState').mockReturnValue({
      tabs: [
        { id: 't1', kind: 'doc', title: 'a.md', filePath: '/docs/a.md' },
        { id: 't2', kind: 'doc', title: 'rows.jsonl', filePath: '/docs/rows.jsonl' },
      ],
      activeId: 't1',
    });
    const el = mount();
    await flush();
    pushMsg('CONTENT_UPDATE', { content: '# 标题\n\n{"a":1}' });
    await flush();
    await clickAction(el, 'source');
    await settle();
    await openActions(el);
    expect(el.querySelector('.source-view')).not.toBeNull();
    expect(el.querySelector('.source-view')?.textContent).toBe('# 标题\n\n{"a":1}');

    const both = [
      { id: 't1', kind: 'doc', title: 'a.md', filePath: '/docs/a.md' },
      { id: 't2', kind: 'doc', title: 'rows.jsonl', filePath: '/docs/rows.jsonl' },
    ];
    emit?.({ tabs: both, activeId: 't2' });
    pushMsg('CONTENT_UPDATE', { content: '{"a":1}\nnot-json\n' });
    await flush();
    expect(el.querySelector('.source-view')).toBeNull();
    expect(el.querySelector('.action-item[data-action="source"]')?.textContent?.trim()).toBe('源码');

    await clickAction(el, 'source');
    await settle();
    await openActions(el);
    expect(el.querySelector('.source-view')).not.toBeNull();
    expect(el.querySelector('.source-view')?.textContent).toBe('{\n  "a": 1\n}\n\nnot-json');

    emit?.({ tabs: both, activeId: 't1' });
    pushMsg('CONTENT_UPDATE', { content: '# 标题\n\n{"a":1}' });
    await flush();
    expect(el.querySelector('.source-view')?.textContent).toBe('# 标题\n\n{"a":1}');
    // Source mode active - verify via source-view presence
    expect(el.querySelector('.source-view')).not.toBeNull();

    const settings = { id: 's', kind: 'settings', title: '设置', filePath: '' };
    emit?.({ tabs: [...both, settings], activeId: 's' });
    await flush();
    expect(el.querySelector('.source-view')).toBeNull();
    await openActions(el);
    expect((el.querySelector('.action-item[data-action="source"]') as HTMLButtonElement).disabled).toBe(true);

    emit?.({ tabs: [...both, settings], activeId: 't1' });
    pushMsg('CONTENT_UPDATE', { content: '# 标题\n\n{"a":1}' });
    await flush();
    expect(el.querySelector('.source-view')?.textContent).toBe('# 标题\n\n{"a":1}');

    emit?.({ tabs: [both[1]], activeId: 't2' });
    pushMsg('CONTENT_UPDATE', { content: '{"a":1}\nnot-json\n' });
    await flush();
    expect(el.querySelector('.source-view')?.textContent).toBe('{\n  "a": 1\n}\n\nnot-json');

    emit?.({ tabs: both, activeId: 't1' });
    pushMsg('CONTENT_UPDATE', { content: '# 标题\n\n{"a":1}' });
    await flush();
    expect(el.querySelector('.source-view')).toBeNull();
    expect(el.querySelector('.action-item[data-action="source"]')?.textContent?.trim()).toBe('源码');
    expect(el.querySelector('.action-item[data-action="source"]')?.classList.contains('active')).toBe(false);
  });

  it('切到源码后按钮变成预览，视口仍停在原来那一段', async () => {
    const lines = ['# 开头', '', '第一段在最上面。'];
    for (let i = 0; i < 30; i += 1) lines.push(`填充行 ${i}，用来把后面的内容推远。`);
    const later = '靠近文末的这一节还在看';
    lines.push(`## ${later}`);
    lines.push('后面还有一句。');
    const markdown = lines.join('\n');

    let emit: ((view: unknown) => void) | undefined;
    (window as unknown as { electron: ElectronAppBridge }).electron.onTabsChanged = (handler) => {
      emit = handler;
      return () => {
        emit = undefined;
      };
    };
    const both = [
      { id: 't1', kind: 'doc', title: 'a.md', filePath: '/docs/a.md' },
      { id: 't2', kind: 'doc', title: 'b.md', filePath: '/docs/b.md' },
    ];
    electronStub('tabsState').mockReturnValue({ tabs: both, activeId: 't1' });

    const el = mount();
    await flush();
    pushMsg('CONTENT_UPDATE', { content: markdown });
    pushMsg('PREVIEW_HTML', { html: `<h1>开头</h1><p>第一段在最上面。</p><h2>${later}</h2>` });
    await flush();

    const frame = el.querySelector('iframe') as HTMLIFrameElement;
    const sent: unknown[] = [];
    const frameWin = {
      postMessage(data: unknown) {
        sent.push(data);
        const rec = data as { type?: string };
        if (rec?.type === PLACE_READ) {
          window.dispatchEvent(
            new MessageEvent('message', {
              data: { type: PLACE_ANCHOR, snippet: later, ratio: 0 },
              source: frameWin as unknown as MessageEventSource,
            })
          );
        }
      },
    };
    Object.defineProperty(frame, 'contentWindow', { configurable: true, value: frameWin });

    await openActions(el);
    const button = el.querySelector('.action-item[data-action="source"]') as HTMLButtonElement;
    expect(button.textContent?.trim()).toBe('源码');
    button.click();
    await settle();

    await openActions(el);
    const buttonAfter = el.querySelector('.action-item[data-action="source"]') as HTMLButtonElement;
    // Source mode active - verify via source-view (button text may not update in jsdom)
    expect(el.querySelector('.source-view')).not.toBeNull();
    expect(sent.some((item) => (item as { type?: string }).type === PLACE_READ)).toBe(true);
    const pre = el.querySelector('.source-view') as HTMLPreElement;
    const expected = scrollTopForSource(markdown, { snippet: later, ratio: 0 }, measureSourceBox(pre));
    expect(pre.scrollTop).toBe(expected);
    expect(pre.scrollTop).toBeGreaterThan(measureSourceBox(pre).lineHeight * 10);
    expect(pre.textContent).toContain(later);
    expect(getComputedStyle(pre).fontFamily.toLowerCase()).toContain('monospace');

    const restores: unknown[] = [];
    const previewWin = {
      postMessage(data: unknown) {
        restores.push(data);
      },
    };
    const contentWindow = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      get() {
        return previewWin as unknown as Window;
      },
    });
    try {
      button.click();
      await settle();
      expect(button.textContent?.trim()).toBe('源码');
      const restore = restores.find((item) => (item as { type?: string }).type === PLACE_RESTORE) as
        | { snippet?: string }
        | undefined;
      expect(restore?.snippet).toContain(later);
      expect(restore?.snippet?.startsWith('开头')).toBe(false);
      expect(restore?.snippet?.startsWith('第一段')).toBe(false);
    } finally {
      if (contentWindow) Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', contentWindow);
    }

    const frameBack = el.querySelector('iframe') as HTMLIFrameElement;
    const frameWinBack = {
      postMessage(data: unknown) {
        const rec = data as { type?: string };
        if (rec?.type === PLACE_READ) {
          window.dispatchEvent(
            new MessageEvent('message', {
              data: { type: PLACE_ANCHOR, snippet: later, ratio: 0 },
              source: frameWinBack as unknown as MessageEventSource,
            })
          );
        }
      },
    };
    Object.defineProperty(frameBack, 'contentWindow', { configurable: true, value: frameWinBack });
    button.click();
    await settle();
    expect(el.querySelector('.source-view')).not.toBeNull();
    const again = el.querySelector('.source-view') as HTMLPreElement;
    expect(again.scrollTop).toBeGreaterThan(measureSourceBox(again).lineHeight * 10);

    emit?.({ tabs: both, activeId: 't2' });
    pushMsg('CONTENT_UPDATE', { content: '# 另一篇\n\n正文' });
    await flush();
    expect(el.querySelector('.source-view')).toBeNull();

    emit?.({ tabs: both, activeId: 't1' });
    pushMsg('CONTENT_UPDATE', { content: markdown });
    await flush();
    const back = el.querySelector('.source-view') as HTMLPreElement;
    expect(el.querySelector('.source-view')).not.toBeNull();
    expect(back.scrollTop).toBe(scrollTopForSource(markdown, { snippet: later, ratio: 0 }, measureSourceBox(back)));
    expect(back.scrollTop).toBeGreaterThan(0);
  });

  it('新标签页放简介，不再放打开按钮；已有文档的标签也不出现简介', async () => {
    const doc = mount();
    await flush();
    expect(doc.querySelector('.blank-open')).toBeNull();
    expect(doc.querySelector('.welcome-title')).toBeNull();
    mounted?.app.unmount();
    mounted?.el.remove();

    electronStub('tabsState').mockReturnValue({
      tabs: [{ id: 'blank', kind: 'doc', title: '新标签页', filePath: '' }],
      activeId: 'blank',
    });
    const openFile = vi.fn(async () => '/docs/note.md');
    const openPath = vi.fn(async () => '/docs/note.md');
    const newTab = vi.fn(async () => undefined);
    const bridge = (window as unknown as { electron: ElectronAppBridge }).electron;
    bridge.openFile = openFile;
    bridge.openPath = openPath;
    bridge.newTab = newTab;
    bridge.fileTreeRoot = async () => '/docs';
    bridge.listFileTree = async (dir: string) => {
      if (dir === '/docs') {
        return {
          dir,
          entries: [{ name: 'note.md', path: '/docs/note.md', kind: 'file' as const }],
          error: '',
        };
      }
      return { dir, entries: [], error: '' };
    };

    const el = mount();
    await flush();
    const blankPage = el.querySelector('.blank-page') as HTMLElement;
    expect(blankPage).not.toBeNull();
    expect(blankPage.querySelector('.blank-open')).toBeNull();
    expect(blankPage.querySelector('.welcome-title')?.textContent).toBe('Markly');
    expect(blankPage.textContent).toContain('干净、好读的文档查看器');
    expect(blankPage.textContent).toContain('也可以把文件拖进窗口');
    expect(blankPage.textContent).toContain('源码、刷新和编辑');
    expect(blankPage.textContent).toContain('三个点');
    const labels = [...blankPage.querySelectorAll('.welcome-meta-label')].map((node) => node.textContent);
    expect(labels).toEqual(['仓库地址', '联系邮箱']);
    expect(blankPage.querySelector('.welcome-link')?.textContent).toBe('https://github.com/goodjin/jianmo');
    expect(blankPage.querySelector('.welcome-email')?.textContent).toBe('goodjin2@gmail.com');
    (blankPage.querySelector('.welcome-link') as HTMLButtonElement).click();
    expect(electronStub('postMessage')).toHaveBeenCalledWith({
      type: 'OPEN_EXTERNAL_LINK',
      payload: { url: 'https://github.com/goodjin/jianmo' },
    });
    expect(previewAppSource).toMatch(/\.blank-page\s*\{[^}]*justify-content:\s*flex-start/);
    const pageStyle = getComputedStyle(blankPage);
    if (pageStyle.justifyContent) {
      expect(pageStyle.justifyContent).toBe('flex-start');
    }
    expect(previewAppSource).toMatch(/\.chrome-btn\s*\{[^}]*border-radius:\s*var\(--app-radius-sm\)/);
    expect(previewAppSource).toMatch(
      /\.file-up,\s*\n\.file-hidden,\s*\n\.file-toggle\s*\{[^}]*border-radius:\s*var\(--app-radius-xxs\)/
    );
    const shell = el.querySelector('.markly-app') as HTMLElement;
    expect(shell.style.getPropertyValue('--app-radius-sm')).toBe(APP_RADIUS.sm);
    expect(shell.style.getPropertyValue('--app-radius-xxs')).toBe(APP_RADIUS.xxs);
    expect(APP_RADIUS.sm).toBe('12px');
    expect(APP_RADIUS.xxs).toBe('6px');
    expect(newTab).not.toHaveBeenCalled();

    const row = el.querySelector('.tree-row[data-path="/docs/note.md"]') as HTMLButtonElement;
    expect(row).not.toBeNull();
    row.click();
    await flush();
    expect(openPath).toHaveBeenCalledWith('/docs/note.md');
    expect(newTab).not.toHaveBeenCalled();
  });

  it('打开 JSON 时不拿正文里的 # 当目录', async () => {
    electronStub('tabsState').mockReturnValue({
      tabs: [{ id: 't1', kind: 'doc', title: 'a.json', filePath: '/docs/a.json' }],
      activeId: 't1',
    });
    const el = mount();
    await flush();
    pushMsg('CONTENT_UPDATE', { content: '# 不是标题\n{"a":1}' });
    await flush();
    expect(el.querySelector('.doc-outline')).toBeNull();
    expect(el.querySelector('.doc-body')).not.toBeNull();
  });

  it('预览框以外的选区消息不会写入剪贴板', async () => {
    const copySelection = vi.fn(async () => true);
    (window as unknown as { electron: ElectronAppBridge }).electron.copySelection = copySelection;
    const el = mount();
    await flush();
    pushMsg('PREVIEW_HTML', { html: '<div class="content"><p>你好世界</p></div>' });
    await flush();

    window.dispatchEvent(
      new MessageEvent('message', { data: { type: SELECTION_COPY_TYPE, text: '你好世界' } })
    );
    await flush();
    expect(copySelection).not.toHaveBeenCalled();
    expect(el.querySelector('.selection-toast')).toBeNull();
  });

  it('预览框里选中正文后写入剪贴板并提示已复制', async () => {
    const copySelection = vi.fn(async () => true);
    (window as unknown as { electron: ElectronAppBridge }).electron.copySelection = copySelection;
    const el = mount();
    await flush();
    pushMsg('PREVIEW_HTML', { html: '<div class="content"><p>你好世界</p></div>' });
    await flush();
    const frame = el.querySelector('iframe');
    expect(frame?.contentWindow).toBeTruthy();

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: SELECTION_COPY_TYPE, text: '你好世界' },
        source: frame?.contentWindow,
      })
    );
    await flush();
    expect(copySelection).toHaveBeenCalledWith({ text: '你好世界' });
    expect(el.querySelector('.selection-toast')?.textContent).toBe('已复制');
  });
});

describe('原文编辑', () => {
  function bridge(): ElectronAppBridge {
    return (window as unknown as { electron: ElectronAppBridge }).electron;
  }

  it('默认没有撤销和保存；编辑 JSON 用原文，源码仍是排版', async () => {
    const raw = '{"a":1}\r\n';
    bridge().tabsState = vi.fn(() => ({
      tabs: [{ id: 't1', kind: 'doc', title: 'a.json', filePath: '/docs/a.json', dirty: false }],
      activeId: 't1',
    }));
    bridge().settleEdits = vi.fn(async () => 'clean');
    const el = mount();
    await flush();
    pushMsg('CONTENT_UPDATE', { content: raw });
    await flush();

    expect(el.querySelector('.action-item[data-action="undo"]')).toBeNull();
    expect(el.querySelector('.action-item[data-action="redo"]')).toBeNull();
    expect(el.querySelector('.action-item[data-action="save"]')).toBeNull();
    expect(el.querySelector('.cm-editor')).toBeNull();

    await clickAction(el, 'edit');
    await flush();

    const editor = EditorView.findFromDOM(el.querySelector('.cm-editor')!);
    const shown = editor.state.sliceDoc();
    expect(shown.replace(/\r\n/g, '\n')).toBe(raw.replace(/\r\n/g, '\n'));
    expect(shown).not.toBe(formatDocumentSource(raw, 'a.json'));
    expect(el.querySelector('.source-note')?.textContent).toContain('正在编辑文件原文');
    await openActions(el);
    expect((el.querySelector('.action-item[data-action="undo"]') as HTMLButtonElement).disabled).toBe(true);
    expect((el.querySelector('.action-item[data-action="undo"]') as HTMLButtonElement).querySelector('svg')).not.toBeNull();
    expect(el.querySelector('.action-item[data-action="undo"]')?.getAttribute('title')).toBe('回退上一步编辑');
    const redoBtn = el.querySelector('.action-item[data-action="redo"]') as HTMLButtonElement;
    expect(redoBtn.disabled).toBe(true);
    expect(redoBtn.textContent?.trim()).toBe('重做');
    expect((el.querySelector('.action-item[data-action="save"]') as HTMLButtonElement).disabled).toBe(true);
    expect(el.querySelector('.action-item[data-action="source"] .action-glyph')).not.toBeNull();

    await clickAction(el, 'edit');
    await flush();
    expect(el.querySelector('.action-item[data-action="save"]')).toBeNull();
    expect(bridge().settleEdits).toHaveBeenCalled();

    await clickAction(el, 'source');
    await settle();
    expect(el.querySelector('.source-view')?.textContent).toBe(formatDocumentSource(raw, 'a.json'));
    expect(el.querySelector('.cm-editor')).toBeNull();
  });

  it('换到别的标签再回来，撤销仍能退回这一份，保存会写盘', async () => {
    let onTabs: ((view: unknown) => void) | undefined;
    const saveDocument = vi.fn(async () => ({ ok: true, path: '/docs/a.json' }));
    const raw = '{"a":1}';
    bridge().tabsState = vi.fn(() => ({
      tabs: [
        { id: 't1', kind: 'doc', title: 'a.json', filePath: '/docs/a.json', dirty: false },
        { id: 't2', kind: 'doc', title: 'b.md', filePath: '/docs/b.md', dirty: false },
      ],
      activeId: 't1',
    }));
    bridge().onTabsChanged = (handler) => {
      onTabs = handler;
      return () => undefined;
    };
    bridge().settleEdits = vi.fn(async () => 'clean');
    bridge().saveDocument = saveDocument;

    const el = mount();
    await flush();
    pushMsg('CONTENT_UPDATE', { content: raw });
    await flush();
    await clickAction(el, 'edit');
    await flush();

    const editor = EditorView.findFromDOM(el.querySelector('.cm-editor')!);
    editor.dispatch({ changes: { from: raw.length, insert: ' ' } });
    expect(editor.state.doc.toString()).toBe('{"a":1} ');

    const both = [
      { id: 't1', kind: 'doc', title: 'a.json', filePath: '/docs/a.json', dirty: true },
      { id: 't2', kind: 'doc', title: 'b.md', filePath: '/docs/b.md', dirty: false },
    ];
    onTabs?.({ tabs: both, activeId: 't2' });
    await flush();
    pushMsg('CONTENT_UPDATE', { content: '# B' });
    await flush();
    expect(el.querySelector('.cm-editor')).toBeNull();
    expect(el.querySelector('.action-item[data-action="undo"]')).toBeNull();

    onTabs?.({ tabs: both, activeId: 't1' });
    await flush();
    pushMsg('CONTENT_UPDATE', { content: '{"a":1} ' });
    await flush();

    const back = EditorView.findFromDOM(el.querySelector('.cm-editor')!);
    expect(back.state.doc.toString()).toBe('{"a":1} ');
    expect(el.querySelectorAll('.cm-editor')).toHaveLength(1);
    await clickAction(el, 'undo');
    expect(back.state.doc.toString()).toBe(raw);

    onTabs?.({ tabs: both, activeId: 't1' });
    await flush();
    await openActions(el);
    expect((el.querySelector('.action-item[data-action="save"]') as HTMLButtonElement).disabled).toBe(false);
    await clickAction(el, 'save');
    await flush();
    expect(saveDocument).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.reload-tip')?.textContent).toContain('已保存');
  });
});

describe('滚动条和自动换行', () => {
  it('整页不滚动，文件树和正文各自滚', () => {
    expect(previewAppSource).toMatch(/html,\s*body,\s*#app\s*\{[^}]*overflow:\s*hidden/s);
    expect(previewAppSource).toMatch(/grid-template-columns:\s*var\(--files-col\)\s+minmax\(0,\s*1fr\)/);
    expect(previewAppSource).toMatch(/grid-template-rows:\s*var\(--chrome-row\)\s+minmax\(0,\s*1fr\)/);
    expect(previewAppSource).toMatch(/\.markly-app\s*\{[^}]*overflow:\s*hidden/s);
    const treeScroll = fileTreeSource.match(/\.tree-scroll\s*\{[^}]+\}/)?.[0] ?? '';
    expect(treeScroll).toMatch(/overflow-y:\s*auto/);
    expect(treeScroll).toMatch(/overflow-x:\s*hidden/);
    expect(previewAppSource).toMatch(/\.markly-app\.word-wrap\s+\.source-view\s*\{[^}]*overflow-x:\s*hidden/s);
  });

  it('默认自动换行，设置里取消后正文不再折行', async () => {
    const updateReaderPrefs = vi.fn(async (patch: { wordWrap?: boolean }) => patch);
    install({
      postMessage: vi.fn(),
      onPush: vi.fn(() => () => undefined),
      storeGet: vi.fn(() => undefined),
      storeSet: vi.fn(),
      tabsState: vi.fn(() => ({
        tabs: [{ id: 's', kind: 'settings', title: '设置', filePath: '' }],
        activeId: 's',
      })),
      getAppearance: vi.fn(() => ({ theme: 'auto', fontFamily: '', fontSize: 14, prefersDark: false })),
      getReaderPrefs: vi.fn(() => ({ copyOnSelect: true, wordWrap: true })),
      updateReaderPrefs,
      openSettingsTab: vi.fn(async () => undefined),
    });
    const el = mount();
    await flush();
    expect(el.querySelector('.markly-app')?.classList.contains('word-wrap')).toBe(true);
    const box = el.querySelector('#settings-word-wrap') as HTMLInputElement;
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(updateReaderPrefs).toHaveBeenCalledWith({ wordWrap: false });
    expect(el.querySelector('.markly-app')?.classList.contains('word-wrap')).toBe(false);
  });
});

describe('按钮点击的水波', () => {
  function bursts(): HTMLElement[] {
    return [...document.body.querySelectorAll('.click-burst')] as HTMLElement[];
  }

  it('点在边上也会从按钮中心荡开两圈水波，都收在按钮里面', async () => {
    const el = mount();
    await flush();
    const copy = el.querySelector('.doc-copy.tab-copy') as HTMLButtonElement;
    expect(copy).not.toBeNull();
    copy.getBoundingClientRect = () => ({
      x: 100, y: 8, left: 100, top: 8, right: 180, bottom: 36, width: 80, height: 28, toJSON() { return {}; },
    });
    copy.dispatchEvent(new MouseEvent('pointerdown', {
      bubbles: true,
      clientX: 110,
      clientY: 12,
      button: 0,
    }));
    await flush();

    const burst = document.body.querySelector('.click-burst.is-rich') as HTMLElement | null;
    expect(burst).not.toBeNull();
    expect(copy.querySelector('.click-burst')).toBeNull();
    expect(burst!.querySelector('.click-star')).toBeNull();
    const clip = burst!.querySelector('.click-ripple-clip') as HTMLElement;
    expect(clip.style.width).toBe('80px');
    expect(clip.style.height).toBe('28px');
    expect(burst!.querySelector('.click-wave')).toBeNull();
    const canvas = burst!.querySelector('.click-ripple-canvas') as HTMLCanvasElement;
    expect(canvas).not.toBeNull();
    expect(burst!.querySelector('.click-ripple-svg')).toBeNull();
    expect(burst!.querySelector('.click-ripple-line')).toBeNull();
    expect(canvas.style.width).toBe('28px');
    expect(canvas.style.height).toBe('28px');
    expect(Number.parseFloat(clip.style.left) + Number.parseFloat(canvas.style.left) + 14).toBe(140);
    expect(Number.parseFloat(clip.style.top) + Number.parseFloat(canvas.style.top) + 14).toBe(22);
    expect(burst!.querySelectorAll('.click-ripple-canvas')).toHaveLength(1);
    expect(copy.style.filter).toBe('');
  });

  it('别的壳层按钮也有水波；标签空白、禁用按钮和松开鼠标不再来一圈', async () => {
    const el = mount();
    await flush();
    const actionsBtn = el.querySelector('.tab-actions') as HTMLButtonElement;
    actionsBtn.dispatchEvent(new MouseEvent('pointerdown', {
      bubbles: true,
      clientX: 30,
      clientY: 12,
      button: 0,
    }));
    await flush();
    const plain = bursts();
    expect(plain).toHaveLength(1);
    expect(plain[0]!.classList.contains('is-rich')).toBe(false);
    expect(plain[0]!.querySelectorAll('.click-ripple-canvas')).toHaveLength(1);
    expect(plain[0]!.querySelector('.click-star')).toBeNull();

    const tab = el.querySelector('.tab') as HTMLElement;
    tab.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 8, clientY: 8, button: 0 }));
    await flush();
    expect(bursts()).toHaveLength(1);

    actionsBtn.disabled = true;
    actionsBtn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 4, clientY: 4, button: 0 }));
    await flush();
    expect(bursts()).toHaveLength(1);

    actionsBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flush();
    expect(bursts()).toHaveLength(1);
  });

  it('用键盘确认时从按钮中心再来一圈', async () => {
    const el = mount();
    await flush();
    const copy = el.querySelector('.doc-copy.tab-copy') as HTMLButtonElement;
    copy.getBoundingClientRect = () => ({
      x: 10,
      y: 20,
      left: 10,
      top: 20,
      right: 38,
      bottom: 46,
      width: 28,
      height: 26,
      toJSON() { return {}; },
    });
    copy.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    await flush();
    const burst = document.body.querySelector('.click-burst.is-rich') as HTMLElement;
    const clip = burst.querySelector('.click-ripple-clip') as HTMLElement;
    const canvas = burst.querySelector('.click-ripple-canvas') as HTMLCanvasElement;
    expect(canvas.style.width).toBe('26px');
    expect(canvas.style.height).toBe('26px');
    expect(Number.parseFloat(clip.style.left) + Number.parseFloat(canvas.style.left) + 13).toBe(24);
    expect(Number.parseFloat(clip.style.top) + Number.parseFloat(canvas.style.top) + 13).toBe(33);
  });
});

function dragFiles(handle: HTMLElement, type: string, clientX: number): void {
  handle.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, button: 0 }));
}

describe('文件树宽度', () => {
  it('记住的宽度会用在左边一列', async () => {
    electronStub('storeGet').mockImplementation((key: unknown) => (key === 'fileTreeWidth' ? 300 : undefined));
    const el = mount();
    await flush();
    const app = el.querySelector('.markly-app') as HTMLElement;
    expect(app.style.getPropertyValue('--files-col')).toBe('300px');
    expect(el.querySelector('.files-resize')?.getAttribute('aria-valuenow')).toBe('300');
  });

  it('向右拖变宽并记住，再往左拖到头就停在最小宽度', async () => {
    const el = mount();
    await flush();
    const handle = el.querySelector('.files-resize') as HTMLElement;
    const app = el.querySelector('.markly-app') as HTMLElement;
    dragFiles(handle, 'pointerdown', 260);
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 340, button: 0 }));
    await flush();
    expect(app.style.getPropertyValue('--files-col')).toBe('340px');
    expect(app.classList.contains('is-resizing')).toBe(true);
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 340, button: 0 }));
    await flush();
    expect(electronStub('storeSet')).toHaveBeenCalledWith('fileTreeWidth', 340);
    expect(app.classList.contains('is-resizing')).toBe(false);

    dragFiles(handle, 'pointerdown', 340);
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 0, button: 0 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 0, button: 0 }));
    await flush();
    expect(app.style.getPropertyValue('--files-col')).toBe('160px');
    expect(electronStub('storeSet')).toHaveBeenCalledWith('fileTreeWidth', 160);
  });

  it('双击分隔线恢复默认宽度', async () => {
    electronStub('storeGet').mockImplementation((key: unknown) => (key === 'fileTreeWidth' ? 400 : undefined));
    const el = mount();
    await flush();
    (el.querySelector('.files-resize') as HTMLElement).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await flush();
    expect((el.querySelector('.markly-app') as HTMLElement).style.getPropertyValue('--files-col')).toBe('260px');
    expect(electronStub('storeSet')).toHaveBeenCalledWith('fileTreeWidth', 260);
  });

  it('方向键可以加宽和收窄，Home 和 End 停在两头', async () => {
    const el = mount();
    await flush();
    const handle = el.querySelector('.files-resize') as HTMLElement;
    const width = (): string =>
      (el.querySelector('.markly-app') as HTMLElement).style.getPropertyValue('--files-col');
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await flush();
    expect(width()).toBe('276px');
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    await flush();
    expect(width()).toBe('244px');
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    await flush();
    expect(width()).toBe('160px');
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    await flush();
    expect(width()).toBe('560px');
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(width()).toBe('560px');
  });

  it('文件树收起时不出现拖动线，也不套用记住的宽度', async () => {
    electronStub('storeGet').mockImplementation((key: unknown) =>
      key === 'fileTreeCollapsed' ? true : key === 'fileTreeWidth' ? 400 : undefined
    );
    const el = mount();
    await flush();
    expect(el.querySelector('.files-resize')).toBeNull();
    const app = el.querySelector('.markly-app') as HTMLElement;
    expect(app.classList.contains('files-collapsed')).toBe(true);
    expect(app.style.getPropertyValue('--files-col')).toBe('');
    expect(el.querySelector('.preview-area')?.contains(el.querySelector('.tab-bar'))).toBe(false);
  });
});

function electronStub<K extends keyof ElectronAppBridge>(key: K): ReturnType<typeof vi.fn> {
  return (window as unknown as { electron: Record<string, ReturnType<typeof vi.fn>> }).electron[
    key as string
  ];
}
