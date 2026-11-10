import * as fs from 'fs';
import * as path from 'path';

/**
 * webview 状态记忆用的极简 JSON 存储，替代 electron-store（见 main.ts）。
 * 纯 Node 实现（fs + path），不进 node_modules，打包后 asar 不携带第三方运行时依赖。
 * 文件格式与 electron-store 时代兼容（tab 缩进的扁平 JSON 对象），旧 markly-state.json 直接沿用。
 */

export interface JsonStoreOptions {
  /** 存放目录（main.ts 传 ~/.markly） */
  cwd: string;
  /** 文件名（不含扩展名），与 electron-store 的 name 参数一致 */
  name: string;
}

export class JsonStore {
  private readonly file: string;
  private cache: Record<string, unknown> | undefined;

  constructor(options: JsonStoreOptions) {
    this.file = path.join(options.cwd, `${options.name}.json`);
  }

  getStorePath(): string {
    return this.file;
  }

  /** 懒加载 + 整体读入；文件缺失或坏 JSON 都回退为空对象，不阻断启动。 */
  private load(): Record<string, unknown> {
    if (this.cache === undefined) {
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(this.file, 'utf-8'));
        this.cache =
          typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
      } catch {
        this.cache = {};
      }
    }
    return this.cache;
  }

  get(key: string): unknown {
    return this.load()[key];
  }

  set(key: string, value: unknown): void {
    const data = this.load();
    data[key] = value;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(data, null, '\t'), 'utf-8');
    } catch {
      // 写入失败不阻断编辑器
    }
  }
}
