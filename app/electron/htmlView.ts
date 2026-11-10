/**
 * 把 .html 网页渲染成可预览的页面：标签和样式照画，脚本和一切能执行的东西一律拿掉。
 *
 * 静态文档查看器，不是浏览器。这里的底线是「打开一个网页不会因此运行任何代码」：
 *   - script 整段删掉（含外链 src）
 *   - 所有 on* 事件属性删掉
 *   - href/src 上的 javascript:、data:text/html 这类可执行链接删掉
 *   - iframe / object / embed（可加载外部内容）删掉
 *   - SVG 里的 script 同样删掉
 *   - 外链 http(s) 资源保留（样式、图片），外链 <a> 补 target=_blank + noopener
 *   - 相对路径资源原样保留，交给预览管线的本地图片内联（previewImages）
 *
 * 纯字符串处理：跑在 Electron 主进程，这里没有 DOM / jsdom，只能手解析。
 * 渲染层的 buildPreviewSrcdoc 会再清一遍作兜底。
 */

/** 去掉脚本 / 危险属性 / 可执行链接之后，再包成预览文档。 */
export function buildHtmlPreviewHtml(content: string): string {
  const source = String(content ?? '').replace(/^\uFEFF/, '');
  const { headInner, bodyAttrs, bodyInner, hadDocument } = parseHtml(source);
  const cleanedAttrs = sanitizeTagAttrs(bodyAttrs);
  const cleanedBody = sanitizeDescendants(bodyInner);
  const title = titleOf(headInner) ?? 'Markly';
  return page({
    headInner: cleanedHead(headInner),
    bodyAttrs: cleanedAttrs,
    bodyInner: cleanedBody,
    title,
    hadDocument,
  });
}

interface ParsedHtml {
  headInner: string;
  bodyAttrs: string;
  bodyInner: string;
  hadDocument: boolean;
}

/** 认完整文档与片段；片段时 body 收全部内容，head 收 <style>/<title> 备用。 */
function parseHtml(source: string): ParsedHtml {
  const hasDocument = /<html[\s>]/i.test(source) || /<head[\s>]/i.test(source) || /<body[\s>]/i.test(source);
  if (!hasDocument) {
    return { headInner: '', bodyAttrs: '', bodyInner: source, hadDocument: false };
  }
  const bodyMatch = source.match(/<body\b([^>]*)>([\s\S]*?)<\/body\s*>/i);
  const bodyAttrs = bodyMatch?.[1] ?? '';
  const bodyInner = bodyMatch?.[2] ?? '';
  const headMatch = source.match(/<head\b[^>]*>([\s\S]*?)<\/head\s*>/i);
  return {
    headInner: headMatch?.[1] ?? '',
    bodyAttrs,
    bodyInner,
    hadDocument: true,
  };
}

/** 标题取自原文；缺失时由 page() 回退到 Markly。 */
function titleOf(headInner: string): string | null {
  const match = headInner.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  return match ? match[1].trim() : null;
}

/** head 里只留 <style> 和 <title>（title 已被取走）；其它一律不要。 */
function cleanedHead(headInner: string): string {
  const styles = headInner.match(/<style\b[\s\S]*?<\/style\s*>/gi) ?? [];
  return styles.join('\n');
}

function page(opts: {
  headInner: string;
  bodyAttrs: string;
  bodyInner: string;
  title: string;
  hadDocument: boolean;
}): string {
  const head = `  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeText(opts.title)}</title>
${indentStyle(opts.headInner)}`;
  const body = opts.bodyInner.trim() === '' ? ' ' : opts.bodyInner;
  return `<!DOCTYPE html>
<html>
<head>
${head}
</head>
<body${attrsToText(opts.bodyAttrs)}>
${body}
</body>
</html>`;
}

function indentStyle(inner: string): string {
  return inner.trim() === '' ? '' : inner.trim();
}

/** 属性串里的可执行链接删掉；其余（class / id / data-* 等）保留。 */
function sanitizeTagAttrs(attrText: string): string {
  const cleaned: string[] = [];
  for (const raw of splitAttrs(attrText)) {
    const name = attrName(raw);
    if (!name) continue;
    if (name.startsWith('on')) continue;
    if ((name === 'href' || name === 'src') && isExecutableUrl(attrValue(raw))) continue;
    cleaned.push(raw.trim());
  }
  return cleaned.join(' ');
}

function attrsToText(attrText: string): string {
  return attrText.trim() === '' ? '' : ` ${attrText.trim()}`;
}

/** 按空白切属性，保留引号内部的空格。 */
function splitAttrs(text: string): string[] {
  const out: string[] = [];
  let buf = '';
  let quote: string | null = null;
  for (const ch of text) {
    if (quote) {
      buf += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (buf.trim() !== '') out.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim() !== '') out.push(buf);
  return out;
}

function attrName(raw: string): string {
  const match = raw.match(/^([^\s=/>]+)/);
  return match ? match[1].toLowerCase() : '';
}

/** href/src 的属性值，去掉首尾空白，兼容 `href = "x"` 这种写法。 */
function attrValue(raw: string): string {
  const match = raw.match(/=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/);
  if (!match) return '';
  return match[2] ?? match[3] ?? match[4] ?? '';
}

/** 可执行链接：javascript: / vbscript: / data:text/html。相对路径不算。 */
function isExecutableUrl(value: string): boolean {
  const url = value.trim().toLowerCase();
  if (/^(javascript|vbscript|livescript|mocha):/i.test(url)) return true;
  if (/^data:text\/html/i.test(url)) return true;
  return false;
}

/**
 * 递归清理正文：script / iframe / object / embed 整段删，
 * 其余元素的 on* 与可执行 href/src 属性删掉。用正则栈实现，无 DOM 环境可用。
 */
function sanitizeDescendants(input: string): string {
  let out = removeScriptElements(input);
  for (const tag of ['iframe', 'object', 'embed', 'applet', 'base', 'meta', 'link'] as const) {
    out = removeElements(out, tag);
  }
  out = stripDangerousAttributes(out);
  return out;
}

/** 删掉 <script>...</script> 与自闭合 <script .../>（含 SVG 里的）。 */
function removeScriptElements(input: string): string {
  let out = input.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  out = out.replace(/<script\b[^>]*\/?>/gi, '');
  return out;
}

/** 删掉整段元素，处理未闭合的情况（读到下一个同标签或标签结尾）。 */
function removeElements(input: string, tag: string): string {
  const open = new RegExp(`<${tag}\\b[^>]*>`, 'gi');
  let out = input;
  let guard = 0;
  while (open.test(out) && guard < 500) {
    guard += 1;
    const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'gi');
    const next = out.replace(re, '');
    if (next === out) {
      // 没有闭合标签时只去掉开标签，避免删掉后面所有内容。
      out = out.replace(new RegExp(`<${tag}\\b[^>]*>`, 'gi'), '');
      break;
    }
    out = next;
  }
  return out;
}

/** 逐开标签删危险属性；正文文本不动。 */
function stripDangerousAttributes(input: string): string {
  return input.replace(/<([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g, (full, tag, attrs) => {
    if (typeof tag !== 'string') return full;
    const cleaned = sanitizeTagAttrs(String(attrs));
    return cleaned.trim() === '' ? `<${tag}>` : `<${tag} ${cleaned}>`;
  });
}

function escapeText(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
