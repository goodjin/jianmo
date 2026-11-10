import { describe, expect, it } from 'vitest';
import { fileIconKey, iconShape, type FileIconKey } from './fileIcon';

describe('fileIconKey', () => {
  it('文件夹一律是 folder，不看名字后缀', () => {
    expect(fileIconKey({ name: 'docs', path: '/docs', kind: 'dir' })).toBe('folder');
    expect(fileIconKey({ name: 'my.markdown.notes', path: '/x/my.markdown.notes', kind: 'dir' })).toBe(
      'folder'
    );
  });

  it('Markdown 家族认 markdown 图标', () => {
    for (const name of ['a.md', 'a.markdown', 'a.mdx', 'a.mkd', 'README.md']) {
      expect(fileIconKey({ name, path: `/x/${name}`, kind: 'file' })).toBe('markdown');
    }
  });

  it('JSON / JSONL 与数据格式认 data 图标', () => {
    for (const name of ['a.json', 'a.geojson', 'a.jsonl', 'a.ndjson']) {
      expect(fileIconKey({ name, path: `/x/${name}`, kind: 'file' })).toBe('data');
    }
  });

  it('CSV / TSV 表格认 table 图标', () => {
    for (const name of ['a.csv', 'a.tsv']) {
      expect(fileIconKey({ name, path: `/x/${name}`, kind: 'file' })).toBe('table');
    }
  });

  it('HTML 网页认 html 图标', () => {
    for (const name of ['a.html', 'a.htm', 'a.xhtml']) {
      expect(fileIconKey({ name, path: `/x/${name}`, kind: 'file' })).toBe('html');
    }
  });

  it('图片认 image 图标', () => {
    for (const name of ['a.png', 'a.jpg', 'a.jpeg', 'a.gif', 'a.webp', 'a.svg', 'a.bmp', 'a.ico', 'a.avif']) {
      expect(fileIconKey({ name, path: `/x/${name}`, kind: 'file' })).toBe('image');
    }
  });

  it('代码与脚本认 code 图标', () => {
    for (const name of [
      'a.ts', 'a.tsx', 'a.js', 'a.jsx', 'a.vue', 'a.svelte',
      'a.py', 'a.go', 'a.rs', 'a.java', 'a.c', 'a.cpp', 'a.h',
      'a.cs', 'a.php', 'a.rb', 'a.swift', 'a.kt', 'a.sh', 'a.sql',
      'a.css', 'a.scss', 'a.less', 'a.lua', 'a.dart',
    ]) {
      expect(fileIconKey({ name, path: `/x/${name}`, kind: 'file' })).toBe('code');
    }
  });

  it('配置与工程文件认 config 图标', () => {
    for (const name of [
      'a.yaml', 'a.yml', 'a.toml', 'a.ini', 'a.env',
      'Makefile', 'Dockerfile', '.gitignore', '.editorconfig',
      'package.json', 'tsconfig.json', '.bashrc',
    ]) {
      expect(fileIconKey({ name, path: `/x/${name}`, kind: 'file' })).toBe('config');
    }
  });

  it('其它文本与无扩展名文件退回 text 图标', () => {
    for (const name of ['notes.txt', 'README', 'LICENSE', 'a.log', 'a.rst', 'a.unknownext']) {
      expect(fileIconKey({ name, path: `/x/${name}`, kind: 'file' })).toBe('text');
    }
  });

  it('扩展名大小写无关，路径带目录也认', () => {
    expect(fileIconKey({ name: 'A.MD', path: '/x/y/A.MD', kind: 'file' })).toBe('markdown');
    expect(fileIconKey({ name: 'Report.HTML', path: '/p/q/Report.HTML', kind: 'file' })).toBe('html');
  });

  it('返回的所有键都在已知集合里', () => {
    const keys: FileIconKey[] = ['folder', 'markdown', 'data', 'table', 'html', 'image', 'code', 'config', 'text'];
    for (const name of ['a.md', 'a.json', 'a.csv', 'a.html', 'a.png', 'a.ts', 'a.yaml', 'a.txt', 'x', 'dir']) {
      const kind = name === 'dir' ? 'dir' : 'file';
      const key = fileIconKey({ name, path: `/x/${name}`, kind });
      expect(keys).toContain(key);
    }
  });

  it('九种图标形状互不相同，且都不是空串', () => {
    // FileTreeNode 按键取形；这里从组件里导出的映射核对，避免两种类型画出同一个形状。
    const keys: FileIconKey[] = ['folder', 'markdown', 'data', 'table', 'html', 'image', 'code', 'config', 'text'];
    const shapes = keys.map((k) => iconShape(k));
    for (const shape of shapes) expect(shape.trim()).not.toBe('');
    expect(new Set(shapes).size).toBe(keys.length);
  });
});
