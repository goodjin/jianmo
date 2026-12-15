import type { InjectionKey, Ref } from 'vue';
import type { FileTreeEntry } from '../electron/fileTreeModel';

/** 递归节点共用的树状态。展开表和缓存都是响应式对象，子节点直接改。 */
export interface FileTreeContext {
  activePath: Ref<string>;
  /** 当前选中的文件/文件夹路径（右键或单击行设置，空串表示没有选中）。 */
  selectedPath: Ref<string>;
  selectPath: (path: string) => void;
  expanded: Record<string, boolean>;
  cache: Record<string, FileTreeEntry[] | undefined>;
  loading: Record<string, boolean>;
  errors: Record<string, string>;
  toggleDir: (dir: string) => void;
  openFile: (file: string) => void;
  renamingPath: Ref<string>;
  renameDraft: Ref<string>;
  renameError: Ref<string>;
  openFileMenu: (entry: FileTreeEntry, x: number, y: number) => void;
  setRenameDraft: (value: string) => void;
  commitRename: () => void;
  cancelRename: () => void;
  /** 正在新建文档的目录路径（'' 表示没有），新建行渲染在它最上面。 */
  creatingPath: Ref<string>;
  createDraft: Ref<string>;
  createError: Ref<string>;
  beginCreateInDir: (dir: string) => void;
  commitCreate: () => void;
  cancelCreate: () => void;
}

export const FileTreeKey: InjectionKey<FileTreeContext> = Symbol('fileTree');
