/**
 * 把配色与字体注入预览 HTML：纯字符串处理，不碰 electron / DOM。
 *
 * 预览正文复用导出 HTML 管线（src/core/export/htmlExport.ts），它在 `:root` 上定义
 * --bg-color / --text-color / --code-bg / --border-color / --link-color / --link-hover，
 * 随后可能被 `@media (prefers-color-scheme: dark)` 覆写。这里把覆盖样式追加到 </head> 之前，
 * 靠"同优先级后来者胜"压过那段媒体查询，不必用 !important，也不必改共享的导出管线。
 */

import type { EditorPalette } from '../../webview/src/shared/themeConfig';

export const PREVIEW_THEME_MARKER = 'data-markly-preview-theme';

export interface PreviewFontOptions {
  fontFamily?: string;
  fontSize?: number;
  /** 打进应用的正文字体的 @font-face。系统字体时留空，不要把字体文件塞进正文。 */
  fontFaceCss?: string;
  /** 长行是否折行。没写时默认折行，正文不出现横向滚动条。 */
  wordWrap?: boolean;
  /**
   * 阅读宽度：full 铺满 / standard≈820 / wide≈980 / fit 适应窗口。
   * 只约束 Markdown 预览正文列，导出文件不受影响。
   */
  readingWidth?: 'full' | 'standard' | 'wide' | 'fit';
}

export const PREVIEW_WRAP_CLASS = 'markly-wrap';
export const PREVIEW_SCROLL_CLASS = 'markly-scroll';

/** 字号落在导出管线接受的 8–72px 内；非法值退回 16。 */
export function normalizePreviewFontSize(size: unknown): number {
  const n = typeof size === 'number' && Number.isFinite(size) ? Math.round(size) : NaN;
  if (Number.isNaN(n)) return 16;
  return Math.min(72, Math.max(8, n));
}

/** 字体族要进 CSS 声明，掐掉可能截断声明或起新规则的字符。 */
export function sanitizeFontFamily(family: unknown): string {
  const raw = typeof family === 'string' ? family.trim() : '';
  if (!raw) return '';
  return raw.replace(/[;{}<>]/g, '').trim();
}

export function buildPreviewThemeCss(palette: EditorPalette, font: PreviewFontOptions = {}): string {
  const c = palette.colors;
  const family = sanitizeFontFamily(font.fontFamily);
  const size = normalizePreviewFontSize(font.fontSize);
  const bodyFont = [
    family ? `      font-family: var(--font-body);` : '',
    `      font-size: ${size}px;`,
  ]
    .filter(Boolean)
    .join('\n');
  const face = typeof font.fontFaceCss === 'string' ? font.fontFaceCss.trim() : '';

  return `${face ? `${face}\n` : ''}    :root {
      --bg-color: ${c.background};
      --text-color: ${c.text};
      --code-bg: ${c.codeBackground};
      --border-color: ${c.border};
      --link-color: ${c.link};
      --link-hover: ${c.linkHover};${family ? `\n      --font-body: ${family};` : ''}
    }
    .toc {
      --accent-soft: ${c.surface};
      --muted-color: ${c.textSecondary};
      --accent-color: ${c.linkHover};
    }
    /* 导出样式把正文收成中间一条（max-width + margin:auto）。
       目录已经在预览左边，再居中的话，宽窗口上正文左侧会空出一大块。
       这里铺满内容列，只留一圈边距。导出文件不受影响。 */
    body {
${bodyFont}
      margin: 0;
      max-width: none;
      padding: 28px 32px 64px;
    }
    body.markly-width-standard {
      max-width: 820px;
      margin-left: auto;
      margin-right: auto;
    }
    body.markly-width-wide {
      max-width: 980px;
      margin-left: auto;
      margin-right: auto;
    }
    body.markly-width-fit {
      max-width: min(1120px, 92%);
      margin-left: auto;
      margin-right: auto;
    }
    body:has(.json-view),
    body:has(.csv-view) {
      padding: 0;
    }
    html:has(body.${PREVIEW_WRAP_CLASS}) {
      overflow-x: hidden;
    }
    html:has(body.${PREVIEW_SCROLL_CLASS}) {
      overflow-x: auto;
    }
    body.${PREVIEW_WRAP_CLASS} {
      overflow-x: hidden;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    body.${PREVIEW_WRAP_CLASS} pre,
    body.${PREVIEW_WRAP_CLASS} pre code,
    body.${PREVIEW_WRAP_CLASS} .box-leaf,
    body.${PREVIEW_WRAP_CLASS} th,
    body.${PREVIEW_WRAP_CLASS} td {
      white-space: pre-wrap;
      overflow-x: hidden;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    body.${PREVIEW_WRAP_CLASS} .markly-table-wrap {
      overflow-x: hidden;
    }
    body.${PREVIEW_WRAP_CLASS} img,
    body.${PREVIEW_WRAP_CLASS} svg,
    body.${PREVIEW_WRAP_CLASS} canvas {
      max-width: 100%;
    }
    body.${PREVIEW_SCROLL_CLASS} pre,
    body.${PREVIEW_SCROLL_CLASS} pre code,
    body.${PREVIEW_SCROLL_CLASS} .box-leaf {
      white-space: pre;
      overflow-x: auto;
      overflow-wrap: normal;
      word-break: normal;
    }
    h1, h2, h3, h4, h5, h6 {
      color: ${c.heading};
    }
    /* 导出 CSS 里这两处是写死的灰，深色配色下会糊掉 */
    blockquote,
    .footnote {
      color: ${c.textSecondary};
    }
    :not(pre) > code {
      color: ${c.code};
    }
    ::selection {
      background: ${c.selection};
      color: ${c.selectionForeground};
    }`;
}

