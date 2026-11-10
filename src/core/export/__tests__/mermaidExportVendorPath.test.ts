import { describe, it, expect, vi } from 'vitest';
import * as path from 'path';

// Node 的 fs.* 不可配置，vi.spyOn 无法 redefine；改用模块级 vi.mock 注入可控 fs。
// 场景：包根只带 vendor/mermaid.min.js（桌面版 0.8.25+ 布局），无 resources/、无 node_modules。
// walk-up 起点 src/core/export/__tests__ 距仓库根 4 层。
const PKG_ROOT = path.resolve(__dirname, '../../../..');
const PKG_PKG = path.join(PKG_ROOT, 'package.json');
const VENDOR_JS = path.join(PKG_ROOT, 'vendor', 'mermaid.min.js');

vi.mock('fs', async (actual) => {
  const real = (await actual()) as Record<string, unknown>;
  return {
    ...real,
    existsSync: vi.fn((p: unknown) => p === PKG_PKG || p === VENDOR_JS),
    statSync: vi.fn(() => ({ isFile: () => true })),
    readFileSync: vi.fn(() => 'VENDORED_MERMAID_BUNDLE'),
  };
});

import { readMermaidMinJsFromDisk } from '../mermaidExport';

/**
 * 行为测试：包根 walk-up 找 vendor/mermaid.min.js（桌面版打包布局）。
 * mock 下 walk-up 必然在 require.resolve 兜底之前命中 vendor，断言只认 vendor 内容哨兵。
 */
describe('readMermaidMinJsFromDisk: vendor/ 布局（桌面版）', () => {
  it('包根只有 vendor/mermaid.min.js 时返回其内容（resources/ 缺失不再提前 break）', () => {
    expect(readMermaidMinJsFromDisk()).toBe('VENDORED_MERMAID_BUNDLE');
  });
});
