import { describe, expect, it } from 'vitest';
import { parseTrashResult, planTrash } from './trashFile';

describe('planTrash', () => {
  it('还在的文件或文件夹都可以移到废纸篓', () => {
    expect(planTrash('/docs/a.md', (p) => p === '/docs/a.md')).toEqual({
      ok: true,
      path: '/docs/a.md',
      error: '',
    });
    expect(planTrash('/docs', (p) => p === '/docs')).toEqual({
      ok: true,
      path: '/docs',
      error: '',
    });
  });

  it('空路径和已经不在的项目都不删', () => {
    expect(planTrash('  ', () => true)).toEqual({ ok: false, path: '', error: '没有要删除的项目' });
    expect(planTrash('/docs', () => false)).toEqual({ ok: false, path: '/docs', error: '项目已经不在了' });
    expect(planTrash('/docs/gone.md', () => false)).toEqual({
      ok: false,
      path: '/docs/gone.md',
      error: '项目已经不在了',
    });
  });

  it('文件系统根不允许移到废纸篓', () => {
    expect(planTrash('/', () => true)).toEqual({ ok: false, path: '/', error: '不能删除磁盘根目录' });
    expect(planTrash('C:\\', () => true)).toEqual({
      ok: false,
      path: 'C:\\',
      error: '不能删除磁盘根目录',
    });
  });

  it('检查项目时出错，就当成项目已经不在', () => {
    expect(
      planTrash('/docs/a.md', () => {
        throw new Error('拒绝访问');
      })
    ).toEqual({ ok: false, path: '/docs/a.md', error: '项目已经不在了' });
  });
});

describe('parseTrashResult', () => {
  it('成功只留下路径', () => {
    expect(parseTrashResult({ ok: true, path: '/docs/a.md', error: '忽略' })).toEqual({
      ok: true,
      path: '/docs/a.md',
      error: '',
    });
  });

  it('失败留下说明；没有说明时用默认的一句', () => {
    expect(parseTrashResult({ ok: false, path: '/docs/a.md', error: ' 正在使用 ' })).toEqual({
      ok: false,
      path: '/docs/a.md',
      error: '正在使用',
    });
    expect(parseTrashResult(undefined)).toEqual({ ok: false, path: '', error: '无法移到废纸篓' });
  });
});