export const PREVIEW_WIDTH_CLASSES = [
  'markly-width-full',
  'markly-width-standard',
  'markly-width-wide',
  'markly-width-fit',
] as const;

export function previewWidthClass(width: PreviewFontOptions['readingWidth']): string {
  if (width === 'standard') return 'markly-width-standard';
  if (width === 'wide') return 'markly-width-wide';
  if (width === 'fit') return 'markly-width-fit';
  return 'markly-width-full';
}

/** 给 body 加上折行/横滚与阅读宽度类。找不到 body 时原样返回。 */
export function applyPreviewBodyClass(
  html: string,
  wordWrap: boolean,
  readingWidth: PreviewFontOptions['readingWidth'] = 'full'
): string {
  const source = typeof html === 'string' ? html : '';
  const next = wordWrap ? PREVIEW_WRAP_CLASS : PREVIEW_SCROLL_CLASS;
  const widthClass = previewWidthClass(readingWidth);
  if (!/<body\b/i.test(source)) return source;
  return source.replace(/<body\b([^>]*)>/i, (_open, attrs: string) => {
    const classAttr = String(attrs).match(/\sclass\s*=\s*(['"])([\s\S]*?)\1/i);
    const drop = new Set<string>([PREVIEW_WRAP_CLASS, PREVIEW_SCROLL_CLASS, ...PREVIEW_WIDTH_CLASSES]);
    if (!classAttr) return `<body class="${next} ${widthClass}"${attrs}>`;
    const names = classAttr[2]
      .split(/\s+/)
      .filter((name) => name && !drop.has(name));
    names.push(next, widthClass);
    const updated = String(attrs).replace(classAttr[0], ` class="${names.join(' ')}"`);
    return `<body${updated}>`;
  });
}

/**
 * 注入到 </head> 之前。找不到 </head> 时原样返回，宁可不上主题也不产出坏文档。
 * 同时给 body 标上折行或横滚，样式才能对上。
 */
export function applyPreviewTheme(
  html: string,
  palette: EditorPalette,
  font: PreviewFontOptions = {}
): string {
  const source = typeof html === 'string' ? html : '';
  const style = `  <style ${PREVIEW_THEME_MARKER}>\n${buildPreviewThemeCss(palette, font)}\n  </style>\n`;
  // 优先认自家模板的「换行 </head> 换行 <body」边界：内联 mermaid 包里 DOMPurify 的
  // 字符串带着字面 `</head><body>`，无脑 lastIndexOf('</head>') 会把主题样式注进脚本中间，
  // 让主题（连同列宽覆盖）静默失效。
  const boundary = source.indexOf('\n</head>\n<body');
  let injected = source;
  if (boundary >= 0) {
    injected = source.slice(0, boundary) + `\n${style}` + source.slice(boundary);
  } else {
    const closing = source.toLowerCase().indexOf('</head>');
    if (closing < 0) return source;
    injected = source.slice(0, closing) + style + source.slice(closing);
  }
  return applyPreviewBodyClass(injected, font.wordWrap !== false, font.readingWidth ?? 'full');
}
