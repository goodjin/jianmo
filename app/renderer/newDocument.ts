import { parseNewDocumentResult } from '../electron/newDocument';

export type { NewDocumentIpcResult } from '../electron/newDocument';

/** 主进程新建文档回包是 unknown，进 UI 前先收敛成可渲染结构。 */
export function parseNewDocument(raw: unknown): { ok: boolean; path: string; error: string } {
  return parseNewDocumentResult(raw);
}
