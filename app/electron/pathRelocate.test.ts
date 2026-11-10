import { describe, expect, it } from 'vitest';
import { relocatePath } from './pathRelocate';
import { isPathUnderRoot } from './fileTreeModel';

describe('relocatePath', () => {
  it('目录自身换成新名字', () => {
    expect(relocatePath('/docs', '/docs', '/docs2')).toBe('/docs2');
  });

  it('目录下的文件跟着换前缀', () => {
    expect(relocatePath('/docs/a.md', '/docs', '/docs2')).toBe('/docs2/a.md');
    expect(relocatePath('/docs/notes/b.md', '/docs', '/docs2')).toBe('/docs2/notes/b.md');
  });

  it('名字相近但不是同一目录的不动', () => {
    expect(relocatePath('/docs-other/a.md', '/docs', '/docs2')).toBe('/docs-other/a.md');
    expect(relocatePath('/doc/a.md', '/docs', '/docs2')).toBe('/doc/a.md');
  });

  it('新旧名字相同或路径为空时原样返回', () => {
    expect(relocatePath('/docs/a.md', '/docs', '/docs')).toBe('/docs/a.md');
    expect(relocatePath('', '/docs', '/docs2')).toBe('');
    expect(relocatePath('/docs/a.md', '', '/docs2')).toBe('/docs/a.md');
  });

  it('Windows 路径用反斜杠拼接', () => {
    expect(relocatePath('C:\\docs\\a.md', 'C:\\docs', 'C:\\other')).toBe('C:\\other\\a.md');
    expect(relocatePath('C:\\docs', 'C:\\docs', 'C:\\other')).toBe('C:\\other');
  });

  it('文件系统根也能重定位（带分隔符的根不丢斜杠）', () => {
    expect(relocatePath('/a.md', '/', '/mnt')).toBe('/mnt/a.md');
  });
});

describe('isPathUnderRoot 给目录连带范围用', () => {
  it('目录自身和子孙都算，旁边的目录不算', () => {
    expect(isPathUnderRoot('/docs', '/docs')).toBe(true);
    expect(isPathUnderRoot('/docs', '/docs/notes/b.md')).toBe(true);
    expect(isPathUnderRoot('/docs', '/docs-other/a.md')).toBe(false);
  });
});
