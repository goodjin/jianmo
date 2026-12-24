import * as katex from 'katex';
import { buildHtmlDocument, escapeHtml } from '../../src/core/export/htmlExport';
import { transformMermaidFencesForExport } from '../../src/core/export/mermaidExport';
import type { VisualKind } from './documentKind';
import { buildPlainPreviewHtml } from './plainView';

export function buildVisualPreviewHtml(content: string, kind: VisualKind): string {
  if (kind === 'svg') return buildSvgPreviewHtml(content);
  if (kind === 'math') return buildMathPreviewHtml(content);

  // 直接构造转义后的代码块，图里的 Markdown 不应被再次解析。
  const block = '<pre><code class="language-mermaid">' + escapeHtml(content) + '</code></pre>';
  const diagram = transformMermaidFencesForExport(block);
  return buildHtmlDocument(`<div style="display:grid;align-items:center;min-height:70vh">${diagram}</div>`, '', {
    title: 'Mermaid',
  });
}

/** KaTeX 只排单个公式。不编译 LaTeX 文档，也不丢掉无法解析的原文。 */
function buildMathPreviewHtml(content: string): string {
  const source = content.trim();
  if (!source || source.length > 16_384) return buildPlainPreviewHtml(content);
  const delimiters = [['$$', '$$'], ['$', '$'], ['\\[', '\\]'], ['\\(', '\\)']];
  const pair = delimiters.find(([open, close]) => source.startsWith(open) && source.endsWith(close));
  const formula = pair ? source.slice(pair[0].length, -pair[1].length).trim() : source;
  if (!formula) return buildPlainPreviewHtml(content);
  try {
    const math = katex.renderToString(formula, {
      output: 'mathml', displayMode: true, throwOnError: true, trust: false, maxSize: 100,
    });
    return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  body { background: var(--bg-color, white); color: var(--text-color, black); }
  .content { display: grid; align-items: center; min-height: 75vh; overflow: auto; font-size: 2em; }
</style>
</head>
<body>
<div class="content">${math}</div>
</body>
</html>`;
  } catch {
    return buildPlainPreviewHtml(content);
  }
}

/** 通过图片解码器显示 SVG，原文里的脚本和事件不能进入预览 DOM。 */
function buildSvgPreviewHtml(content: string): string {
  // 从 HTML 复制的内联 SVG 常省略命名空间；独立图片需要它。
  const image = content.replace(/^(\s*<svg)(?=[\s/>])(?![^>]*\sxmlns\s*=)/, '$1 xmlns="http://www.w3.org/2000/svg"');
  const data = Buffer.from(image, 'utf8').toString('base64');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  body { margin: 0; background: var(--bg-color, white); color: var(--text-color, black); }
  body:has(.svg-view) { padding: 0; }
  .svg-view {
    display: grid;
    place-items: center;
    height: 100vh;
    background: repeating-conic-gradient(currentColor 0 25%, transparent 0 50%) 0 0 / 24px 24px;
    color: color-mix(in srgb, var(--text-color, black) 4%, transparent);
  }
  .svg-view img {
    width: calc(100% - 80px);
    height: calc(100vh - 80px);
    object-fit: contain;
    color: var(--text-color, black);
  }
  @media print { .svg-view { background: none; } }
</style>
</head>
<body>
<div class="content"><div class="svg-view"><img src="data:image/svg+xml;base64,${data}" alt="无法显示 SVG，请检查源码"></div></div>
</body>
</html>`;
}
