/**
 * 把 CSV / TSV 渲染成表格。纯函数：不碰 electron，也不引入解析依赖。
 *
 * - 分隔符只按类型定：csv 用逗号，tsv 用制表符。
 * - 支持 RFC 4180 那套引号：字段里的分隔符、换行、双写引号（"" 表示一个 "）。
 * - 首行当表头；行列不齐不报错，短行在渲染时补空格。
 * - 预览只画前 2000 行，超过时顶部写明总行数并提示去看源码，避免大文件把界面拖垮。
 */
import type { TableKind } from './documentKind';

export const CSV_PREVIEW_ROW_LIMIT = 2000;

export interface DelimitedTable {
  header: string[];
  rows: string[][];
  /** 以最宽的一行为准的列数，渲染时短行补空格。 */
  columnCount: number;
  /** 数据行的总数（不含表头），可能大于 rows.length。 */
  totalRows: number;
  truncated: boolean;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function delimiterOf(kind: TableKind): string {
  return kind === 'tsv' ? '\t' : ',';
}

/**
 * 状态机按字符拆行：引号内把分隔符和换行都当成正文，引号外的分隔符合法地切字段。
 * 遇到没有闭合的引号时不抛错，读到文件末尾就把当前字段收尾。
 */
function splitRows(source: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const len = source.length;

  const endField = (): void => {
    row.push(field);
    field = '';
  };
  const endRow = (): void => {
    endField();
    rows.push(row);
    row = [];
  };

  while (i < len) {
    const ch = source[i]!;
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field.length === 0) {
      quoted = true;
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      endField();
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      // CRLF 算一次换行；文件末尾的空行不变成一行数据。
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      const isTrailing = i + 1 >= len;
      if (!isTrailing || row.length > 0 || field.length > 0) endRow();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  // 收尾：最后一行没有换行符时也要落下来。空文件不留空行。
  if (field.length > 0 || row.length > 0 || quoted) endRow();
  return rows;
}

export function parseDelimited(content: string, kindOrDelimiter: TableKind | string): DelimitedTable {
  const delimiter =
    kindOrDelimiter === 'csv' || kindOrDelimiter === 'tsv'
      ? delimiterOf(kindOrDelimiter)
      : (kindOrDelimiter as string);
  const rows = splitRows(stripBom(String(content ?? '')), delimiter);
  const header = rows.shift() ?? [];
  const totalRows = rows.length;
  const shown = rows.slice(0, CSV_PREVIEW_ROW_LIMIT);
  let columnCount = header.length;
  for (const row of shown) columnCount = Math.max(columnCount, row.length);
  return {
    header,
    rows: shown,
    columnCount,
    totalRows,
    truncated: totalRows > shown.length,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cells(values: string[], columnCount: number, tag: 'th' | 'td'): string {
  const out: string[] = [];
  for (let i = 0; i < columnCount; i += 1) {
    const value = values[i] ?? '';
    out.push(`<${tag}>${escapeHtml(value)}</${tag}>`);
  }
  return `<tr>${out.join('')}</tr>`;
}

/**
 * 生成独立可用的预览 HTML。样式自带一份（用主题注入的 CSS 变量），
 * 外层 .csv-scroll 横向滚动，表格本身不撑破窗口。
 */
export function buildCsvPreviewHtml(content: string, kind: TableKind): string {
  const table = parseDelimited(content, kind);
  const head = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>Markly</title>
<style>
  html, body { margin: 0; padding: 0; }
  body { background: var(--bg-color, #fff); color: var(--text-color, #24292f); }
  .csv-view { padding: 16px 20px 40px; }
  .csv-hint { margin: 0 0 12px; font-size: 12px; line-height: 1.5; opacity: 0.72; }
  .csv-empty { font-size: 13px; line-height: 1.5; opacity: 0.72; }
  .csv-scroll { overflow-x: auto; border: 1px solid var(--border-color, #d0d7de); border-radius: 8px; }
  table { border-collapse: collapse; width: max-content; min-width: 100%; font-size: 13px; }
  th, td {
    padding: 6px 12px;
    text-align: left;
    vertical-align: top;
    white-space: pre-wrap;
    border-bottom: 1px solid var(--border-color, #d0d7de);
    border-right: 1px solid var(--border-color, #d0d7de);
  }
  th:last-child, td:last-child { border-right: 0; }
  tbody tr:last-child td { border-bottom: 0; }
  thead th {
    position: sticky; top: 0;
    background: var(--code-bg, #f6f8fa);
    font-weight: 600;
    color: var(--text-color, #24292f);
  }
  tbody tr:nth-child(even) td { background: color-mix(in srgb, var(--code-bg, #f6f8fa) 45%, transparent); }
</style>
</head>
<body>
<div class="content"><div class="csv-view">`;

  let body: string;
  if (table.header.length === 0 && table.rows.length === 0) {
    body = '<p class="csv-empty">这份文件是空的。</p>';
  } else {
    const hint = table.truncated
      ? `<p class="csv-hint">共 ${table.totalRows} 行数据，这里只显示前 ${CSV_PREVIEW_ROW_LIMIT} 行；要看全部请点「源码」。</p>`
      : '';
    const headerHtml = cells(table.header, table.columnCount, 'th');
    const rowsHtml = table.rows.map((row) => cells(row, table.columnCount, 'td')).join('\n');
    body = `${hint}<div class="csv-scroll"><table><thead>${headerHtml}</thead><tbody>${rowsHtml}</tbody></table></div>`;
  }

  return `${head}${body}</div></div>
</body>
</html>`;
}
