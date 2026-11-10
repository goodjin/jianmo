/**
 * M85：导出 HTML / PDF 时统一将 ```mermaid 围栏转为浏览器内 Mermaid 渲染目标，
 * 与编辑器 `webview/src/config/mermaid.ts` 一致：`startOnLoad: false`、`securityLevel: 'strict'`、可配置 theme。
 *
 * M40/M43：`mermaidScriptBundling`；围栏可选 `%% alt:` 无障碍标签。
 */
import * as fs from 'fs';
import * as path from 'path';

import {
  orderedMermaidFenceAlts,
  marklyDiagramDomId,
  MERMAID_DIAGRAM_ID_PREFIX,
} from './mermaidFenceUtils';

const FENCE_RE = /<pre><code class="(?:language-)?mermaid">([\s\S]*?)<\/code><\/pre>/gi;

export { MERMAID_DIAGRAM_ID_PREFIX, marklyDiagramDomId, orderedMermaidFenceAlts } from './mermaidFenceUtils';

function decodeBasicHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&#x27;/gi, "'");
}

/** 放入 HTML 文本节点：仅转义会破坏结构的字符（保留 `>` 等 Mermaid 语法） */
function escapeMermaidDefinitionForHtmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export type ExportMermaidTheme = 'default' | 'dark' | 'forest' | 'neutral';

/** M40：HTML/PDF 内联整包 vs 外链 CDN（体积小，需网络） */
export type MermaidScriptBundling = 'embedded' | 'external';

export const MERMAID_CDN_MIN_JS =
  'https://cdn.jsdelivr.net/npm/mermaid@11.14.0/dist/mermaid.min.js';

/** `transformMermaidFencesForExport` 产出的待渲染容器类名（同时用于文档内是否含图判定） */
export const MERMAID_AWAIT_CLASS = 'markly-mermaid-await';

/**
 * Mermaid 资源缺失时的降级样式：图表位置退化为源码块 + 提示标题，
 * 仅影响 mermaid 围栏本身，文档其余内容照常渲染（配合调用方 try/catch 使用）。
 * 容器 div 内已带转义后的图源文本，`pre-wrap` 即可原样展示。
 */
export function getMermaidUnavailableFallbackCss(): string {
  return `
    .markly-mermaid-await {
      margin: 0 0 16px 0;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      line-height: 1.6;
      text-align: left;
      white-space: pre-wrap;
      word-break: break-word;
      overflow-x: auto;
      border: 1px solid rgba(127, 127, 127, 0.45);
      border-radius: 8px;
      padding: 12px 14px;
      background: rgba(127, 127, 127, 0.08);
    }
    .markly-mermaid-await::before {
      content: "⚠ Mermaid 暂未渲染：缺少本地 mermaid.min.js。可在 设置 → 导出 → 图表 将 Mermaid 脚本注入方式改为 external（需联网），或重装应用。";
      display: block;
      margin-bottom: 8px;
      font-family: -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      font-size: 12px;
      font-weight: 600;
      opacity: 0.75;
    }
  `;
}

/** 注入到 `buildHtmlDocument` / `buildPdfHtmlDocument` 的 `<style>` 内 */
export function getMermaidExportDocumentCss(): string {
  return `
    .markly-mermaid-await {
      margin: 0 0 16px 0;
      overflow-x: auto;
      text-align: center;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .markly-mermaid-await svg {
      max-width: 100%;
      height: auto;
      display: block;
      margin: 0 auto;
    }
  `;
}

/**
 * 将 marked 产出的 `<pre><code class="language-mermaid">…</code></pre>` 换成 `<div class="mermaid markly-mermaid-await">…</div>`，
 * 供内联脚本中 `mermaid.run({ querySelector: '.markly-mermaid-await' })` 处理。
 *
 * @param markdown 原始 Markdown（用于 M43 `%% alt:` 与 M42 稳定 `id` 序号，与围栏出现顺序一致）
 */
