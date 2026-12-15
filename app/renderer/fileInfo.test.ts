import { describe, expect, it } from 'vitest';
import { parseFileInfoResult, type FileInfoResult } from './fileInfo';

describe('parseFileInfoResult', () => {
  it('成功时收敛成可渲染结构', () => {
    const raw = {
      ok: true,
      path: '/docs/a.md',
      name: 'a.md',
      kind: 'file',
      extension: 'md',
      sizeLabel: '2.0 KB',
      modifiedLabel: '2026-01-02 03:04:05',
    };
    expect(parseFileInfoResult(raw)).toEqual(raw);
  });

  it('文件夹结果原样通过', () => {
    const raw = {
      ok: true,
      path: '/docs/notes',
      name: 'notes',
      kind: 'dir',
      extension: '',
      sizeLabel: '',
      modifiedLabel: '2026-01-02 03:04:05',
    };
    expect(parseFileInfoResult(raw)).toEqual(raw);
  });

  it('失败、空包都有一句说明', () => {
    expect(parseFileInfoResult({ ok: false, path: '/docs/a.md', error: '这个文件已经不在了' })).toEqual({
      ok: false,
      path: '/docs/a.md',
      error: '这个文件已经不在了',
    });
    expect(parseFileInfoResult(null)).toEqual({ ok: false, path: '', error: '读取不到文件信息' });
    expect(parseFileInfoResult({ ok: false })).toEqual({ ok: false, path: '', error: '读取不到文件信息' });
  });

  it('kind 只认 file / dir，其余落回 file', () => {
    const result = parseFileInfoResult({ ok: true, path: '/x', name: 'x', kind: 'weird', extension: '', sizeLabel: '', modifiedLabel: '' }) as FileInfoResult;
    expect(result.kind).toBe('file');
  });
});
