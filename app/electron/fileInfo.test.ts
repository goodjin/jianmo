import { describe, expect, it } from 'vitest';
import { fileInfoError, formatFileSize, formatFileTime, shapeFileInfo } from './fileInfo';

describe('formatFileSize', () => {
  it('1024 以下直接给字节，0 与负数给 0 B', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(-5)).toBe('0 B');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1023)).toBe('1023 B');
  });

  it('往上按 1024 步进，小于 100 留一位小数', () => {
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(1024 * 1024)).toBe('1.0 MB');
  });

  it('大于等于 100 取整', () => {
    expect(formatFileSize(1024 * 200)).toBe('200 KB');
    expect(formatFileSize(1024 * 1024 * 1024)).toBe('1.0 GB');
  });

  it('超过 TB 不再往上进', () => {
    expect(formatFileSize(1024 ** 4 * 5)).toBe('5.0 TB');
  });
});

describe('formatFileTime', () => {
  it('本地时间补零到秒', () => {
    // 2026-01-02 03:04:05 UTC+8 的本地时间
    expect(formatFileTime(new Date('2026-01-02T03:04:05+08:00').getTime())).toBe('2026-01-02 03:04:05');
  });

  it('无效时间给空串', () => {
    expect(formatFileTime(null)).toBe('');
    expect(formatFileTime(undefined)).toBe('');
    expect(formatFileTime(Number.NaN)).toBe('');
    expect(formatFileTime(Number.POSITIVE_INFINITY)).toBe('');
  });
});

describe('shapeFileInfo', () => {
  it('文件带扩展名、大小和修改时间', () => {
    expect(
      shapeFileInfo({ path: '/docs/a.md', isDirectory: false, size: 2048, mtimeMs: new Date('2026-01-02 03:04:05+08:00').getTime() })
    ).toEqual({
      ok: true,
      path: '/docs/a.md',
      name: 'a.md',
      kind: 'file',
      extension: 'md',
      sizeLabel: '2.0 KB',
      modifiedLabel: '2026-01-02 03:04:05',
    });
  });

  it('文件夹不给大小，名称取路径最后一段', () => {
    expect(shapeFileInfo({ path: '/docs/notes', isDirectory: true, size: 999, mtimeMs: null })).toEqual({
      ok: true,
      path: '/docs/notes',
      name: 'notes',
      kind: 'dir',
      extension: '',
      sizeLabel: '',
      modifiedLabel: '',
    });
  });

  it('整条路径就是名称时原样显示', () => {
    expect(shapeFileInfo({ path: 'a.md', isDirectory: false, size: 0 })).toMatchObject({ name: 'a.md', kind: 'file' });
  });

  it('空路径算失败', () => {
    expect(shapeFileInfo({ path: '  ', isDirectory: true })).toEqual({ ok: false, path: '', error: '没有这个路径' });
  });
});

describe('fileInfoError', () => {
  it('文件不在了和没有权限各有自己的说明', () => {
    expect(fileInfoError({ code: 'ENOENT' }, '/docs/a.md')).toBe('这个文件已经不在了');
    expect(fileInfoError({ code: 'EACCES' }, '/docs/a.md')).toBe('没有权限读取这个文件');
  });

  it('其它错误保留原文，没有原文就带文件名', () => {
    expect(fileInfoError(new Error('系统不允许读取「文稿」。'), '/docs')).toBe('系统不允许读取「文稿」。');
    expect(fileInfoError({ code: 'EIO' }, '/docs/a.md')).toBe('读取不到「a.md」的信息');
    expect(fileInfoError('奇怪的错误', '/docs/a.md')).toBe('读取不到「a.md」的信息');
  });
});
