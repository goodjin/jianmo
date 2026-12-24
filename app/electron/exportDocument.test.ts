import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  electronPdfOptions,
  ensureExportExtension,
  exportBaseName,
  exportMarkdownDocument,
  parseExportResult,
  suggestExportPath,
  type ElectronPdfPrintOptions,
} from './exportDocument';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markly-export-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const pdfConfig = {
  format: 'A4' as const,
  margin: { top: 25, right: 20, bottom: 25, left: 20 },
  displayHeaderFooter: true,
};

describe('导出路径', () => {
  it('用源文件名做默认名，空白文档叫 Markly', () => {
    expect(exportBaseName('/docs/笔记.md')).toBe('笔记');
    expect(exportBaseName(null)).toBe('Markly');
    expect(suggestExportPath('/docs/笔记.md', 'pdf', '/home/docs')).toBe(path.join('/docs', '笔记.pdf'));
    expect(suggestExportPath('', 'html', '/home/docs')).toBe(path.join('/home/docs', 'Markly.html'));
    expect(exportBaseName('/docs/notes.txt')).toBe('notes');
    expect(suggestExportPath('/docs/notes.txt', 'pdf', '/home/docs')).toBe(path.join('/docs', 'notes.pdf'));
  });

  it('缺扩展名就补上，html 与 pdf 互相切换时替换', () => {
    expect(ensureExportExtension('/out/a', 'pdf')).toBe('/out/a.pdf');
    expect(ensureExportExtension('/out/a.HTML', 'html')).toBe('/out/a.HTML');
    expect(ensureExportExtension('/out/a.html', 'pdf')).toBe('/out/a.pdf');
    expect(ensureExportExtension('/out/a.pdf', 'html')).toBe('/out/a.html');
    expect(ensureExportExtension('/out/report.v2', 'pdf')).toBe('/out/report.v2.pdf');
  });

  it('毫米页边距换成英寸，非法纸张退回 A4', () => {
    const opts = electronPdfOptions(pdfConfig);
    expect(opts.pageSize).toBe('A4');
    expect(opts.printBackground).toBe(true);
    expect(opts.margins.top).toBeCloseTo(25 / 25.4, 3);
    expect(opts.margins.right).toBeCloseTo(20 / 25.4, 3);
    expect(opts.headerTemplate).toContain('Markly');
    expect(opts.footerTemplate).toContain('pageNumber');

    const fallback = electronPdfOptions({
      format: 'Tabloid',
      margin: { top: -1, right: Number.NaN, bottom: 10, left: 10 },
      displayHeaderFooter: false,
    });
    expect(fallback.pageSize).toBe('A4');
    expect(fallback.displayHeaderFooter).toBe(false);
    expect(fallback.margins.top).toBeCloseTo(25 / 25.4, 3);
  });
});

describe('parseExportResult', () => {
  it('成功、取消、失败三条路径都认', () => {
    expect(parseExportResult({ ok: true, path: '/a.pdf', format: 'pdf' })).toEqual({
      ok: true,
      path: '/a.pdf',
      format: 'pdf',
    });
    expect(parseExportResult({ ok: false, cancelled: true })).toEqual({ ok: false, cancelled: true });
    expect(parseExportResult({ ok: false, error: ' 磁盘满 ' })).toEqual({ ok: false, error: '磁盘满' });
    expect(parseExportResult(null)).toEqual({ ok: false, error: '导出失败' });
  });
});

