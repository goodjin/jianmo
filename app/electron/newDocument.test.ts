import { describe, expect, it } from 'vitest';
import { parseNewDocumentResult, planNewDocument } from './newDocument';

describe('planNewDocument', () => {
  it('拼出目标目录下的新文件路径', () => {
    expect(planNewDocument('/docs/notes', 'a.md')).toEqual({ ok: true, path: '/docs/notes/a.md' });
  });

  it('目录结尾带斜杠时不重复拼', () => {
    expect(planNewDocument('/docs/', 'a.md')).toEqual({ ok: true, path: '/docs/a.md' });
    expect(planNewDocument('C:\\docs', 'a.md')).toEqual({ ok: true, path: 'C:\\docs/a.md' });
  });

  it('空目录、空名、点、斜杠都拒绝', () => {
    expect(planNewDocument('', 'a.md')).toEqual({ ok: false, error: '没有目标文件夹' });
    expect(planNewDocument('   ', 'a.md')).toEqual({ ok: false, error: '没有目标文件夹' });
    expect(planNewDocument('/docs', '   ')).toEqual({ ok: false, error: '文件名无效' });
    expect(planNewDocument('/docs', '.')).toEqual({ ok: false, error: '文件名无效' });
    expect(planNewDocument('/docs', '..')).toEqual({ ok: false, error: '文件名无效' });
    expect(planNewDocument('/docs', 'a/b.md')).toEqual({ ok: false, error: '文件名不能包含斜杠' });
    expect(planNewDocument('/docs', 'a\\b.md')).toEqual({ ok: false, error: '文件名不能包含斜杠' });
  });

  it('未命名默认名是合法的', () => {
    expect(planNewDocument('/docs', '未命名.md')).toEqual({ ok: true, path: '/docs/未命名.md' });
  });
});

describe('parseNewDocumentResult', () => {
  it('成功时只留路径', () => {
    expect(parseNewDocumentResult({ ok: true, path: '/docs/a.md', error: '忽略' })).toEqual({
      ok: true,
      path: '/docs/a.md',
      error: '',
    });
  });

  it('失败、空包都有一句说明', () => {
    expect(parseNewDocumentResult({ ok: false, error: '已有同名文件' })).toEqual({
      ok: false,
      path: '',
      error: '已有同名文件',
    });
    expect(parseNewDocumentResult(null)).toEqual({ ok: false, path: '', error: '新建文件失败' });
    expect(parseNewDocumentResult({ ok: false })).toEqual({ ok: false, path: '', error: '新建文件失败' });
  });
});
