import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createEmptyFile, ensureDirectoryExists } from './createEmptyFile';

const dirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markly-newdoc-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('createEmptyFile（真实临时目录，原子新建不覆盖）', () => {
  it('在已存在的目录里建空文件，内容为空', () => {
    const dir = tmpDir();
    const result = createEmptyFile(path.join(dir, '未命名.md'));
    expect(result.ok).toBe(true);
    expect(result.path).toBe(path.join(dir, '未命名.md'));
    expect(fs.readFileSync(path.join(dir, '未命名.md'), 'utf8')).toBe('');
  });

  it('同名文件已存在时返回错误，且原文件一个字节都不动', () => {
    const dir = tmpDir();
    const target = path.join(dir, '未命名.md');
    fs.writeFileSync(target, '重要内容，不能丢', 'utf8');
    const before = fs.readFileSync(target);
    const result = createEmptyFile(target);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('同名');
    expect(fs.readFileSync(target)).toEqual(before);
    expect(fs.readFileSync(target, 'utf8')).toBe('重要内容，不能丢');
  });

  it('目标是文件夹时不覆盖，给出可读错误', () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, '子目录'));
    const result = createEmptyFile(path.join(dir, '子目录'));
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(fs.statSync(path.join(dir, '子目录')).isDirectory()).toBe(true);
  });

  it('目标目录不存在时 ENOENT 由 createEmptyFile 之外的目录校验负责', () => {
    const dir = path.join(tmpDir(), 'gone');
    // createEmptyFile 只管文件本身：路径不存在时 openSync 抛 ENOENT，收敛成错误
    const result = createEmptyFile(path.join(dir, 'a.md'));
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });
});

describe('ensureDirectoryExists（目录必须已存在，不 mkdir）', () => {
  it('目录存在且是文件夹时通过', () => {
    const dir = tmpDir();
    expect(ensureDirectoryExists(dir)).toEqual({ ok: true });
  });

  it('目录不存在时返回可读错误，且不创建它', () => {
    const dir = path.join(tmpDir(), 'nope');
    const result = ensureDirectoryExists(dir);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('不在了');
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('路径是文件时返回可读错误', () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'f.txt'), 'x', 'utf8');
    const result = ensureDirectoryExists(path.join(dir, 'f.txt'));
    expect(result.ok).toBe(false);
    expect(result.error).toContain('文件夹');
  });
});