describe('exportMarkdownDocument', () => {
  it('HTML 写出真实正文，并把文档目录里的图片拷到输出旁', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'pic.png'), TINY_PNG);
    const out = path.join(dir, 'out', '笔记');
    const written = await exportMarkdownDocument({
      format: 'html',
      markdown: '# 导出标题\n\n一段正文。\n\n![图](pic.png)\n',
      tabKind: 'doc',
      sourcePath: path.join(dir, '笔记.md'),
      outputPath: out,
      documentDir: dir,
      includeToc: true,
      htmlTheme: 'default',
      copyLocalImages: true,
      mermaidScriptBundling: 'embedded',
      pdf: pdfConfig,
      printPdf: vi.fn(),
    });

    expect(written).toBe(`${out}.html`);
    const html = fs.readFileSync(written, 'utf-8');
    expect(html).toContain('导出标题');
    expect(html).toContain('一段正文');
    expect(html).not.toContain('src="pic.png"');
    expect(fs.existsSync(path.join(dir, 'out', 'markly-html-assets', 'pic.png'))).toBe(true);
  });

  it('PDF 把打印向 HTML 和页边距交给 printPdf，本地图片内联进 HTML', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'pic.png'), TINY_PNG);
    const seen: { html: string; outputPath: string; options: ElectronPdfPrintOptions }[] = [];
    const written = await exportMarkdownDocument({
      format: 'pdf',
      markdown: '# 导出标题\n\n一段正文。\n\n![图](pic.png)\n',
      tabKind: 'doc',
      sourcePath: path.join(dir, '笔记.md'),
      outputPath: path.join(dir, '笔记.html'),
      documentDir: dir,
      includeToc: true,
      htmlTheme: 'default',
      copyLocalImages: false,
      mermaidScriptBundling: 'embedded',
      pdf: pdfConfig,
      printPdf: async (html, outputPath, options) => {
        seen.push({ html, outputPath, options });
      },
    });

    expect(written).toBe(path.join(dir, '笔记.pdf'));
    expect(seen).toHaveLength(1);
    expect(seen[0].outputPath).toBe(written);
    expect(seen[0].html).toContain('导出标题');
    expect(seen[0].html).toContain('一段正文');
    expect(seen[0].html).toContain('markly-export-print-friendly');
    expect(seen[0].html).toContain('data:image/png;base64,');
    expect(seen[0].options.pageSize).toBe('A4');
    expect(seen[0].options.margins.top).toBeCloseTo(25 / 25.4, 3);
  });

  it('普通文本导出仍是原文，井号不会变成标题', async () => {
    const dir = tempDir();
    const out = path.join(dir, 'notes.html');
    const written = await exportMarkdownDocument({
      format: 'html',
      markdown: '# 不是标题\n\n<script>alert(1)</script>',
      tabKind: 'doc',
      sourcePath: path.join(dir, 'notes.txt'),
      outputPath: out,
      documentDir: dir,
      includeToc: true,
      htmlTheme: 'default',
      copyLocalImages: false,
      mermaidScriptBundling: 'embedded',
      pdf: pdfConfig,
      printPdf: vi.fn(),
    });
    const html = fs.readFileSync(written, 'utf8');
    expect(html).toContain('class="plain-text"');
    expect(html).toContain('# 不是标题');
    expect(html).not.toContain('<h1');
    expect(html).toContain('&lt;script&gt;');
  });

  it('SVG 导出仍是独立图片，不把源码作为 HTML 执行', async () => {
    const dir = tempDir();
    const markdown = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>';
    const written = await exportMarkdownDocument({
      format: 'html',
      markdown,
      tabKind: 'doc',
      sourcePath: path.join(dir, 'icon.svg'),
      outputPath: path.join(dir, 'icon.html'),
      documentDir: dir,
      includeToc: false,
      htmlTheme: 'default',
      copyLocalImages: false,
      mermaidScriptBundling: 'embedded',
      pdf: pdfConfig,
      printPdf: vi.fn(),
    });
    const html = fs.readFileSync(written, 'utf8');
    expect(html).toContain('data:image/svg+xml;base64,' + Buffer.from(markdown).toString('base64'));
    expect(html).not.toContain('<svg');
  });

  it('CSV 导出成表格，逗号不会被当成 Markdown 正文', async () => {
    const dir = tempDir();
    const written = await exportMarkdownDocument({
      format: 'html',
      markdown: 'name,age\nAlice,30\nBob,25\n',
      tabKind: 'doc',
      sourcePath: path.join(dir, 'data.csv'),
      outputPath: path.join(dir, 'data.html'),
      documentDir: dir,
      includeToc: true,
      htmlTheme: 'default',
      copyLocalImages: false,
      mermaidScriptBundling: 'embedded',
      pdf: pdfConfig,
      printPdf: vi.fn(),
    });
    const html = fs.readFileSync(written, 'utf8');
    expect(html).toContain('csv-scroll');
    expect(html).toContain('<thead');
    expect(html).toContain('Alice');
    expect(html).not.toContain('class="plain-text"');
  });

  it('HTML 网页导出成静态页面，脚本去掉但标题正文保留', async () => {
    const dir = tempDir();
    const written = await exportMarkdownDocument({
      format: 'html',
      markdown:
        '<!DOCTYPE html><html><head><title>页面</title></head><body><h1>标题</h1><p>正文</p><script>alert(1)</script></body></html>',
      tabKind: 'doc',
      sourcePath: path.join(dir, 'page.html'),
      outputPath: path.join(dir, 'page.html'),
      documentDir: dir,
      includeToc: true,
      htmlTheme: 'default',
      copyLocalImages: false,
      mermaidScriptBundling: 'embedded',
      pdf: pdfConfig,
      printPdf: vi.fn(),
    });
    const html = fs.readFileSync(written, 'utf8');
    expect(html).toContain('<h1');
    expect(html).toContain('标题');
    expect(html).not.toContain('alert(1)');
    expect(html).not.toContain('class="plain-text"');
  });

  it('HTML 网页导出 PDF 时同样先清掉脚本', async () => {
    const dir = tempDir();
    const printPdf = vi.fn();
    await exportMarkdownDocument({
      format: 'pdf',
      markdown: '<p>正文</p><script>bad()</script>',
      tabKind: 'doc',
      sourcePath: path.join(dir, 'page.html'),
      outputPath: path.join(dir, 'page.pdf'),
      documentDir: dir,
      includeToc: true,
      htmlTheme: 'default',
      copyLocalImages: false,
      mermaidScriptBundling: 'embedded',
      pdf: pdfConfig,
      printPdf,
    });
    const printed = String(printPdf.mock.calls[0]?.[0]);
    expect(printed).toContain('正文');
    expect(printed).not.toContain('bad()');
  });

  it('设置页拒绝导出，也不会去写文件', async () => {
    const printPdf = vi.fn();
    await expect(
      exportMarkdownDocument({
        format: 'html',
        markdown: '# 设置',
        tabKind: 'settings',
        sourcePath: null,
        outputPath: path.join(tempDir(), 'x.html'),
        documentDir: '',
        includeToc: false,
        htmlTheme: 'default',
        copyLocalImages: false,
        mermaidScriptBundling: 'embedded',
        pdf: pdfConfig,
        printPdf,
      })
    ).rejects.toThrow('设置页不能导出');
    expect(printPdf).not.toHaveBeenCalled();
  });
});
