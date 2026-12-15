/**
 * 新建空文件的落盘动作：原子创建，绝不覆盖任何已有文件。
 * 只碰 fs；目标目录是否存在由调用方（主进程）先校验。
 */
import * as fs from 'fs';

export interface CreateEmptyFileResult {
  ok: boolean;
  path: string;
  error: string;
}

/**
 * 用 O_EXCL（wx）创建空文件。文件已存在时 fs 抛 EEXIST，这里收敛成一句能显示的说明，
 * 原文件一个字节都不动。其它错误（权限、路径是目录等）同样不外抛。
 */
export function createEmptyFile(filePath: string): CreateEmptyFileResult {
  const target = String(filePath ?? '').trim();
  if (!target) return { ok: false, path: '', error: '没有目标路径' };
  try {
    const fd = fs.openSync(target, 'wx', 0o644);
    fs.closeSync(fd);
    return { ok: true, path: target, error: '' };
  } catch (error) {
    const code =
      error && typeof error === 'object' ? String((error as { code?: unknown }).code ?? '') : '';
    if (code === 'EEXIST') return { ok: false, path: target, error: '这里已经有一个同名文件' };
    if (code === 'EISDIR') return { ok: false, path: target, error: '这个路径是一个文件夹' };
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, path: target, error: '没有权限在这里新建文件' };
    if (code === 'ENOTDIR') return { ok: false, path: target, error: '目标路径的上一级不是文件夹' };
    const detail = error instanceof Error ? error.message.trim() : '';
    return { ok: false, path: target, error: detail || '新建文件失败' };
  }
}

/** 目标目录必须「已经存在且是文件夹」，否则给一句能显示的说明（不 mkdir）。 */
export function ensureDirectoryExists(dirPath: string): { ok: true } | { ok: false; error: string } {
  const target = String(dirPath ?? '').trim();
  if (!target) return { ok: false, error: '没有目标文件夹' };
  try {
    const stat = fs.statSync(target);
    if (!stat.isDirectory()) return { ok: false, error: '目标路径不是一个文件夹' };
    return { ok: true };
  } catch (error) {
    const code =
      error && typeof error === 'object' ? String((error as { code?: unknown }).code ?? '') : '';
    if (code === 'ENOENT') return { ok: false, error: '这个文件夹已经不在了' };
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, error: '没有权限读取这个文件夹' };
    const detail = error instanceof Error ? error.message.trim() : '';
    return { ok: false, error: detail || '找不到目标文件夹' };
  }
}
