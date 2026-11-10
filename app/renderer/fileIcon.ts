/**
 * 文件树里每行名字前面的图标该画哪个。纯函数：只按文件名 / 类型判断，不碰界面。
 *
 * 分类尽量复用 documentKind.ts 已有的扩展名名单（Markdown、JSON、HTML），
 * 再补上图片、代码、配置这些文件树里常见的后缀。认不出的都退回 text。
 * 单色设计：图标只给一个键，具体形状与配色由 FileTreeNode 的 SVG 决定。
 */
import { fileExtension } from '../electron/documentKind';
import { MARKDOWN_EXTENSIONS } from '../electron/documentKind';
import { HTML_EXTENSIONS } from '../electron/documentKind';
import { JSON_TREE_EXTENSIONS, JSONL_EXTENSIONS } from '../electron/documentKind';

export type FileIconKey =
  | 'folder'
  | 'markdown'
  | 'data'
  | 'table'
  | 'html'
  | 'image'
  | 'code'
  | 'config'
  | 'text';

/** 图片后缀。svg 既是图片也是矢量图标，文件树里按图片画。 */
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'tif', 'tiff', 'svg'] as const;

/** 表格后缀：分隔符只按扩展名定，和预览一致。 */
const TABLE_EXTENSIONS = ['csv', 'tsv'] as const;

/** 代码 / 脚本后缀。样式文件也归这里（它们是给机器读的工程文件）。 */
const CODE_EXTENSIONS = [
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte',
  'py', 'go', 'rs', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cc', 'cpp',
  'hpp', 'cs', 'php', 'rb', 'pl', 'pm', 'lua', 'dart', 'r', 'scala',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql', 'graphql', 'proto', 'ex', 'exs',
  'css', 'scss', 'sass', 'less', 'styl',
] as const;

/**
 * 配置 / 工程文件。既含后缀（yaml/toml…），也含一批没有扩展名的约定文件名
 * （Makefile、Dockerfile、.gitignore…），后者按整名认，大小写不敏感。
 */
const CONFIG_EXTENSIONS = ['yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'properties', 'editorconfig'] as const;
const CONFIG_NAMES = new Set([
  'makefile', 'dockerfile', 'cmakelists.txt', '.gitignore', '.gitattributes',
  '.editorconfig', '.npmrc', '.nvmrc', '.env', '.bashrc', '.zshrc', '.bash_profile',
  '.profile', '.prettierignore', '.prettierrc', '.eslintrc', '.babelrc',
  'procfile', 'gemfile', 'rakefile', 'vagrantfile', 'brewfile', 'podfile',
]);

/** 虽然是 JSON，但约定俗成是配置文件的那些名字。 */
const JSON_CONFIG_NAMES = new Set([
  'package.json', 'package-lock.json', 'tsconfig.json', 'jsconfig.json',
  'composer.json', '.eslintrc.json', '.prettierrc.json',
]);

const MARKDOWN_SET = new Set<string>(MARKDOWN_EXTENSIONS);
const DATA_SET = new Set<string>([...JSON_TREE_EXTENSIONS, ...JSONL_EXTENSIONS]);
const HTML_SET = new Set<string>(HTML_EXTENSIONS);
const IMAGE_SET = new Set<string>(IMAGE_EXTENSIONS);
const TABLE_SET = new Set<string>(TABLE_EXTENSIONS);
const CODE_SET = new Set<string>(CODE_EXTENSIONS);
const CONFIG_EXT_SET = new Set<string>(CONFIG_EXTENSIONS);

/**
 * 单色 16×16 线性图标的形状。currentColor 让图标跟随文字色，深色主题自动适配。
 * 九种形状必须互不相同，否则两种类型在树里看不出差别。
 */
const ICON_PATHS: Record<FileIconKey, string> = {
  folder: '<path d="M1.5 3.5A1 1 0 0 1 2.5 2.5h3l1.5 2h6.5a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>',
  markdown: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M4 11V5l2 2.5L8 5v6M11.5 5v4.5M11.5 9.5l1.5-1.5" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>',
  data: '<ellipse cx="8" cy="4" rx="5.5" ry="2" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M2.5 4v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2" fill="none" stroke="currentColor" stroke-width="1.1"/>',
  table: '<rect x="1.5" y="2.5" width="13" height="11" rx="1" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M1.5 6h13M1.5 9.5h13M6 2.5v11" fill="none" stroke="currentColor" stroke-width="1.1"/>',
  html: '<path d="M6 4.5L2.5 8 6 11.5M10 4.5L13.5 8 10 11.5" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>',
  image: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.1"/><circle cx="5.5" cy="6" r="1.2" fill="currentColor"/><path d="M2 12l3.5-3.5 2.5 2 2.5-3 3.5 4.5" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>',
  code: '<path d="M5.5 4L2 8l3.5 4M10.5 4L14 8l-3.5 4M9 3l-2 10" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>',
  config: '<circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>',
  text: '<path d="M4 2.5h7l2 2v9H4z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/><path d="M6 6.5h5M6 9h5M6 11.5h3" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>',
};

/** 按图标键取 16×16 的形状标记，供组件包进 <svg>。 */
export function iconShape(key: FileIconKey): string {
  return ICON_PATHS[key] ?? '';
}

export function fileIconKey(entry: { name: string; kind: 'dir' | 'file' }): FileIconKey {
  if (entry.kind === 'dir') return 'folder';
  const name = entry.name.trim();
  const lower = name.toLowerCase();

  // 一批约定成俗的配置文件名没有扩展名（Makefile、.gitignore…），按整名认成配置。
  if (!fileExtension(name) && CONFIG_NAMES.has(lower)) return 'config';

  const ext = fileExtension(name);
  if (!ext) return 'text';
  // JSON 配置文件（package.json、tsconfig.json…）虽是 JSON，文件树里习惯当配置画。
  if (ext === 'json' && JSON_CONFIG_NAMES.has(lower)) return 'config';
  if (MARKDOWN_SET.has(ext)) return 'markdown';
  if (DATA_SET.has(ext)) return 'data';
  if (TABLE_SET.has(ext)) return 'table';
  if (HTML_SET.has(ext)) return 'html';
  if (IMAGE_SET.has(ext)) return 'image';
  if (CODE_SET.has(ext)) return 'code';
  if (CONFIG_EXT_SET.has(ext)) return 'config';
  return 'text';
}
