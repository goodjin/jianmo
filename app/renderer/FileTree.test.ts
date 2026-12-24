import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import FileTree from './FileTree.vue';
import type { ElectronAppBridge } from './electronBridge';
import type { FileTreeListResult } from '../electron/fileTreeModel';

interface FileTreeApi {
  goUp: () => Promise<void>;
  refresh: () => Promise<void>;
  beginCreateInDir: (dir: string) => void;
  createInRoot: () => void;
  cancelCreate: () => void;
  infoState: () => { target: string; info: unknown; busy: boolean; error: string };
}

let mounted: { app: App; el: HTMLElement; api: FileTreeApi } | null = null;
let lastChrome = { canGoUp: false, hasRoot: false };

function install(bridge: Partial<ElectronAppBridge>): void {
  (window as unknown as { electron: ElectronAppBridge }).electron = {
    fileTreeRoot: async () => '/',
    ...bridge,
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

function mount(props: Record<string, unknown> = {}): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const app = createApp(FileTree, {
    collapsed: false,
    activePath: '',
    onChrome: (state: { canGoUp: boolean; hasRoot: boolean }) => {
      lastChrome = state;
    },
    ...props,
  });
  const api = app.mount(el) as FileTreeApi;
  mounted = { app, el, api };
  return el;
}

afterEach(() => {
  vi.useRealTimers();
  mounted?.app.unmount();
  mounted?.el.remove();
  mounted = null;
  lastChrome = { canGoUp: false, hasRoot: false };
  // 菜单是 Teleport 到 body 的，不清理会留给下一个用例
  document.body.innerHTML = '';
  delete (window as unknown as { electron?: ElectronAppBridge }).electron;
});

/** 一棵固定的测试树：根 / → docs/other，docs → notes，notes → b.md */
const TREE: Record<string, FileTreeListResult> = {
  '/': {
    dir: '/',
    entries: [
      { name: 'docs', path: '/docs', kind: 'dir' },
      { name: 'other', path: '/other', kind: 'dir' },
    ],
    error: '',
  },
  '/docs': {
    dir: '/docs',
    entries: [
      { name: 'notes', path: '/docs/notes', kind: 'dir' },
      { name: 'a.md', path: '/docs/a.md', kind: 'file' },
    ],
    error: '',
  },
  '/docs/notes': {
    dir: '/docs/notes',
    entries: [{ name: 'b.md', path: '/docs/notes/b.md', kind: 'file' }],
    error: '',
  },
  '/other': {
    dir: '/other',
    entries: [{ name: 'c.md', path: '/other/c.md', kind: 'file' }],
    error: '',
  },
};

function fakeList() {
  return vi.fn(async (dir: string) => TREE[dir] ?? { dir, entries: [], error: '' });
}

describe('文件树图标和搜索', () => {
  async function search(el: HTMLElement, text: string): Promise<HTMLInputElement> {
    const input = el.querySelector<HTMLInputElement>('input[type=search]')!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    await nextTick();
    await vi.advanceTimersByTimeAsync(250);
    return input;
  }

  it('按文件类型显示不同图标，文件夹展开时切换图形', async () => {
    const files = ['a.MDX', 'b.geojson', 'c.jsonl', 'd.txt', 'e.ts', 'f.yaml', 'g.csv', 'h.svg', 'i.mmd'];
    install({ listFileTree: async (dir) => dir === '/' ? {
      dir, entries: [TREE['/'].entries[0], ...files.map(name => ({ name, path: '/' + name, kind: 'file' }))],
    } : TREE[dir] });
    const el = mount();
    await flush();
    const icons = [...el.querySelectorAll('.tree-icon')];
    expect(icons.map(icon => icon.classList[1])).toEqual([
      'folder', 'markdown', 'json', 'json', 'text', 'code', 'config', 'table', 'image', 'image',
    ]);
    const path = icons[0].querySelector('path')!;
    const closed = path.getAttribute('d');
    el.querySelector<HTMLButtonElement>('.tree-row.dir')!.click();
    await flush();
    expect(path.getAttribute('d')).not.toBe(closed);
  });

  it('搜索文件夹后定位并展开，搜索文件后直接打开', async () => {
    vi.useFakeTimers();
    const openPath = vi.fn(async (file: string) => file);
    const searchFileTree = vi.fn(async (_, text) => text === 'notes'
      ? { entries: [TREE['/docs'].entries[0]] }
      : TREE['/docs/notes']);
    install({ listFileTree: fakeList(), searchFileTree, openPath });
    const el = mount({ showHidden: true });
    await flush();
    const input = await search(el, ' notes ');
    expect(searchFileTree).toHaveBeenCalledWith('/', 'notes', true);
    el.querySelector<HTMLButtonElement>('.tree-row.dir')!.click();
    await flush();
    expect(input.value).toBe('');
    expect(document.activeElement?.getAttribute('data-path')).toBe('/docs/notes');
    expect(el.querySelector('[data-path="/docs/notes/b.md"]')).not.toBeNull();
    await search(el, 'b.md');
    expect(el.querySelector('.tree-name small')?.textContent).toBe('docs/notes');
    el.querySelector<HTMLButtonElement>('.tree-row')!.click();
    await flush();
    expect(openPath).toHaveBeenCalledWith('/docs/notes/b.md');
    expect(input.value).toBe('');
  });

  it('忽略旧结果，Esc 清空搜索并还原展开状态', async () => {
    vi.useFakeTimers();
    let finish!: (page: FileTreeListResult) => void;
    const slow = new Promise<FileTreeListResult>(resolve => { finish = resolve; });
    install({ listFileTree: fakeList(), searchFileTree: async (_, text) =>
      text === 'old' ? slow : { entries: [] } });
    const el = mount({ activePath: '/docs/a.md' });
    await flush();
    await search(el, 'old');
    const input = await search(el, 'nothing');
    finish(TREE['/other']);
    await flush();
    expect(el.querySelector('[role=status]')?.textContent).toContain('没有匹配');
    expect(el.querySelector('.tree-row')).toBeNull();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flush();
    expect(input.value).toBe('');
    expect(el.querySelector('.current')?.textContent).toBe('a.md');
  });
});

describe('FileTree（树根由主进程给定，默认是用户目录）', () => {
  it('从给定的根铺开文件夹树，并自动展开当前文档所在的目录链', async () => {
    const listFileTree = fakeList();
    install({ listFileTree });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    // 树根是主进程给的目录，不是临时改成文档所在文件夹
    expect(listFileTree).toHaveBeenCalledWith('/');
    expect(el.querySelector('.file-root')!.textContent).toBe('/');
    // 祖父、父目录与当前目录都展开：b.md 的行存在且标记为当前
    const current = el.querySelector('.tree-row.current') as HTMLElement;
    expect(current?.getAttribute('data-path')).toBe('/docs/notes/b.md');
    // 只展开文档链：与文档无关的 /other 从不被读取（保持收起）
    expect(listFileTree).not.toHaveBeenCalledWith('/other');
    expect(listFileTree.mock.calls.map((c) => c[0]).sort()).toEqual(['/', '/docs', '/docs/notes']);
  });

  it('点开收起的文件夹按需加载其子层', async () => {
    const listFileTree = fakeList();
    install({ listFileTree });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();
    expect(listFileTree).not.toHaveBeenCalledWith('/other');

    (el.querySelector('[data-path="/other"]') as HTMLElement).click();
    await flush();
    expect(listFileTree).toHaveBeenCalledWith('/other');
    expect(el.querySelector('[data-path="/other/c.md"]')).not.toBeNull();
  });

  it('点击 Markdown 文件交给主进程打开', async () => {
    const openPath = vi.fn(async () => '/docs/notes/b.md');
    install({ listFileTree: fakeList(), openPath });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    (el.querySelector('[data-path="/docs/notes/b.md"]') as HTMLElement).click();
    await flush();
    expect(openPath).toHaveBeenCalledWith('/docs/notes/b.md');
  });

  it('换文档后树自动跳到新文档所在的目录链', async () => {
    const listFileTree = fakeList();
    install({ listFileTree });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();
    expect(el.querySelector('.tree-row.current')!.getAttribute('data-path')).toBe('/docs/notes/b.md');

    const app = mounted!.app;
    app._instance!.props.activePath = '/other/c.md';
    await flush();

    expect(listFileTree).toHaveBeenCalledWith('/other');
    const current = el.querySelector('.tree-row.current') as HTMLElement;
    expect(current?.getAttribute('data-path')).toBe('/other/c.md');
  });

  it('默认停在用户主目录，不从磁盘根铺开', async () => {
    const listFileTree = vi.fn(async (dir: string) => {
      if (dir === '/home/me') {
        return {
          dir,
          entries: [
            { name: 'docs', path: '/home/me/docs', kind: 'dir' },
            { name: 'readme.md', path: '/home/me/readme.md', kind: 'file' },
          ],
          error: '',
        };
      }
      if (dir === '/home/me/docs') {
        return { dir, entries: [{ name: 'a.md', path: '/home/me/docs/a.md', kind: 'file' }], error: '' };
      }
      return { dir, entries: [], error: '' };
    });
    install({ fileTreeRoot: async () => '/home/me', listFileTree });
    const el = mount({ activePath: '/home/me/docs/a.md' });
    await flush();

    expect(listFileTree).toHaveBeenCalledWith('/home/me');
    expect(listFileTree).not.toHaveBeenCalledWith('/');
    expect(el.querySelector('.file-root')!.textContent).toBe('me');
    expect(el.querySelector('.tree-row.current')!.getAttribute('data-path')).toBe('/home/me/docs/a.md');
    expect(el.querySelector('.file-head')).toBeNull();
    expect(lastChrome).toEqual({ canGoUp: true, hasRoot: true });
  });

  it('刷新会重新读取当前目录和已经展开的子目录', async () => {
    const listFileTree = fakeList();
    install({ listFileTree });
    mount({ activePath: '/docs/notes/b.md' });
    await flush();
    const before = listFileTree.mock.calls.length;
    expect(before).toBeGreaterThan(0);

    await mounted!.api.refresh();
    await flush();

    const again = listFileTree.mock.calls.slice(before).map((call) => call[0]);
    expect(again).toEqual(expect.arrayContaining(['/', '/docs', '/docs/notes']));
  });

  it('向上按钮跳到父目录并记住，到磁盘根后按钮禁用', async () => {
    const listFileTree = vi.fn(async (dir: string) => ({
      dir,
      entries: dir === '/' ? [{ name: 'home', path: '/home', kind: 'dir' as const }] : [],
      error: '',
    }));
    const setFileTreeRoot = vi.fn(async (dir: string) => dir);
    install({ fileTreeRoot: async () => '/home', listFileTree, setFileTreeRoot });
    const el = mount({ activePath: '' });
    await flush();

    expect(lastChrome.canGoUp).toBe(true);
    await mounted!.api.goUp();
    await flush();

    expect(setFileTreeRoot).toHaveBeenCalledWith('/');
    expect(listFileTree).toHaveBeenCalledWith('/');
    expect(el.querySelector('.file-root')!.textContent).toBe('/');
    expect(lastChrome).toEqual({ canGoUp: false, hasRoot: true });
  });

  function menuItems(): HTMLButtonElement[] {
    return [...document.body.querySelectorAll('.tree-menu button')] as HTMLButtonElement[];
  }

  function trashDialog(): HTMLElement | null {
    return document.body.querySelector('.file-tree-trash-dialog') as HTMLElement | null;
  }

  function trashActions(): HTMLButtonElement[] {
    return [...(trashDialog()?.querySelectorAll('button') ?? [])] as HTMLButtonElement[];
  }

  function openFileMenu(el: HTMLElement, filePath: string): void {
    const row = el.querySelector(`[data-path="${filePath}"]`) as HTMLElement;
    row.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 })
    );
  }

  it('文件右键菜单的 top/left 是有效像素并贴近点击位置，不会算出 NaN 掉到视口外', async () => {
    install({ listFileTree: fakeList() });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    const row = el.querySelector('[data-path="/docs/notes/b.md"]') as HTMLElement;
    row.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 320,
        clientY: 240,
      })
    );
    await flush();

    const menu = document.body.querySelector('.tree-menu') as HTMLElement;
    expect(menu).not.toBeNull();
    const top = Number.parseFloat(menu.style.top);
    const left = Number.parseFloat(menu.style.left);
    expect(Number.isFinite(top)).toBe(true);
    expect(Number.isFinite(left)).toBe(true);
    expect(left).toBe(320);
    expect(top).toBe(240);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(top + 188).toBeLessThanOrEqual(window.innerHeight);
    expect(left + 220).toBeLessThanOrEqual(window.innerWidth);
  });

  it('在窗口右下角右键时菜单向上收进视口，仍保持有效位置', async () => {
    install({ listFileTree: fakeList() });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    const row = el.querySelector('[data-path="/docs/notes/b.md"]') as HTMLElement;
    const clickX = window.innerWidth - 4;
    const clickY = window.innerHeight - 4;
    row.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: clickX,
        clientY: clickY,
      })
    );
    await flush();

    const menu = document.body.querySelector('.tree-menu') as HTMLElement;
    expect(menu).not.toBeNull();
    const top = Number.parseFloat(menu.style.top);
    const left = Number.parseFloat(menu.style.left);
    expect(Number.isFinite(top)).toBe(true);
    expect(Number.isFinite(left)).toBe(true);
    // 底部右键：菜单顶边向上收，整个菜单留在视口内
    expect(top).toBeLessThan(clickY);
    expect(top + 188).toBeLessThanOrEqual(window.innerHeight);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(left + 220).toBeLessThanOrEqual(window.innerWidth);
    expect(left).toBeGreaterThanOrEqual(0);
  });

  it('文件右键菜单可以复制路径、文件名，并在 Finder 中显示', async () => {
    const copyExactText = vi.fn(async () => true);
    const revealInFolder = vi.fn(async () => true);
    install({ listFileTree: fakeList(), copyExactText, revealInFolder });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    const row = el.querySelector('[data-path="/docs/notes/b.md"]') as HTMLElement;
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 30,
      clientY: 40,
    });
    row.dispatchEvent(event);
    await flush();

    expect(event.defaultPrevented).toBe(true);
    expect(menuItems().map((btn) => btn.textContent)).toEqual([
      '复制文件名',
      '复制文件路径',
      '重命名文件',
      '打开所在文件夹',
      '查看文件信息',
      '删除文件',
    ]);

    menuItems()[0]!.click();
    await flush();
    expect(copyExactText).toHaveBeenCalledWith('b.md');
    expect(document.body.querySelector('.tree-menu')).toBeNull();

    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    menuItems()[1]!.click();
    await flush();
    expect(copyExactText).toHaveBeenCalledWith('/docs/notes/b.md');

    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    menuItems()[3]!.click();
    await flush();
    expect(revealInFolder).toHaveBeenCalledWith('/docs/notes/b.md');
  });

  function clickMenu(label: string): void {
    const btn = menuItems().find((item) => item.textContent === label);
    expect(btn).toBeTruthy();
    btn!.click();
  }

  it('点删除只出现确认，再点移到废纸篓才删掉并刷新目录', async () => {
    let trashed = false;
    const listFileTree = vi.fn(async (dir: string) => {
      if (trashed && dir === '/docs/notes') return { dir, entries: [], error: '' };
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    const trashFile = vi.fn(async (filePath: string) => {
      trashed = true;
      return { ok: true, path: filePath, error: '' };
    });
    install({ listFileTree, trashFile });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    clickMenu('删除文件');
    await flush();
    expect(trashFile).not.toHaveBeenCalled();
    // 确认改成居中模态：右键菜单先关闭，弹带遮罩的 dialog
    expect(document.body.querySelector('.tree-menu')).toBeNull();
    const dialog = trashDialog();
    expect(dialog).not.toBeNull();
    expect(dialog!.getAttribute('role')).toBe('dialog');
    const backdrop = document.body.querySelector('.file-tree-trash-backdrop');
    expect(backdrop).not.toBeNull();
    expect(backdrop?.contains(dialog!)).toBe(true);
    expect(dialog?.textContent).toContain('要把文件「b.md」移到废纸篓吗？');

    trashActions().find((btn) => btn.textContent === '取消')!.click();
    await flush();
    expect(trashFile).not.toHaveBeenCalled();
    expect(document.body.querySelector('.file-tree-trash-dialog')).toBeNull();
    expect(document.body.querySelector('.tree-menu')).toBeNull();
    expect(el.querySelector('[data-path="/docs/notes/b.md"]')).not.toBeNull();

    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    clickMenu('删除文件');
    await flush();
    trashActions().find((btn) => btn.textContent === '移到废纸篓')!.click();
    await flush();
    expect(trashFile).toHaveBeenCalledTimes(1);
    expect(trashFile).toHaveBeenCalledWith('/docs/notes/b.md');
    expect(document.body.querySelector('.tree-menu')).toBeNull();
    expect(el.querySelector('[data-path="/docs/notes/b.md"]')).toBeNull();
  });

  it('移到废纸篓失败时留下说明，文件还在', async () => {
    const trashFile = vi.fn(async (filePath: string) => ({
      ok: false,
      path: filePath,
      error: '文件正在使用',
    }));
    install({ listFileTree: fakeList(), trashFile });
    const el = mount({ activePath: '/docs/a.md' });
    await flush();

    openFileMenu(el, '/docs/a.md');
    await flush();
    clickMenu('删除文件');
    await flush();
    trashActions().find((btn) => btn.textContent === '移到废纸篓')!.click();
    await flush();

    expect(trashFile).toHaveBeenCalledWith('/docs/a.md');
    // 失败在对话框内显示错误，对话框保持打开，文件还在
    expect(trashDialog()).not.toBeNull();
    expect(trashDialog()?.querySelector('.file-tree-trash-error')?.textContent).toBe('文件正在使用');
    expect(el.querySelector('[data-path="/docs/a.md"]')).not.toBeNull();
    expect(trashActions().some((btn) => btn.textContent === '移到废纸篓')).toBe(true);
  });

  it('确认时按 Esc 或点外面会取消，不会删除', async () => {
    const trashFile = vi.fn(async () => ({ ok: true, path: '/docs/a.md', error: '' }));
    install({ listFileTree: fakeList(), trashFile });
    const el = mount({ activePath: '/docs/a.md' });
    await flush();

    openFileMenu(el, '/docs/a.md');
    await flush();
    clickMenu('删除文件');
    await flush();
    expect(trashDialog()).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(document.body.querySelector('.file-tree-trash-dialog')).toBeNull();
    expect(trashFile).not.toHaveBeenCalled();

    openFileMenu(el, '/docs/a.md');
    await flush();
    clickMenu('删除文件');
    await flush();
    // 点遮罩取消（点对话框内部不取消）
    const backdrop = document.body.querySelector('.file-tree-trash-backdrop') as HTMLElement;
    backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    expect(document.body.querySelector('.file-tree-trash-dialog')).toBeNull();
    expect(trashFile).not.toHaveBeenCalled();

    openFileMenu(el, '/docs/a.md');
    await flush();
    clickMenu('删除文件');
    await flush();
    trashDialog()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    expect(document.body.querySelector('.file-tree-trash-dialog')).not.toBeNull();
    expect(trashFile).not.toHaveBeenCalled();
  });

  it('删除确认对话框执行中按钮禁用且不可关闭，失败保留错误，成功只关对话框', async () => {
    let resolveTrash: ((value: { ok: boolean; path: string; error: string }) => void) | undefined;
    const trashFile = vi.fn(
      () =>
        new Promise<{ ok: boolean; path: string; error: string }>((resolve) => {
          resolveTrash = (value) => {
            if (value.ok) trashed = true;
            resolve(value);
          };
        })
    );
    let trashed = false;
    const listFileTree = vi.fn(async (dir: string) => {
      if (trashed && dir === '/docs') {
        return { dir, entries: [{ name: 'notes', path: '/docs/notes', kind: 'dir' as const }], error: '' };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    install({ listFileTree, trashFile });
    const el = mount({ activePath: '/docs/a.md' });
    await flush();

    openFileMenu(el, '/docs/a.md');
    await flush();
    clickMenu('删除文件');
    await flush();
    const actions = trashActions();
    const confirmBtn = actions.find((btn) => btn.textContent === '移到废纸篓') as HTMLButtonElement;
    const cancelBtn = actions.find((btn) => btn.textContent === '取消') as HTMLButtonElement;
    confirmBtn.click();
    await flush();
    // 执行中：按钮禁用（文案变「正在移到废纸篓…」），Esc/遮罩都关不掉
    const busyConfirm = trashActions().find((btn) => btn.textContent === '正在移到废纸篓…');
    expect(busyConfirm).toBeTruthy();
    expect(busyConfirm!.disabled).toBe(true);
    expect(trashActions().find((btn) => btn.textContent === '取消')!.disabled).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    (document.body.querySelector('.file-tree-trash-backdrop') as HTMLElement).dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true })
    );
    await flush();
    expect(trashDialog()).not.toBeNull();
    expect(trashFile).toHaveBeenCalledTimes(1);

    resolveTrash?.({ ok: false, path: '/docs/a.md', error: '文件正在使用' });
    await flush();
    expect(trashDialog()).not.toBeNull();
    expect(trashDialog()?.querySelector('.file-tree-trash-error')?.textContent).toBe('文件正在使用');
    expect(el.querySelector('[data-path="/docs/a.md"]')).not.toBeNull();

    // 失败后重新确认：成功则只关对话框，文件从树里消失
    trashActions().find((btn) => btn.textContent === '移到废纸篓')!.click();
    await flush();
    resolveTrash?.({ ok: true, path: '/docs/a.md', error: '' });
    await flush();
    expect(document.body.querySelector('.file-tree-trash-dialog')).toBeNull();
    expect(el.querySelector('[data-path="/docs/a.md"]')).toBeNull();
    expect(listFileTree).toHaveBeenCalledWith('/docs');
  });

  it('点菜单外面或按 Esc 会收起；文件夹右键也出现同一组菜单', async () => {
    install({ listFileTree: fakeList() });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    const dir = el.querySelector('[data-path="/docs"]') as HTMLElement;
    const dirEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    dir.dispatchEvent(dirEvent);
    await flush();
    expect(dirEvent.defaultPrevented).toBe(true);
    expect(document.body.querySelector('.tree-menu')).not.toBeNull();
    expect(menuItems().map((btn) => btn.textContent)).toEqual([
      '复制文件夹名',
      '复制文件夹路径',
      '重命名文件夹',
      '打开所在文件夹',
      '查看文件信息',
      '删除文件夹',
    ]);
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();

    openFileMenu(el, '/docs/a.md');
    await flush();
    expect(document.body.querySelector('.tree-menu')).not.toBeNull();
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    expect(document.body.querySelector('.tree-menu')).toBeNull();

    openFileMenu(el, '/docs/a.md');
    await flush();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(document.body.querySelector('.tree-menu')).toBeNull();
  });

  it('文件夹右键的复制、Finder、重命名、删除都作用在文件夹上', async () => {
    const copyExactText = vi.fn(async () => true);
    const revealInFolder = vi.fn(async () => true);
    const state = { renamed: false, trashed: false, docsGone: false };
    const listFileTree = vi.fn(async (dir: string) => {
      if (dir === '/') {
        if (state.docsGone) return { dir, entries: [{ name: 'other', path: '/other', kind: 'dir' as const }], error: '' };
        return {
          dir,
          entries: [
            state.renamed
              ? { name: 'docs2', path: '/docs2', kind: 'dir' as const }
              : { name: 'docs', path: '/docs', kind: 'dir' as const },
            { name: 'other', path: '/other', kind: 'dir' as const },
          ],
          error: '',
        };
      }
      return { dir, entries: [], error: '' };
    });
    const renameFile = vi.fn(async (from: string, name: string) => {
      state.renamed = from === '/docs';
      return { ok: true, path: `/${name}`, error: '' };
    });
    const trashFile = vi.fn(async (filePath: string) => {
      state.renamed = false;
      state.docsGone = filePath === '/docs2';
      return { ok: true, path: filePath, error: '' };
    });
    install({ listFileTree, copyExactText, revealInFolder, renameFile, trashFile });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    openFileMenu(el, '/docs');
    await flush();
    menuItems()[0]!.click(); // 复制文件夹名
    await flush();
    expect(copyExactText).toHaveBeenCalledWith('docs');

    openFileMenu(el, '/docs');
    await flush();
    menuItems()[1]!.click(); // 复制文件夹路径
    await flush();
    expect(copyExactText).toHaveBeenCalledWith('/docs');

    openFileMenu(el, '/docs');
    await flush();
    menuItems()[3]!.click(); // 打开所在文件夹
    await flush();
    expect(revealInFolder).toHaveBeenCalledWith('/docs');

    openFileMenu(el, '/docs');
    await flush();
    menuItems()[2]!.click(); // 重命名
    await flush();
    const input = el.querySelector('.tree-rename') as HTMLInputElement;
    expect(input.value).toBe('docs');
    input.value = 'docs2';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(renameFile).toHaveBeenCalledWith('/docs', 'docs2');
    expect(el.querySelector('[data-path="/docs2"]')).not.toBeNull();

    openFileMenu(el, '/docs2');
    await flush();
    clickMenu('删除文件夹');
    await flush();
    expect(trashDialog()?.querySelector('.file-tree-trash-message')?.textContent).toContain('文件夹');
    trashActions().find((btn) => btn.textContent === '移到废纸篓')!.click();
    await flush();
    expect(trashFile).toHaveBeenCalledWith('/docs2');
    expect(document.body.querySelector('.tree-menu')).toBeNull();
    expect([...el.querySelectorAll('[data-path]')].map((n) => n.getAttribute('data-path'))).toEqual(['/other']);
  });

  it('重命名成功后刷新所在目录，非法名字和重名留在输入框里', async () => {
    let renamed = false;
    const listFileTree = vi.fn(async (dir: string) => {
      if (renamed && dir === '/docs/notes') {
        return {
          dir,
          entries: [{ name: 'c.md', path: '/docs/notes/c.md', kind: 'file' as const }],
          error: '',
        };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    const renameFile = vi.fn(async (from: string, name: string) => {
      if (name === 'taken.md') return { ok: false, path: from, error: '已有同名文件' };
      renamed = true;
      return { ok: true, path: '/docs/notes/c.md', error: '' };
    });
    install({ listFileTree, renameFile });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    menuItems()[2]!.click();
    await flush();
    const input = el.querySelector('.tree-rename') as HTMLInputElement;
    expect(input.value).toBe('b.md');
    // 重命名编辑中同一路径只渲染一条 .tree-row（输入行）
    expect(el.querySelectorAll('[data-path="/docs/notes/b.md"].tree-row')).toHaveLength(1);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(renameFile).not.toHaveBeenCalled();
    expect(el.querySelector('.tree-rename')).toBeNull();

    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    menuItems()[2]!.click();
    await flush();
    const again = el.querySelector('.tree-rename') as HTMLInputElement;
    again.value = 'a/b.md';
    again.dispatchEvent(new Event('input', { bubbles: true }));
    again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(renameFile).not.toHaveBeenCalled();
    expect(el.querySelector('.tree-rename-error')?.textContent).toBe('文件名不能包含斜杠');

    again.value = 'taken.md';
    again.dispatchEvent(new Event('input', { bubbles: true }));
    again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(renameFile).toHaveBeenCalledWith('/docs/notes/b.md', 'taken.md');
    expect(el.querySelector('.tree-rename-error')?.textContent).toBe('已有同名文件');

    again.value = 'c.md';
    again.dispatchEvent(new Event('input', { bubbles: true }));
    again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(renameFile).toHaveBeenCalledWith('/docs/notes/b.md', 'c.md');
    expect(el.querySelector('[data-path="/docs/notes/c.md"]')).not.toBeNull();
    expect(el.querySelector('.tree-rename')).toBeNull();
  });

  it('重命名中点击别处（失焦）会提交，Esc 才取消', async () => {
    let renamed = false;
    const listFileTree = vi.fn(async (dir: string) => {
      if (renamed && dir === '/docs/notes') {
        return {
          dir,
          entries: [{ name: 'c.md', path: '/docs/notes/c.md', kind: 'file' as const }],
          error: '',
        };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    const renameFile = vi.fn(async () => {
      renamed = true;
      return { ok: true, path: '/docs/notes/c.md', error: '' };
    });
    install({ listFileTree, renameFile });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    // blur 提交
    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    menuItems()[2]!.click();
    await flush();
    const input = el.querySelector('.tree-rename') as HTMLInputElement;
    input.value = 'c.md';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
    await flush();
    expect(renameFile).toHaveBeenCalledWith('/docs/notes/b.md', 'c.md');
    expect(el.querySelector('.tree-rename')).toBeNull();

    // Esc 取消：新文件 /docs/notes/c.md 上重命名为别的名字再 Esc，应不提交
    openFileMenu(el, '/docs/notes/c.md');
    await flush();
    menuItems()[2]!.click();
    await flush();
    const again = el.querySelector('.tree-rename') as HTMLInputElement;
    again.value = 'd.md';
    again.dispatchEvent(new Event('input', { bubbles: true }));
    again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(renameFile).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.tree-rename')).toBeNull();
  });

  it('重命名编辑中同一路径只有一条 .tree-row，提交后只剩新路径，错误态不重复', async () => {
    let renamed = false;
    const listFileTree = vi.fn(async (dir: string) => {
      if (renamed && dir === '/docs/notes') {
        return {
          dir,
          entries: [{ name: 'b2.md', path: '/docs/notes/b2.md', kind: 'file' as const }],
          error: '',
        };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    const renameFile = vi.fn(async (from: string, name: string) => {
      if (name === 'b/x.md') return { ok: false, path: from, error: '文件名不能包含斜杠' };
      renamed = true;
      return { ok: true, path: '/docs/notes/b2.md', error: '' };
    });
    install({ listFileTree, renameFile });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    menuItems()[2]!.click();
    await flush();
    // 编辑中：同一路径只有一条 .tree-row（输入行），不再出现普通按钮行
    expect(el.querySelectorAll('[data-path="/docs/notes/b.md"].tree-row')).toHaveLength(1);
    expect(el.querySelector('.tree-row.renaming[data-path="/docs/notes/b.md"]')).not.toBeNull();

    // 校验错误态：仍只有一条行，错误文本跟在输入行后，普通按钮行不回来
    const input = el.querySelector('.tree-rename') as HTMLInputElement;
    input.value = 'b/x.md';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(renameFile).not.toHaveBeenCalled();
    expect(el.querySelector('.tree-rename-error')?.textContent).toBe('文件名不能包含斜杠');
    expect(el.querySelectorAll('[data-path="/docs/notes/b.md"].tree-row')).toHaveLength(1);

    // 合法提交后只剩新路径，旧路径行消失
    input.value = 'b2.md';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(renameFile).toHaveBeenCalledWith('/docs/notes/b.md', 'b2.md');
    expect(el.querySelector('[data-path="/docs/notes/b.md"]')).toBeNull();
    expect(el.querySelectorAll('[data-path="/docs/notes/b2.md"].tree-row')).toHaveLength(1);
    expect(el.querySelector('.tree-rename')).toBeNull();

    // 文件夹同理：共用 FileTreeNode，编辑态同一路径也只渲染一条 .tree-row
    openFileMenu(el, '/docs');
    await flush();
    menuItems()[2]!.click();
    await flush();
    expect(el.querySelectorAll('[data-path="/docs"].tree-row')).toHaveLength(1);
    expect(el.querySelector('.tree-row.renaming[data-path="/docs"]')).not.toBeNull();
  });

  it('beginCreateInDir 目标目录已折叠时仍展开并显示输入框', async () => {
    const newDocument = vi.fn(async (dir: string, name: string) => ({ ok: true, path: `${dir}/${name}`, error: '' }));
    const openPath = vi.fn(async () => null);
    install({ listFileTree: fakeList(), newDocument, openPath, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();
    // 先把 docs 折叠
    const docsRow = el.querySelector('[data-path="/docs"]') as HTMLElement;
    docsRow.click();
    await flush();
    // 折叠后 docs 的子节点不应渲染
    expect(el.querySelector('[data-path="/docs/notes"]')).toBeNull();

    // 在已折叠的 docs 上点新建：应展开 docs 并在其顶部出现输入框
    mounted!.api.beginCreateInDir('/docs');
    await flush();
    const input = el.querySelector('.tree-create-input') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(el.querySelector('[data-path="/docs/notes"]')).not.toBeNull();
  });

  it('选了文件夹后左侧换成那棵树，不打开文件，也不跳回当前文档', async () => {
    const listFileTree = fakeList();
    const openPath = vi.fn(async () => '/docs/notes/b.md');
    let pushRoot: (root: string) => void = () => {};
    install({
      listFileTree,
      openPath,
      onFileTreeRoot: (handler) => {
        pushRoot = handler;
        return () => {};
      },
    });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();
    expect(el.querySelector('.file-root')!.textContent).toBe('/');
    expect(el.querySelector('.tree-row.current')!.getAttribute('data-path')).toBe('/docs/notes/b.md');

    pushRoot('/other');
    await flush();

    expect(openPath).not.toHaveBeenCalled();
    expect(el.querySelector('.file-root')!.textContent).toBe('other');
    expect(listFileTree).toHaveBeenCalledWith('/other');
    expect(el.querySelector('[data-path="/other/c.md"]')).not.toBeNull();
    expect(el.querySelector('[data-path="/docs/notes/b.md"]')).toBeNull();
    expect(el.querySelector('.tree-row.current')).toBeNull();
  });

  it('选文件夹的通知比初次加载先到时，树停在选中的文件夹', async () => {
    let releaseRoot: (root: string) => void = () => {};
    const fileTreeRoot = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          releaseRoot = resolve;
        })
    );
    const listFileTree = fakeList();
    const openPath = vi.fn();
    let pushRoot: (root: string) => void = () => {};
    install({
      fileTreeRoot,
      listFileTree,
      openPath,
      onFileTreeRoot: (handler) => {
        pushRoot = handler;
        return () => {};
      },
    });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();
    expect(el.querySelector('.file-root')).toBeNull();

    pushRoot('/other');
    await flush();
    releaseRoot('/');
    await flush();

    expect(openPath).not.toHaveBeenCalled();
    expect(el.querySelector('.file-root')!.textContent).toBe('other');
    expect(listFileTree.mock.calls.map((call) => call[0])).toEqual(['/other']);
  });

  it('换了文件夹之后再打开别的文档，树仍会跟着文档走', async () => {
    const listFileTree = fakeList();
    let pushRoot: (root: string) => void = () => {};
    install({
      listFileTree,
      onFileTreeRoot: (handler) => {
        pushRoot = handler;
        return () => {};
      },
    });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();
    pushRoot('/other');
    await flush();
    expect(el.querySelector('.file-root')!.textContent).toBe('other');

    mounted!.app._instance!.props.activePath = '/docs/a.md';
    await flush();

    expect(listFileTree).toHaveBeenCalledWith('/docs');
    expect(el.querySelector('.file-root')!.textContent).toBe('docs');
    expect(el.querySelector('.tree-row.current')!.getAttribute('data-path')).toBe('/docs/a.md');
  });

  it('打开显示隐藏项后，点开头的目录和文件出现，再关掉就消失', async () => {
    const listFileTree = vi.fn(async (dir: string, showHidden?: boolean) => {
      if (dir === '/' && showHidden) {
        return {
          dir,
          entries: [
            { name: '.git', path: '/.git', kind: 'dir' as const },
            { name: 'docs', path: '/docs', kind: 'dir' as const },
            { name: '.hidden.md', path: '/.hidden.md', kind: 'file' as const },
          ],
          error: '',
        };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    const openPath = vi.fn();
    install({ listFileTree, openPath, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '', showHidden: false });
    await flush();
    expect(el.querySelector('[data-path="/.git"]')).toBeNull();
    expect(el.querySelector('[data-path="/.hidden.md"]')).toBeNull();
    expect(listFileTree).toHaveBeenCalledWith('/');
    expect(listFileTree).not.toHaveBeenCalledWith('/', true);

    mounted!.app._instance!.props.showHidden = true;
    await flush();
    expect(openPath).not.toHaveBeenCalled();
    expect(listFileTree).toHaveBeenCalledWith('/', true);
    expect(el.querySelector('[data-path="/.git"]')).not.toBeNull();
    expect(el.querySelector('[data-path="/.hidden.md"]')).not.toBeNull();
    expect(el.querySelector('[data-path="/docs"]')).not.toBeNull();

    mounted!.app._instance!.props.showHidden = false;
    await flush();
    expect(el.querySelector('[data-path="/.git"]')).toBeNull();
    expect(el.querySelector('[data-path="/.hidden.md"]')).toBeNull();
    expect(el.querySelector('[data-path="/docs"]')).not.toBeNull();
  });

  it('收起后不渲染树', async () => {
    install({ listFileTree: fakeList() });
    const el = mount({ collapsed: true, activePath: '/docs/notes/b.md' });
    await flush();
    expect(el.querySelector('.tree')).toBeNull();
    expect(el.querySelector('.file-root')).toBeNull();
    expect(el.querySelector('.file-head')).toBeNull();
  });

  it('指定目录顶部出现新建输入框，回车创建空文件并打开，Esc 取消', async () => {
    const newDocument = vi.fn(async (dir: string, name: string) => ({ ok: true, path: `${dir}/${name}`, error: '' }));
    const openPath = vi.fn(async () => null);
    install({ listFileTree: fakeList(), newDocument, openPath, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    mounted!.api.beginCreateInDir('/docs');
    await flush();
    const input = el.querySelector('.tree-create-input') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.value).toBe('未命名.md');
    // 预填「未命名.md」只选中扩展名前的「未命名」
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(3);

    input.value = '笔记.md';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(newDocument).toHaveBeenCalledWith('/docs', '笔记.md');
    expect(openPath).toHaveBeenCalledWith('/docs/笔记.md');
    expect(el.querySelector('.tree-create-input')).toBeNull();

    // Esc 取消不创建
    mounted!.api.beginCreateInDir('/docs');
    await flush();
    const again = el.querySelector('.tree-create-input') as HTMLInputElement;
    again.value = 'x.md';
    again.dispatchEvent(new Event('input', { bubbles: true }));
    again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(newDocument).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.tree-create-input')).toBeNull();
  });

  it('新建遇到非法名、重名、接口失败都给出能显示的说明，文件留在原处', async () => {
    const newDocument = vi.fn(async (dir: string, name: string) => {
      if (name === 'dup.md') return { ok: false, path: '', error: '已有同名文件' };
      return { ok: false, path: '', error: '新建文件失败' };
    });
    const openPath = vi.fn();
    install({ listFileTree: fakeList(), newDocument, openPath, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    mounted!.api.beginCreateInDir('/docs');
    await flush();
    const input = el.querySelector('.tree-create-input') as HTMLInputElement;
    input.value = 'bad/name.md';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(newDocument).not.toHaveBeenCalled();
    expect(el.querySelector('.tree-create-error')?.textContent).toBe('文件名不能包含斜杠');
    expect(el.querySelector('.tree-create-input')).not.toBeNull();

    input.value = 'dup.md';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(newDocument).toHaveBeenCalledWith('/docs', 'dup.md');
    expect(el.querySelector('.tree-create-error')?.textContent).toBe('已有同名文件');

    input.value = '无扩展名';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(newDocument).toHaveBeenCalledWith('/docs', '无扩展名');
    expect(el.querySelector('.tree-create-error')?.textContent).toBe('新建文件失败');
    expect(openPath).not.toHaveBeenCalled();
  });

  it('查看文件信息弹出信息卡，读失败给出可读说明', async () => {
    const fileInfo = vi.fn(async (filePath: string) => {
      if (filePath === '/docs/a.md') {
        return { ok: true, path: filePath, name: 'a.md', kind: 'file', extension: 'md', sizeLabel: '12 B', modifiedLabel: '2026-01-02 03:04:05' };
      }
      return { ok: false, path: filePath, error: '这个文件已经不在了' };
    });
    install({ listFileTree: fakeList(), fileInfo, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    openFileMenu(el, '/docs/a.md');
    await flush();
    menuItems()[4]!.click(); // 查看文件信息
    await flush();
    const dialog = document.body.querySelector('.file-info-dialog') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('a.md');
    expect(dialog.textContent).toContain('/docs/a.md');
    expect(dialog.textContent).toContain('12 B');
    expect(dialog.textContent).toContain('2026-01-02 03:04:05');

    dialog.querySelector('.file-info-close')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(document.body.querySelector('.file-info-dialog')).toBeNull();

    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    menuItems()[4]!.click();
    await flush();
    const failed = document.body.querySelector('.file-info-dialog') as HTMLElement;
    expect(failed.textContent).toContain('这个文件已经不在了');
  });

  it('嵌套目录新建时输入框只有一个，落在目标目录子项最上方', async () => {
    const newDocument = vi.fn(async (dir: string, name: string) => ({ ok: true, path: `${dir}/${name}`, error: '' }));
    const openPath = vi.fn(async () => null);
    install({ listFileTree: fakeList(), newDocument, openPath, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    // docs 默认展开（activePath 在 docs/notes/b.md，祖先链自动展开），先折叠再点新建
    const docsRow = el.querySelector('[data-path="/docs"]') as HTMLElement;
    docsRow.click();
    await flush();
    expect(el.querySelector('[data-path="/docs"] .tree-children')).toBeNull();

    mounted!.api.beginCreateInDir('/docs');
    await flush();
    const inputs = el.querySelectorAll('.tree-create-input');
    expect(inputs.length).toBe(1);
    const docsLi = el.querySelector('[data-path="/docs"]')?.closest('li') as HTMLElement;
    const targetChildren = docsLi.querySelector('.tree-children') as HTMLElement;
    expect(targetChildren).not.toBeNull();
    expect(targetChildren.firstElementChild?.querySelector('.tree-create-input')).not.toBeNull();
    // 输入框排在目标目录已有子项之前
    expect(targetChildren.firstElementChild).toBe(inputs[0].closest('li'));
    // 树内其它根条目仍正常显示
    expect(el.querySelector('[data-path="/other"]')).not.toBeNull();
  });

  it('目标目录不在当前树根下时，先挪根再新建，输入框出现且能提交', async () => {
    const newDocument = vi.fn(async (dir: string, name: string) => ({ ok: true, path: `${dir}/${name}`, error: '' }));
    const openPath = vi.fn(async () => null);
    let pushRoot: (root: string) => void = () => {};
    install({
      listFileTree: fakeList(),
      newDocument,
      openPath,
      fileTreeRoot: async () => '/',
      onFileTreeRoot: (handler) => {
        pushRoot = handler;
        return () => {};
      },
    });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();
    // 先把树根挪到 /docs（用户选了文件夹）
    pushRoot('/docs');
    await flush();
    expect(el.querySelector('.file-root')!.textContent).toBe('docs');

    // 目标 /other 不在当前根 /docs 下：点新建应先挪根到 /other 再落输入框
    mounted!.api.beginCreateInDir('/other');
    await flush();
    expect(el.querySelector('.file-root')!.textContent).toBe('other');
    const inputs = el.querySelectorAll('.tree-create-input');
    expect(inputs.length).toBe(1);
    // 输入框在根部最上方（root===target 分支）
    const tree = el.querySelector('.tree') as HTMLElement;
    expect(tree.firstElementChild?.querySelector('.tree-create-input')).not.toBeNull();

    const input = inputs[0] as HTMLInputElement;
    input.value = '新文件.md';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(newDocument).toHaveBeenCalledWith('/other', '新文件.md');
  });

  it('目标目录已从父缓存消失（读取失败）时，清理状态并给出可读错误', async () => {
    const listFileTree = vi.fn(async (dir: string) => {
      if (dir === '/docs') {
        return { dir, entries: [{ name: 'gone', path: '/docs/gone', kind: 'dir' }], error: '' };
      }
      if (dir === '/docs/gone') {
        return { dir, entries: [], error: '这个文件夹已经不在了' };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    install({ listFileTree, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    // 目标 /docs/gone 在树里但读取失败：不落输入框，给出可读错误；错误只是提示条，树仍在、条目仍可点
    mounted!.api.beginCreateInDir('/docs/gone');
    await flush();
    expect(el.querySelector('.tree-create-input')).toBeNull();
    expect(el.querySelector('.tree-notice')?.textContent).toContain('已经不在了');
    // 树没有被整片替换：原来的条目仍在
    expect(el.querySelector('[data-path="/docs/gone"]')).not.toBeNull();
    expect(el.querySelector('.tree-scroll')).not.toBeNull();
  });

  it('createNotice 出现后 Esc 可清掉提示条', async () => {
    const listFileTree = vi.fn(async (dir: string) => {
      if (dir === '/docs') {
        return { dir, entries: [{ name: 'gone', path: '/docs/gone', kind: 'dir' }], error: '' };
      }
      if (dir === '/docs/gone') {
        return { dir, entries: [], error: '这个文件夹已经不在了' };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    install({ listFileTree, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    mounted!.api.beginCreateInDir('/docs/gone');
    await flush();
    expect(el.querySelector('.tree-notice')).not.toBeNull();

    // 没有菜单/重命名/输入框时，Esc 清掉提示条
    el.querySelector('.tree-scroll')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(el.querySelector('.tree-notice')).toBeNull();
    // 树仍在
    expect(el.querySelector('.tree-scroll')).not.toBeNull();
  });

  it('开始新动作会清掉 createNotice 提示条', async () => {
    const listFileTree = vi.fn(async (dir: string) => {
      if (dir === '/docs') {
        return { dir, entries: [{ name: 'gone', path: '/docs/gone', kind: 'dir' }], error: '' };
      }
      if (dir === '/docs/gone') {
        return { dir, entries: [], error: '这个文件夹已经不在了' };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    const openPath = vi.fn(async () => null);
    install({ listFileTree, openPath, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    mounted!.api.beginCreateInDir('/docs/gone');
    await flush();
    expect(el.querySelector('.tree-notice')).not.toBeNull();

    // 点一个顶层文件条目（/other/c.md，/other 展开）：openFile 会清掉提示条
    (el.querySelector('[data-path="/other"]') as HTMLElement).click();
    await flush();
    const entry = el.querySelector('[data-path="/other/c.md"]') as HTMLElement;
    entry.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(openPath).toHaveBeenCalledWith('/other/c.md');
    expect(el.querySelector('.tree-notice')).toBeNull();
  });

  it('openPath 成功（返回真实路径）时也清掉 createNotice 提示条', async () => {
    const listFileTree = vi.fn(async (dir: string) => {
      if (dir === '/docs') {
        return { dir, entries: [{ name: 'gone', path: '/docs/gone', kind: 'dir' }], error: '' };
      }
      if (dir === '/docs/gone') {
        return { dir, entries: [], error: '这个文件夹已经不在了' };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    // 成功分支：主进程 openPath 返回打开的文件路径（非空字符串）
    const openPath = vi.fn(async () => '/other/c.md');
    install({ listFileTree, openPath, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    mounted!.api.beginCreateInDir('/docs/gone');
    await flush();
    expect(el.querySelector('.tree-notice')).not.toBeNull();

    // 点 /other 展开，再点 /other/c.md：openFile 成功返回路径，提示条应被清掉
    (el.querySelector('[data-path="/other"]') as HTMLElement).click();
    await flush();
    (el.querySelector('[data-path="/other/c.md"]') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(openPath).toHaveBeenCalledWith('/other/c.md');
    expect(el.querySelector('.tree-notice')).toBeNull();
  });

  it('Esc 一次只关一层：菜单开着时按 Esc 只关菜单，不影响新建输入框', async () => {
    const newDocument = vi.fn(async (dir: string, name: string) => ({ ok: true, path: `${dir}/${name}`, error: '' }));
    const openPath = vi.fn(async () => null);
    install({ listFileTree: fakeList(), newDocument, openPath, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    // 先在根目录打开新建输入框
    mounted!.api.beginCreateInDir('/');
    await flush();
    expect(el.querySelector('.tree-create-input')).not.toBeNull();

    // 再右键打开菜单（菜单开着 + 新建输入框同时存在）
    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    expect(document.querySelector('.tree-menu')).not.toBeNull();

    // 按 Esc：只关菜单，不取消新建
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(document.querySelector('.tree-menu')).toBeNull();
    expect(el.querySelector('.tree-create-input')).not.toBeNull();

    // 再按 Esc：取消新建
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(el.querySelector('.tree-create-input')).toBeNull();
  });

  function rowOf(el: HTMLElement, path: string): HTMLElement {
    return el.querySelector(`.tree-row[data-path="${path}"]`) as HTMLElement;
  }

  function selectedPaths(el: HTMLElement): string[] {
    return [...el.querySelectorAll('.tree-row.selected')].map((n) => n.getAttribute('data-path') ?? '');
  }

  function ariaSelected(el: HTMLElement, path: string): string | null {
    return rowOf(el, path).closest('li')!.getAttribute('aria-selected');
  }

  it('右键文件后该行选中并同步 aria-selected，其它行不选中；菜单打开、关闭、执行菜单项后选中都保留', async () => {
    const copyExactText = vi.fn(async () => true);
    install({ listFileTree: fakeList(), copyExactText });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    openFileMenu(el, '/docs/a.md');
    await flush();
    // 被右键的文件获得 selected 与 aria-selected=true；当前活动文件与其它行都不是选中态
    expect(rowOf(el, '/docs/a.md').classList.contains('selected')).toBe(true);
    expect(ariaSelected(el, '/docs/a.md')).toBe('true');
    expect(selectedPaths(el)).toEqual(['/docs/a.md']);
    expect(rowOf(el, '/docs/notes/b.md').classList.contains('selected')).toBe(false);
    expect(ariaSelected(el, '/docs/notes/b.md')).toBe('false');
    expect(ariaSelected(el, '/docs')).toBe('false');

    // 菜单开着时选中仍在
    expect(document.body.querySelector('.tree-menu')).not.toBeNull();
    expect(rowOf(el, '/docs/a.md').classList.contains('selected')).toBe(true);

    // 点空白关闭菜单：菜单消失，选中保留
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    expect(document.body.querySelector('.tree-menu')).toBeNull();
    expect(rowOf(el, '/docs/a.md').classList.contains('selected')).toBe(true);

    // 再右键并从菜单执行一项（复制路径）：菜单关闭后选中仍保留
    openFileMenu(el, '/docs/a.md');
    await flush();
    menuItems()[1]!.click();
    await flush();
    expect(copyExactText).toHaveBeenCalledWith('/docs/a.md');
    expect(document.body.querySelector('.tree-menu')).toBeNull();
    expect(rowOf(el, '/docs/a.md').classList.contains('selected')).toBe(true);
    expect(ariaSelected(el, '/docs/a.md')).toBe('true');
  });

  it('右键文件夹后文件夹行选中、aria-selected 同步，子项不选中；菜单关闭后保留', async () => {
    install({ listFileTree: fakeList() });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    openFileMenu(el, '/docs');
    await flush();
    expect(rowOf(el, '/docs').classList.contains('selected')).toBe(true);
    expect(ariaSelected(el, '/docs')).toBe('true');
    expect(selectedPaths(el)).toEqual(['/docs']);
    expect(ariaSelected(el, '/docs/a.md')).toBe('false');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(document.body.querySelector('.tree-menu')).toBeNull();
    expect(selectedPaths(el)).toEqual(['/docs']);
  });

  it('点击其它行切换选中（右键选中的行取消选中），点击文件夹行也会选中并展开', async () => {
    const openPath = vi.fn(async () => '/docs/a.md');
    install({ listFileTree: fakeList(), openPath });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    openFileMenu(el, '/docs/a.md');
    await flush();
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    expect(selectedPaths(el)).toEqual(['/docs/a.md']);

    // 点另一行文件：选中从旧行切到新行
    rowOf(el, '/docs/notes/b.md').click();
    await flush();
    expect(selectedPaths(el)).toEqual(['/docs/notes/b.md']);
    expect(ariaSelected(el, '/docs/a.md')).toBe('false');
    expect(ariaSelected(el, '/docs/notes/b.md')).toBe('true');
    expect(openPath).toHaveBeenCalledWith('/docs/notes/b.md');

    // 点文件夹行：切换选中到文件夹（并展开该文件夹）
    el.querySelector('[data-path="/other"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(selectedPaths(el)).toEqual(['/other']);
    expect(rowOf(el, '/docs/notes/b.md').classList.contains('selected')).toBe(false);
    expect(rowOf(el, '/other/c.md')).not.toBeNull();
    expect(rowOf(el, '/other/c.md').classList.contains('selected')).toBe(false);
  });

  it('点击树内空白处清除选中，aria-selected 回到 false；点击行不会误清除', async () => {
    install({ listFileTree: fakeList() });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    openFileMenu(el, '/docs/a.md');
    await flush();
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    expect(selectedPaths(el)).toEqual(['/docs/a.md']);

    // 点树内容器自身（空白区域）
    (el.querySelector('.tree-scroll') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(selectedPaths(el)).toEqual([]);
    expect(ariaSelected(el, '/docs/a.md')).toBe('false');

    // 再选中后点行本身不会把选中清掉
    openFileMenu(el, '/docs/a.md');
    await flush();
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    rowOf(el, '/docs/a.md').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(selectedPaths(el)).toEqual(['/docs/a.md']);
  });

  it('切换根目录清除选中（含 aria-selected）', async () => {
    let pushRoot: (root: string) => void = () => {};
    install({
      listFileTree: fakeList(),
      onFileTreeRoot: (handler) => {
        pushRoot = handler;
        return () => {};
      },
    });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();
    openFileMenu(el, '/docs/a.md');
    await flush();
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    expect(selectedPaths(el)).toEqual(['/docs/a.md']);

    pushRoot('/other');
    await flush();
    expect(el.querySelector('.file-root')!.textContent).toBe('other');
    expect(selectedPaths(el)).toEqual([]);
    const otherRow = rowOf(el, '/other/c.md');
    expect(otherRow.classList.contains('selected')).toBe(false);
    expect(otherRow.closest('li')!.getAttribute('aria-selected')).toBe('false');

    // 切回原来的根目录：之前选中的旧对象重新出现在树里，不能还带着选中
    pushRoot('/');
    await flush();
    const backRow = rowOf(el, '/docs/a.md');
    expect(backRow).not.toBeNull();
    expect(backRow.classList.contains('selected')).toBe(false);
    expect(backRow.closest('li')!.getAttribute('aria-selected')).toBe('false');
    expect(selectedPaths(el)).toEqual([]);
  });

  it('删除成功后清除被删对象的选中；同路径行重新列出时也不带选中，其它行 aria-selected 保持 false', async () => {
    let present = true;
    const listFileTree = vi.fn(async (dir: string) => {
      if (dir === '/docs') {
        return {
          dir,
          entries: [
            { name: 'notes', path: '/docs/notes', kind: 'dir' as const },
            ...(present ? [{ name: 'a.md', path: '/docs/a.md', kind: 'file' as const }] : []),
          ],
          error: '',
        };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    const trashFile = vi.fn(async (filePath: string) => {
      present = false;
      return { ok: true, path: filePath, error: '' };
    });
    install({ listFileTree, trashFile });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    openFileMenu(el, '/docs/a.md');
    await flush();
    expect(selectedPaths(el)).toEqual(['/docs/a.md']);
    clickMenu('删除文件');
    await flush();
    trashActions().find((btn) => btn.textContent === '移到废纸篓')!.click();
    await flush();

    expect(trashFile).toHaveBeenCalledWith('/docs/a.md');
    expect(el.querySelector('[data-path="/docs/a.md"]')).toBeNull();
    expect(selectedPaths(el)).toEqual([]);
    expect(ariaSelected(el, '/docs/notes')).toBe('false');

    // 同路径文件重新被列出来（例如重新创建后刷新）：选中已在删除成功时清掉，新行不能带选中
    present = true;
    await mounted!.api.refresh();
    await flush();
    const again = rowOf(el, '/docs/a.md');
    expect(again).not.toBeNull();
    expect(again.classList.contains('selected')).toBe(false);
    expect(again.closest('li')!.getAttribute('aria-selected')).toBe('false');
    expect(selectedPaths(el)).toEqual([]);
  });

  it('重命名成功后选中跟随新路径，旧路径不再选中', async () => {
    let renamed = false;
    const listFileTree = vi.fn(async (dir: string) => {
      if (renamed && dir === '/docs/notes') {
        return {
          dir,
          entries: [{ name: 'c.md', path: '/docs/notes/c.md', kind: 'file' as const }],
          error: '',
        };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    const renameFile = vi.fn(async () => {
      renamed = true;
      return { ok: true, path: '/docs/notes/c.md', error: '' };
    });
    install({ listFileTree, renameFile });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    expect(selectedPaths(el)).toEqual(['/docs/notes/b.md']);
    clickMenu('重命名文件');
    await flush();
    const input = el.querySelector('.tree-rename') as HTMLInputElement;
    input.value = 'c.md';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();

    expect(renameFile).toHaveBeenCalledWith('/docs/notes/b.md', 'c.md');
    expect(el.querySelector('[data-path="/docs/notes/b.md"]')).toBeNull();
    expect(selectedPaths(el)).toEqual(['/docs/notes/c.md']);
    expect(ariaSelected(el, '/docs/notes/c.md')).toBe('true');
    expect(ariaSelected(el, '/docs/notes')).toBe('false');
  });

  it('目录重命名成功后，位于该目录下的选中子项跟随新路径前缀', async () => {
    let renamed = false;
    const listFileTree = vi.fn(async (dir: string) => {
      if (dir === '/') {
        return {
          dir,
          entries: [
            renamed
              ? { name: 'docs2', path: '/docs2', kind: 'dir' as const }
              : { name: 'docs', path: '/docs', kind: 'dir' as const },
            { name: 'other', path: '/other', kind: 'dir' as const },
          ],
          error: '',
        };
      }
      if (dir === '/docs' || dir === '/docs2') {
        return { dir, entries: [{ name: 'notes', path: `${dir}/notes`, kind: 'dir' as const }], error: '' };
      }
      if (dir === '/docs/notes' || dir === '/docs2/notes') {
        return { dir, entries: [{ name: 'b.md', path: `${dir}/b.md`, kind: 'file' as const }], error: '' };
      }
      return { dir, entries: [], error: '' };
    });
    const renameFile = vi.fn(async () => {
      renamed = true;
      return { ok: true, path: '/docs2', error: '' };
    });
    install({ listFileTree, renameFile });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    // 右键文件夹打开菜单（此时选中文件夹），再把选中项落到它的子文件上，随后重命名该文件夹
    openFileMenu(el, '/docs');
    await flush();
    rowOf(el, '/docs/notes/b.md').click();
    await flush();
    expect(selectedPaths(el)).toEqual(['/docs/notes/b.md']);
    clickMenu('重命名文件夹');
    await flush();
    const input = el.querySelector('.tree-rename') as HTMLInputElement;
    input.value = 'docs2';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();

    expect(renameFile).toHaveBeenCalledWith('/docs', 'docs2');
    expect(el.querySelector('[data-path="/docs"]')).toBeNull();
    // 重新展开新路径，选中应跟着前缀落到 /docs2/notes/b.md
    mounted!.app._instance!.props.activePath = '/docs2/notes/b.md';
    await flush();
    const moved = rowOf(el, '/docs2/notes/b.md');
    expect(moved).not.toBeNull();
    expect(moved.classList.contains('selected')).toBe(true);
    expect(moved.closest('li')!.getAttribute('aria-selected')).toBe('true');
    expect(selectedPaths(el)).toEqual(['/docs2/notes/b.md']);
  });

  it('删除目录成功后清掉其下选中子项；目录重新列出时旧子项不带选中', async () => {
    let present = true;
    const listFileTree = vi.fn(async (dir: string) => {
      if (dir === '/') {
        return {
          dir,
          entries: [
            ...(present ? [{ name: 'docs', path: '/docs', kind: 'dir' as const }] : []),
            { name: 'other', path: '/other', kind: 'dir' as const },
          ],
          error: '',
        };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    const trashFile = vi.fn(async (filePath: string) => {
      present = false;
      return { ok: true, path: filePath, error: '' };
    });
    install({ listFileTree, trashFile });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    // 菜单作用在目录 /docs 上，选中项是它下面的子文件
    openFileMenu(el, '/docs');
    await flush();
    rowOf(el, '/docs/notes/b.md').click();
    await flush();
    expect(selectedPaths(el)).toEqual(['/docs/notes/b.md']);
    clickMenu('删除文件夹');
    await flush();
    trashActions().find((btn) => btn.textContent === '移到废纸篓')!.click();
    await flush();

    expect(trashFile).toHaveBeenCalledWith('/docs');
    expect(el.querySelector('[data-path="/docs"]')).toBeNull();
    expect(selectedPaths(el)).toEqual([]);

    // 同路径目录重新被列出并展开：其下子项不能还带着之前残留的选中
    present = true;
    await mounted!.api.refresh();
    await flush();
    mounted!.app._instance!.props.activePath = '/other/c.md';
    await flush();
    mounted!.app._instance!.props.activePath = '/docs/notes/b.md';
    await flush();
    const again = rowOf(el, '/docs/notes/b.md');
    expect(again).not.toBeNull();
    expect(again.classList.contains('selected')).toBe(false);
    expect(again.closest('li')!.getAttribute('aria-selected')).toBe('false');
    expect(selectedPaths(el)).toEqual([]);
  });

  it('活动文件 current 与右键选中同时存在时仍可区分，清除选中后 current 不丢', async () => {
    install({ listFileTree: fakeList() });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();

    // 活动文件 b.md 本来是 current；右键另一个文件 a.md：b.md 仍是 current 且不带 selected
    expect(rowOf(el, '/docs/notes/b.md').classList.contains('current')).toBe(true);
    openFileMenu(el, '/docs/a.md');
    await flush();
    expect(rowOf(el, '/docs/notes/b.md').classList.contains('current')).toBe(true);
    expect(rowOf(el, '/docs/notes/b.md').classList.contains('selected')).toBe(false);
    expect(rowOf(el, '/docs/a.md').classList.contains('selected')).toBe(true);
    expect(rowOf(el, '/docs/a.md').classList.contains('current')).toBe(false);

    // 右键活动文件本身：同时具备 current 与 selected 两个类
    openFileMenu(el, '/docs/notes/b.md');
    await flush();
    expect(rowOf(el, '/docs/notes/b.md').classList.contains('current')).toBe(true);
    expect(rowOf(el, '/docs/notes/b.md').classList.contains('selected')).toBe(true);
    expect(rowOf(el, '/docs/a.md').classList.contains('selected')).toBe(false);

    // 点空白清掉 selected 后，current 仍保留
    (el.querySelector('.tree-scroll') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(rowOf(el, '/docs/notes/b.md').classList.contains('selected')).toBe(false);
    expect(rowOf(el, '/docs/notes/b.md').classList.contains('current')).toBe(true);
    expect(ariaSelected(el, '/docs/notes/b.md')).toBe('false');
  });

  it('点开头的隐藏项渲染 .dot-hidden，普通项不带，关掉显示隐藏项后不再出现', async () => {
    const listFileTree = vi.fn(async (dir: string, showHidden?: boolean) => {
      if (dir === '/' && showHidden) {
        return {
          dir,
          entries: [
            { name: '.git', path: '/.git', kind: 'dir' as const },
            { name: 'docs', path: '/docs', kind: 'dir' as const },
          ],
          error: '',
        };
      }
      return TREE[dir] ?? { dir, entries: [], error: '' };
    });
    install({ listFileTree, fileTreeRoot: async () => '/' });
    const el = mount({ activePath: '/docs/notes/b.md' });
    await flush();
    mounted!.app._instance!.props.showHidden = false;
    await flush();
    expect(el.querySelector('[data-path="/.git"]')).toBeNull();

    mounted!.app._instance!.props.showHidden = true;
    await flush();
    const dotRow = el.querySelector('[data-path="/.git"]') as HTMLElement;
    expect(dotRow).not.toBeNull();
    expect(dotRow.classList.contains('dot-hidden')).toBe(true);
    const normalRow = el.querySelector('[data-path="/docs"]') as HTMLElement;
    expect(normalRow.classList.contains('dot-hidden')).toBe(false);

    mounted!.app._instance!.props.showHidden = false;
    await flush();
    expect(el.querySelector('[data-path="/.git"]')).toBeNull();
  });
});
