/**
 * 「查看文件信息」弹窗内容的纯整形：把主进程回包（unknown）收敛成可渲染结构。
 * 真正读盘由主进程 app:file-info 做（见 electron/fileInfo.ts）。
 */
import type { FileInfoResult } from '../electron/fileInfo';

export type { FileInfoResult } from '../electron/fileInfo';

/** 主进程回包形状。失败时 ok 为 false 并带一句能显示的说明。 */
interface RawInfo {
  ok?: unknown;
  path?: unknown;
  name?: unknown;
  kind?: unknown;
  extension?: unknown;
  sizeLabel?: unknown;
  modifiedLabel?: unknown;
  error?: unknown;
}

/** 进 UI 前丢掉缺字段的回包；失败也收敛成 { ok:false, error }。 */
export function parseFileInfoResult(raw: unknown): FileInfoResult {
  if (!raw || typeof raw !== 'object') return { ok: false, path: '', error: '读取不到文件信息' };
  const obj = raw as RawInfo;
  const ok = obj.ok === true;
  const path = typeof obj.path === 'string' ? obj.path : '';
  if (!ok) {
    const error = typeof obj.error === 'string' ? obj.error.trim() : '';
    return { ok: false, path, error: error || '读取不到文件信息' };
  }
  return {
    ok: true,
    path,
    name: typeof obj.name === 'string' && obj.name ? obj.name : path,
    kind: obj.kind === 'dir' ? 'dir' : 'file',
    extension: typeof obj.extension === 'string' ? obj.extension : '',
    sizeLabel: typeof obj.sizeLabel === 'string' ? obj.sizeLabel : '',
    modifiedLabel: typeof obj.modifiedLabel === 'string' ? obj.modifiedLabel : '',
  };
}
