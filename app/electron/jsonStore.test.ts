import { describe, it, expect, vi, afterEach } from 'vitest';

// Node 的 fs.* 不可配置，vi.spyOn 无法 redefine；改用模块级 vi.mock 注入可控 fs。
vi.mock('fs', async (actual) => {
  const real = (await actual()) as Record<string, unknown>;
  return {
    ...real,
    readFileSync: vi.fn(() => ''),
    mkdirSync: vi.fn(),
    writeFileSync: vi.fn(),
  };
});

import * as fs from 'fs';
import { JsonStore } from './jsonStore';

/**
 * 行为测试：mock fs，验证 JsonStore 的真实分支（缺失 / 坏 JSON / 正常读写 / 持久化格式）。
 * electron-store 兼容性：旧 markly-state.json 是 tab 缩进扁平 JSON，必须能直接读出。
 */
describe('JsonStore', () => {
  afterEach(() => {
    vi.mocked(fs.readFileSync).mockReset();
    vi.mocked(fs.writeFileSync).mockReset();
    vi.mocked(fs.mkdirSync).mockReset();
  });

  it('文件不存在 → get 返回 undefined（容错不抛）', () => {
    vi.mocked(fs.readFileSync).mockImplementation(() => {
      throw new Error('ENOENT');
    });
    const store = new JsonStore({ cwd: '/mock/.markly', name: 'markly-state' });
    expect(store.get('recentFiles')).toBeUndefined();
    expect(store.getStorePath()).toBe('/mock/.markly/markly-state.json');
  });

  it('坏 JSON → 视为空对象，get 返回 undefined', () => {
    vi.mocked(fs.readFileSync).mockReturnValue('{oops');
    const store = new JsonStore({ cwd: '/mock/.markly', name: 'markly-state' });
    expect(store.get('recentFiles')).toBeUndefined();
  });

  it('非对象 JSON（数组/字符串）→ 视为空对象', () => {
    vi.mocked(fs.readFileSync).mockReturnValue('[1,2,3]');
    const store = new JsonStore({ cwd: '/mock/.markly', name: 'markly-state' });
    expect(store.get('recentFiles')).toBeUndefined();
  });

  it('electron-store 旧格式（tab 缩进扁平 JSON）→ get 读出对应键值', () => {
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ recentFiles: [{ path: '/a.md' }] }, null, '\t'));
    const store = new JsonStore({ cwd: '/mock/.markly', name: 'markly-state' });
    expect(store.get('recentFiles')).toEqual([{ path: '/a.md' }]);
  });

  it('set → 写入 <cwd>/<name>.json，内容含新键', () => {
    const store = new JsonStore({ cwd: '/mock/.markly', name: 'markly-state' });
    store.set('recentFiles', [{ path: '/a.md' }]);
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      '/mock/.markly/markly-state.json',
      expect.stringContaining('"recentFiles"'),
      'utf-8',
    );
  });

  it('set 时自动递归建目录', () => {
    const store = new JsonStore({ cwd: '/mock/.markly', name: 'markly-state' });
    store.set('k', 'v');
    expect(fs.mkdirSync).toHaveBeenCalledWith('/mock/.markly', { recursive: true });
  });

  it('set 后 get 立即可读（同一实例内存语义）', () => {
    const store = new JsonStore({ cwd: '/mock/.markly', name: 'markly-state' });
    store.set('lastDoc', '/x.md');
    expect(store.get('lastDoc')).toBe('/x.md');
  });

  it('写入失败 → 不抛出（不阻断编辑器）', () => {
    vi.mocked(fs.writeFileSync).mockImplementation(() => {
      throw new Error('EACCES');
    });
    const store = new JsonStore({ cwd: '/mock/.markly', name: 'markly-state' });
    expect(() => store.set('k', 'v')).not.toThrow();
    expect(store.get('k')).toBe('v');
  });
});
