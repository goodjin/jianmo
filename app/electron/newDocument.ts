/**
 * 新建空文档的纯逻辑：只判断名字、拼目标路径，不碰 fs、不碰 electron。
 * 要求目标目录已存在（不建目录）；写空文件由主进程按返回的 plan 执行。
 */

/** 只检查名字：空名、`.` / `..`、带斜杠一律拒绝。 */
export function planNewDocument(dirPath: string, name: string): { ok: true; path: string } | { ok: false; error: string } {
  const dir = String(dirPath ?? '').trim();
  const clean = String(name ?? '').trim();
  if (!dir) return { ok: false, error: '没有目标文件夹' };
  if (!clean || clean === '.' || clean === '..') return { ok: false, error: '文件名无效' };
  if (/[/\\]/.test(clean)) return { ok: false, error: '文件名不能包含斜杠' };
  return { ok: true, path: joinPath(dir, clean) };
}

function joinPath(dir: string, name: string): string {
  return dir.endsWith('/') || dir.endsWith('\\') ? dir + name : `${dir}/${name}`;
}

export interface NewDocumentIpcResult {
  ok: boolean;
  path: string;
  error: string;
}

/** 主进程回包是 unknown。失败时一定带一句能显示的说明。 */
export function parseNewDocumentResult(raw: unknown): NewDocumentIpcResult {
  if (!raw || typeof raw !== 'object') return { ok: false, path: '', error: '新建文件失败' };
  const obj = raw as Record<string, unknown>;
  const ok = obj.ok === true;
  const path = typeof obj.path === 'string' ? obj.path : '';
  const error = typeof obj.error === 'string' ? obj.error.trim() : '';
  return { ok, path, error: ok ? '' : error || '新建文件失败' };
}
