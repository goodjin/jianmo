/// <reference path="./jsdom.d.ts" />
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { buildCsvPreviewHtml, parseDelimited, CSV_PREVIEW_ROW_LIMIT } from './csvView';

function doc(html: string): Document {
  return new JSDOM(html).window.document;
}

describe('parseDelimited', () => {
  it('按逗号拆，首行是表头，行列不齐不报错', () => {
    const table = parseDelimited('name,age,city\nAlice,30,Beijing\nBob,25\n', ',');
    expect(table.header).toEqual(['name', 'age', 'city']);
    expect(table.rows).toEqual([
      ['Alice', '30', 'Beijing'],
      ['Bob', '25'],
    ]);
    expect(table.totalRows).toBe(2);
  });

  it('制表符分隔时按 TSV 拆，字段里的逗号不拆', () => {
    const table = parseDelimited('name\tnote\nAlice\ta,b\n', '\t');
    expect(table.header).toEqual(['name', 'note']);
    expect(table.rows).toEqual([['Alice', 'a,b']]);
  });

  it('引号字段里的逗号、换行、双写引号', () => {
    const table = parseDelimited('name,note\n"Alice, A.","line1\nline2","say ""hi"""\n', ',');
    expect(table.header).toEqual(['name', 'note']);
    expect(table.rows).toEqual([['Alice, A.', 'line1\nline2', 'say "hi"']]);
    expect(table.columnCount).toBe(3);
  });

  it('CRLF 与 BOM 都吃掉，末尾空行不变成一行', () => {
    const table = parseDelimited('\uFEFFa,b\r\n1,2\r\n\r\n', ',');
    expect(table.header).toEqual(['a', 'b']);
    expect(table.rows).toEqual([['1', '2']]);
    expect(table.totalRows).toBe(1);
  });

  it('列数不齐时以最宽的一行为准，短行补空格', () => {
    const table = parseDelimited('a,b\n1,2,3,4\n5\n', ',');
    expect(table.columnCount).toBe(4);
    expect(table.rows).toEqual([
      ['1', '2', '3', '4'],
      ['5'],
    ]);
  });

  it('空文件返回空表，不抛错', () => {
    const table = parseDelimited('', ',');
    expect(table.header).toEqual([]);
    expect(table.rows).toEqual([]);
    expect(table.columnCount).toBe(0);
    expect(table.totalRows).toBe(0);
  });

  it('没有闭合的引号不崩，按已读到的内容收尾', () => {
    const table = parseDelimited('a,b\n"未闭合,2\n', ',');
    expect(table.header).toEqual(['a', 'b']);
    expect(table.rows[0]![0]).toContain('未闭合');
  });

  it('超过预览上限只取前 2000 行，但记下总行数', () => {
    const lines = ['h1,h2'];
    for (let i = 0; i < CSV_PREVIEW_ROW_LIMIT + 5; i += 1) lines.push(`${i},x`);
    const table = parseDelimited(lines.join('\n'), ',');
    expect(table.totalRows).toBe(CSV_PREVIEW_ROW_LIMIT + 5);
    expect(table.rows).toHaveLength(CSV_PREVIEW_ROW_LIMIT);
    expect(table.truncated).toBe(true);
  });
});

describe('buildCsvPreviewHtml', () => {
  it('画出表格：首行 thead，数据进 tbody，表格外层可横向滚动', () => {
    const html = buildCsvPreviewHtml('name,age\nAlice,30\nBob,25\n', 'csv');
    const d = doc(html);
    expect(d.querySelector('.csv-scroll table')).not.toBeNull();
    const th = [...d.querySelectorAll('thead th')].map((n) => n.textContent);
    const td = [...d.querySelectorAll('tbody td')].map((n) => n.textContent);
    expect(th).toEqual(['name', 'age']);
    expect(td).toEqual(['Alice', '30', 'Bob', '25']);
    expect(d.querySelectorAll('tbody tr')).toHaveLength(2);
  });

  it('单元格里的 HTML 被转义，不会在预览里执行', () => {
    const html = buildCsvPreviewHtml('x\n<script>alert(1)</script>\n', 'csv');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>alert');
  });

  it('超过上限时顶部写明总行数并提示去看源码', () => {
    const lines = ['h1,h2'];
    for (let i = 0; i < CSV_PREVIEW_ROW_LIMIT + 5; i += 1) lines.push(`${i},x`);
    const d = doc(buildCsvPreviewHtml(lines.join('\n'), 'csv'));
    expect(d.querySelectorAll('tbody tr')).toHaveLength(CSV_PREVIEW_ROW_LIMIT);
    const hint = d.querySelector('.csv-hint')?.textContent ?? '';
    expect(hint).toContain(String(CSV_PREVIEW_ROW_LIMIT + 5));
    expect(hint).toContain('源码');
  });

  it('TSV 用制表符拆列，逗号留在单元格里', () => {
    const d = doc(buildCsvPreviewHtml('a\tb\n1,2\t3\n', 'tsv'));
    const td = [...d.querySelectorAll('tbody td')].map((n) => n.textContent);
    expect(td).toEqual(['1,2', '3']);
  });

  it('空文件给一句空提示，不画空表', () => {
    const d = doc(buildCsvPreviewHtml('', 'csv'));
    expect(d.querySelector('table')).toBeNull();
    expect(d.querySelector('.csv-empty')).not.toBeNull();
  });
});