export function transformMermaidFencesForExport(html: string, markdown?: string): string {
  const alts = markdown ? orderedMermaidFenceAlts(markdown) : [];
  let idx = 0;
  return html.replace(FENCE_RE, (_full, inner: string) => {
    idx += 1;
    const id = marklyDiagramDomId(idx);
    const definition = decodeBasicHtmlEntities(String(inner));
    const safeDef = escapeMermaidDefinitionForHtmlText(definition);
    const alt = alts[idx - 1];
    const ariaLabel = alt?.length ? escapeAttr(alt) : escapeAttr('Mermaid 图表');
    const sourceAttr = escapeAttr(definition);
    return `<div id="${id}" class="mermaid markly-mermaid-await" role="img" aria-roledescription="diagram" aria-label="${ariaLabel}" data-markly-mermaid-index="${idx}" data-markly-source="${sourceAttr}">${safeDef}</div>`;
  });
}

export function readMermaidMinJsFromDisk(): string {
  // 优先使用包根内自带资源（安装态必然存在；不依赖用户机器上的 node_modules）：
  // - resources/mermaid.min.js：VSCode 扩展（vsce 打包自带）
  // - vendor/mermaid.min.js：桌面版（electron-builder 由构建脚本从 node_modules 拷入）
  try {
    // esbuild bundle 下 __dirname 仍可用；向上找 package.json 作为包根目录
    let dir = __dirname;
    for (let i = 0; i < 8; i++) {
      const pkg = path.join(dir, 'package.json');
      if (fs.existsSync(pkg) && fs.statSync(pkg).isFile()) {
        for (const rel of ['resources/mermaid.min.js', 'vendor/mermaid.min.js']) {
          const res = path.join(dir, rel);
          if (fs.existsSync(res) && fs.statSync(res).isFile()) {
            return fs.readFileSync(res, 'utf-8');
          }
        }
        break;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    /* ignore */
  }

  // mermaid v11+ 在 Node 的 "exports" 场景下可能阻止 deep import（即使文件存在）。
  // 为保证导出预览离线可用，我们优先从包根目录定位 dist 文件。
  const relCandidates = ['mermaid/dist/mermaid.min.js', 'mermaid/dist/mermaid.js'];
  for (const rel of relCandidates) {
    try {
      const p = require.resolve(rel);
      return fs.readFileSync(p, 'utf-8');
    } catch {
      /* continue */
    }
  }

  // Fallback: resolve package root then probe dist files directly.
  try {
    const pkgJson = require.resolve('mermaid/package.json');
    const pkgDir = path.dirname(pkgJson);
    const distDir = path.join(pkgDir, 'dist');
    const fileCandidates = [
      'mermaid.min.js',
      'mermaid.js',
      // Some builds ship only module variants; try them last.
      'mermaid.esm.min.mjs',
      'mermaid.esm.mjs',
    ];

    for (const f of fileCandidates) {
      const p = path.join(distDir, f);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        return fs.readFileSync(p, 'utf-8');
      }
    }
  } catch {
    /* ignore */
  }

  throw new Error('[Markly] 未找到 mermaid 发行文件（mermaid/dist/mermaid.min.js）。请确认已安装依赖并重试（npm ci），或将 Mermaid 脚本注入方式改为 external（需联网）。');
}

const MERMAID_BOOT_INLINE = String.raw`
document.addEventListener('DOMContentLoaded', function () {
  try {
    if (typeof mermaid === 'undefined') return;
    mermaid.initialize({ startOnLoad: false, theme: __THEME__, securityLevel: 'strict' });
    var p = mermaid.run({ querySelector: '.markly-mermaid-await' });
    if (p && typeof p.then === 'function') p.catch(function (e) { console.error('[Markly mermaid]', e); });
  } catch (e) {
    console.error('[Markly mermaid]', e);
  }
});
`;

/**
 * 内联 mermaid.min.js + DOMContentLoaded 时 initialize + run（HTML 打开文件 / Puppeteer 打印均适用）。
 * M40：`bundling === 'external'` 时改从 jsDelivr 拉取同名版本，减小 HTML 体积（需联网）。
 */
export function buildMermaidExportBootstrapScript(
  theme: ExportMermaidTheme,
  options?: { bundling?: MermaidScriptBundling }
): string {
  const themeJson = JSON.stringify(theme);
  const bootJs = MERMAID_BOOT_INLINE.replace('__THEME__', themeJson);
  const bundling = options?.bundling ?? 'embedded';

  if (bundling === 'external') {
    return `<script src="${MERMAID_CDN_MIN_JS}" crossorigin="anonymous"></script>
<script>${bootJs}</script>`;
  }

  const lib = readMermaidMinJsFromDisk();
  return `<script>${lib}</script>
<script>${bootJs}</script>`;
}
