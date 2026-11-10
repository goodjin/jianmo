/**
 * 文件夹改名后，把它自己以及下面所有路径换成新前缀。
 * 纯函数，不碰磁盘。`/docs` 不会误伤 `/docs-other`。
 */
import { isPathUnderRoot } from './fileTreeModel';

function stripTrail(p: string): string {
  if (p.length <= 1) return p;
  const t = p.replace(/[/\\]+$/, '');
  if (/^[A-Za-z]:$/.test(t)) return p.slice(0, 3);
  return t || p;
}

function sepOf(p: string): string {
  return p.includes('\\') && !p.includes('/') ? '\\' : '/';
}

/** 根自身以分隔符结尾（`/`、`C:\`）时拼接不再补一个。 */
function joinUnder(root: string, tail: string, sep: string): string {
  return (root.endsWith(sep) ? root : root + sep) + tail;
}

export function relocatePath(filePath: string, fromDir: string, toDir: string): string {
  const file = String(filePath ?? '');
  const from = String(fromDir ?? '').trim();
  const to = String(toDir ?? '').trim();
  if (!file || !from || !to || from === to) return file;
  if (!isPathUnderRoot(from, file)) return file;
  const f = stripTrail(file);
  const r = stripTrail(from);
  const sep = sepOf(r);
  const tail = f === r ? '' : f.slice(joinUnder(r, '', sep).length);
  const base = stripTrail(to);
  return tail ? joinUnder(base, tail, sepOf(base)) : base;
}
