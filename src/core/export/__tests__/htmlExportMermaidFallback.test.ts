import { describe, it, expect, vi } from 'vitest';

// 可控开关：true 模拟 embedded 资源缺失（readMermaidMinJsFromDisk 抛错），false 走真实实现。
const mockState = { fail: true };

vi.mock('../mermaidExport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../mermaidExport')>();
  return {
    ...actual,
    buildMermaidExportBootstrapScript: (theme: 'default' | 'dark' | 'forest' | 'neutral', options?: { bundling?: 'embedded' | 'external' }) => {
      if (mockState.fail) throw new Error('[Markly] 未找到 mermaid 发行文件（mock）');
      return actual.buildMermaidExportBootstrapScript(theme, options);
    },
  };
});

import { buildHtmlDocument } from '../htmlExport';

const MERMAID_BODY = '<div id="markly-diagram-1" class="mermaid markly-mermaid-await">graph TD; A--&gt;B</div>';
const PLAIN_BODY = '<p>普通段落</p>';

/**
 * 行为测试：Mermaid 资源缺失只降级图表位置，不阻断整个文档的构建/渲染。
 * 回归背景：0.8.25 打包后 asar 无 node_modules，embedded 读文件抛错导致整页「渲染失败」。
 */
describe('buildHtmlDocument: mermaid 容错（资源缺失只影响图表位置）', () => {
  it('有 mermaid 且资源缺失 → 注入降级样式与提示，图源保留，文档主体完整收尾', () => {
    const html = buildHtmlDocument(MERMAID_BODY, '', {});
    expect(html).toContain('Mermaid 暂未渲染');
    expect(html).toContain('markly-mermaid-await');
    expect(html).toContain('graph TD; A--&gt;B');
    expect(html).toContain('</html>');
    expect(html).not.toContain('mermaid.initialize');
  });

  it('有 mermaid 且资源可用 → 正常注入 boot（降级样式不出现）', () => {
    mockState.fail = false;
    try {
      const html = buildHtmlDocument(MERMAID_BODY, '', {});
      expect(html).toContain('mermaid.initialize');
      expect(html).not.toContain('Mermaid 暂未渲染');
    } finally {
      mockState.fail = true;
    }
  });

  it('无 mermaid → 不注入 boot 也不注入降级样式（不做无谓资源读取）', () => {
    const html = buildHtmlDocument(PLAIN_BODY, '', {});
    expect(html).not.toContain('mermaid.initialize');
    expect(html).not.toContain('Mermaid 暂未渲染');
    expect(html).toContain('普通段落');
  });
});
