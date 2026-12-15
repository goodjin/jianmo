/**
 * 文件信息的纯整形：把 fs.stat 的结果（或错误）收敛成弹窗要展示的形状。
 * 不碰 fs、不碰 electron；真正读盘由调用方做（见 main.ts 的 app:file-info）。
 */
import { fileExtension } from './documentKind';

export interface FileInfoOk {
  ok: true;
  path: string;
  name: string;
  kind: 'dir' | 'file';
  /** 文件可展示的扩展名（没有扩展名时为空）；文件夹恒为空 */
  extension: string;
  /** 文件展示的大小文案；文件夹不显示大小 */
  sizeLabel: string;
  modifiedLabel: string;
}

export interface FileInfoErr {
  ok: false;
  path: string;
  error: string;
}

export type FileInfoResult = FileInfoOk | FileInfoErr;

/** 字节数换成易读文案。1024 以下直接 B；往上按 1024 步进。 */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = Math.round(value);
  const text = value >= 100 || rounded >= 100 ? String(rounded) : value.toFixed(1);
  return `${text} ${units[unitIndex]}`;
}

/** 修改时间换成本地时间文案。无效时间给空串。 */
export function formatFileTime(mtimeMs: number | null | undefined): string {
  if (mtimeMs === null || mtimeMs === undefined || !Number.isFinite(mtimeMs)) return '';
  const d = new Date(mtimeMs);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 文件名的最后一段。整条路径没有分隔符时原样返回。 */
export function baseNameOf(filePath: string): string {
  const parts = String(filePath ?? '').split(/[/\\]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : String(filePath ?? '');
}

/**
 * stat 结果整形。文件夹不给大小；文件给大小与本地修改时间。
 * 扩展名复用 documentKind 的口径（最后一段、点不在首位）。
 */
export function shapeFileInfo(args: {
  path: string;
  isDirectory: boolean;
  size?: number;
  mtimeMs?: number | null;
}): FileInfoResult {
  const target = String(args.path ?? '').trim();
  if (!target) return { ok: false, path: '', error: '没有这个路径' };
  if (args.isDirectory) {
    return {
      ok: true,
      path: target,
      name: baseNameOf(target) || target,
      kind: 'dir',
      extension: '',
      sizeLabel: '',
      modifiedLabel: formatFileTime(args.mtimeMs),
    };
  }
  return {
    ok: true,
    path: target,
    name: baseNameOf(target) || target,
    kind: 'file',
    extension: fileExtension(baseNameOf(target)),
    sizeLabel: formatFileSize(args.size ?? 0),
    modifiedLabel: formatFileTime(args.mtimeMs),
  };
}

/** stat 抛错时给一句能显示的说明，保留错误码便于排查。 */
export function fileInfoError(error: unknown, filePath: string): string {
  const code =
    error && typeof error === 'object' ? String((error as { code?: unknown }).code ?? '') : '';
  const detail = error instanceof Error ? error.message.trim() : '';
  if (code === 'ENOENT') return '这个文件已经不在了';
  if (code === 'EACCES') return '没有权限读取这个文件';
  const name = baseNameOf(filePath) || filePath;
  return detail || `读取不到「${name}」的信息`;
}
