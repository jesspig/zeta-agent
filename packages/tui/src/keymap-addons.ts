/**
 * 键位实例的基础插件安装：默认解析器、启用字段、元数据字段、平台修饰键与逗号绑定。
 * 序列相关的插件（leader、Esc、退格）由序列模块自行安装。
 */
import {
  registerCommaBindings,
  registerDefaultKeys,
  registerEnabledFields,
  registerMetadataFields,
  registerModBindings,
  type KeymapLike,
} from "./keymap-seam";

export interface KeymapAddonOptions {
  readonly metadataFields?: boolean;
  readonly modBindings?: boolean;
  readonly commaBindings?: boolean;
}

/** 安装基础插件，返回逆注册函数（按相反顺序卸载）。 */
export function installKeymapAddons(keymap: KeymapLike, options: KeymapAddonOptions = {}): () => void {
  const disposers: Array<() => void> = [];
  disposers.push(registerDefaultKeys(keymap));
  disposers.push(registerEnabledFields(keymap));
  if (options.metadataFields !== false) disposers.push(registerMetadataFields(keymap));
  if (options.modBindings !== false) disposers.push(registerModBindings(keymap));
  if (options.commaBindings !== false) disposers.push(registerCommaBindings(keymap));
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}