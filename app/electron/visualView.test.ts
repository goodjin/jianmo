import { describe, expect, it } from 'vitest';
import { buildVisualPreviewHtml } from './visualView';

describe('独立图片、公式和图表', () => {
  it('内联 SVG 片段仅在图片副本里补上命名空间', () => {
    const html = buildVisualPreviewHtml('<svg viewBox="0 0 10 10"/>', 'svg');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const data = doc.querySelector('img')!.src.split(',')[1];
    expect(Buffer.from(data, 'base64').toString()).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>');
  });

  it.each(['x^2', '$x^2$', '$$x^2$$', '\\[x^2\\]', '\\(x^2\\)'])('排版 %s', source => {
    const html = buildVisualPreviewHtml(source, 'math');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('math msup')?.textContent).toBe('x2');
  });

  it.each(['\\documentclass{article}', '\\frac{', '$$', 'x'.repeat(16385)])('不能排版时保留原文 %#', source => {
    const html = buildVisualPreviewHtml(source, 'math');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('pre.plain-text')?.textContent).toBe(source);
  });

  it('图里的标签和代码围栏只作为 Mermaid 源码', () => {
    const source = 'flowchart LR\n A --> B\n%% </code></pre><b>注释</b>\n%% ~~~';
    const html = buildVisualPreviewHtml(source, 'mermaid');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('.markly-mermaid-await')?.textContent).toBe(source);
    expect(doc.querySelector('.content b')).toBeNull();
  });
});
