/**
 * 平台差异：Windows、macOS、Linux。
 *
 * 判定口径：同一输入在三平台产生同一外部可观察效果记为「一致」；
 * 至少一个平台效果不同记为「差异及理由」，必须写明差异与各平台期望。
 * 终端能力（真彩色、现代键盘协议、鼠标上报）不足时按降级行为验收。
 *
 * 差异表（与规格一一对应，不允许空白）：
 *
 * | 能力 | Windows | macOS | Linux | 判定 |
 * | --- | --- | --- | --- | --- |
 * | 默认键位表 | 同一套绑定 | 同一套 | 同一套 | 一致 |
 * | 修饰键命名 | alt=Alt，super=Win | alt=Option，super=Command | alt=Alt，super=Super | 差异（称呼不同，逻辑键相同） |
 * | 旧式终端编码 | 同一解析 | 同一解析 | 同一解析 | 一致 |
 * | 现代键盘协议 | 尝试启用并请求松开事件 | 尝试启用 | 尝试启用 | 差异（Windows 需要松开事件） |
 * | 粘贴 | 括号粘贴；保留反斜杠 | 括号粘贴 | 括号粘贴 | 差异（路径规则） |
 * | 复制默认方式 | 手动选择后复制 | 选中即复制 | 选中即复制 | 差异（避免与终端选择复制冲突） |
 * | 路径显示 | 盘符、反斜杠 | 斜杠 | 斜杠 | 差异（文件系统语义） |
 * | 挂起与恢复 | 禁用 | ctrl+z | ctrl+z | 差异（Windows 无作业控制） |
 * | 鼠标上报 | 默认开启 | 默认开启 | 默认开启 | 一致 |
 * | CJK 与宽字符 | 宽 2、组合 0、歧义 1 | 同左 | 同左 | 一致 |
 * | 终端标题 | 设置/清空 | 设置/清空 | 设置/清空，退出前额外清空 | 一致 |
 * | 外部编辑器 | 经系统 shell | 直接启动 | 直接启动 | 差异（Windows 编辑器多为脚本） |
 * | 打开外部链接 | 系统浏览器 | 系统浏览器 | 系统浏览器 | 一致 |
 * | 通知与声音 | 后端，缺失静默失败 | 同左 | 同左 | 一致 |
 * | 终端尺寸与断点 | 同一套断点 | 同一套 | 同一套 | 一致 |
 */
import type { BindingValue } from "./keymap-config";
import { platformDefaultBindings } from "./keymap-config";
import type { HostPlatform } from "./keymap-seam";

export type PlatformId = "windows" | "macos" | "linux";

/** 接受 Node 的 process.platform、键位库 HostPlatform 与常见别名。 */
export function normalizePlatform(value?: string): PlatformId {
  switch (value?.toLowerCase()) {
    case "win32":
    case "windows":
      return "windows";
    case "darwin":
    case "macos":
    case "mac":
    case "osx":
      return "macos";
    case "linux":
    default:
      return "linux";
  }
}

export function currentPlatform(): PlatformId {
  return normalizePlatform(process.platform);
}

export function platformDisplayName(platform: PlatformId): string {
  switch (platform) {
    case "windows":
      return "Windows";
    case "macos":
      return "macOS";
    case "linux":
      return "Linux";
  }
}

/** 转成键位库的 HostPlatform 取值。 */
export function toHostPlatform(platform: PlatformId): HostPlatform {
  return platform === "macos" ? "macos" : platform === "windows" ? "windows" : "linux";
}

export type ModifierId = "ctrl" | "shift" | "alt" | "super";

/** 修饰键显示名：逻辑键位相同，只改本平台称呼。 */
export function modifierLabel(platform: PlatformId, modifier: ModifierId): string {
  switch (modifier) {
    case "alt":
      return platform === "macos" ? "Option" : "Alt";
    case "super":
      return platform === "macos" ? "Command" : platform === "windows" ? "Win" : "Super";
    case "ctrl":
      return "Ctrl";
    case "shift":
      return "Shift";
  }
}

const KEY_DISPLAY: Readonly<Record<string, string>> = {
  return: "Enter",
  enter: "Enter",
  escape: "Esc",
  esc: "Esc",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Del",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
};

function normalizeModifierToken(token: string): ModifierId | undefined {
  switch (token.toLowerCase()) {
    case "ctrl":
    case "control":
      return "ctrl";
    case "shift":
      return "shift";
    case "alt":
    case "meta":
    case "option":
    case "opt":
      return "alt";
    case "super":
    case "cmd":
    case "command":
    case "win":
      return "super";
    default:
      return undefined;
  }
}

/** 把内部键位串格式化成本平台提示文字，例如 ctrl+shift+c → Ctrl+Shift+C。 */
export function formatKeyHint(platform: PlatformId, chord: string): string {
  const modifiers: ModifierId[] = [];
  const keys: string[] = [];
  for (const raw of chord.split("+")) {
    const token = raw.trim();
    if (token.length === 0) continue;
    const modifier = normalizeModifierToken(token);
    if (modifier !== undefined) {
      if (!modifiers.includes(modifier)) modifiers.push(modifier);
      continue;
    }
    keys.push(KEY_DISPLAY[token.toLowerCase()] ?? (token.length === 1 ? token.toUpperCase() : token));
  }
  const order: readonly ModifierId[] = ["ctrl", "shift", "alt", "super"];
  const labels = order.filter((modifier) => modifiers.includes(modifier)).map((modifier) => modifierLabel(platform, modifier));
  return [...labels, ...keys].join("+");
}

export type CopyMode = "manual" | "selection";

/** 复制默认方式：Windows 手动选择后复制，其余选中即复制；可配置覆盖。 */
export function defaultCopyMode(platform: PlatformId): CopyMode {
  return platform === "windows" ? "manual" : "selection";
}

export function resolveCopyMode(platform: PlatformId, configured?: CopyMode): CopyMode {
  return configured ?? defaultCopyMode(platform);
}

export interface PlatformDefaults {
  readonly platform: PlatformId;
  /** 挂起键；Windows 禁用（无作业控制）。 */
  readonly suspendKey: "ctrl+z" | undefined;
  readonly copyMode: CopyMode;
  readonly mouseReporting: boolean;
  /** 是否尝试启用现代键盘协议（以终端能力协商为准）。 */
  readonly modernKeyboardProtocol: boolean;
  /** 协议标志位；Windows 额外请求按键松开事件。 */
  readonly keyboardProtocolFlags: number;
  readonly externalEditorViaShell: boolean;
  readonly terminalTitle: boolean;
}

/** 平台默认：鼠标上报默认开启，现代键盘协议三平台都尝试。 */
export function platformDefaults(platform: PlatformId = currentPlatform()): PlatformDefaults {
  return {
    platform,
    suspendKey: platform === "windows" ? undefined : "ctrl+z",
    copyMode: defaultCopyMode(platform),
    mouseReporting: true,
    modernKeyboardProtocol: true,
    keyboardProtocolFlags: platform === "windows" ? 3 : 1,
    externalEditorViaShell: platform === "windows",
    terminalTitle: true,
  };
}

export interface PlatformKeyDefaults {
  readonly bindings: Readonly<Record<string, BindingValue>>;
  readonly disabled: readonly string[];
}

/** 平台默认键位与禁用项：Windows 禁用挂起，其余绑定 ctrl+z。 */
export function platformKeyDefaults(
  platform: PlatformId,
  options: { readonly copyMode?: CopyMode } = {},
): PlatformKeyDefaults {
  const bindings: Record<string, BindingValue> = {
    ...platformDefaultBindings(toHostPlatform(platform)),
  };
  const disabled: string[] = [];
  if (platform === "windows") {
    disabled.push("app.suspend");
  } else {
    bindings["app.suspend"] = "ctrl+z";
  }
  if (resolveCopyMode(platform, options.copyMode) === "manual") {
    bindings["copy.selection"] = "ctrl+shift+c";
  } else if (platform === "macos") {
    bindings["copy.selection"] = "super+c";
  }
  return { bindings, disabled };
}

export interface SuspendController {
  available(): boolean;
  /** Windows 无效果且不报错；POSIX 发送挂起信号。 */
  suspend(): boolean;
}

export function createSuspendController(
  platform: PlatformId,
  send: (signal: "SIGTSTP") => void = () => {},
): SuspendController {
  return {
    available: () => platform !== "windows",
    suspend() {
      if (platform === "windows") return false;
      send("SIGTSTP");
      return true;
    },
  };
}

/** 现代键盘协议序列；Windows 额外请求松开事件（标志位 2）。 */
export function keyboardProtocolSequence(platform: PlatformId, enabled: boolean): string {
  if (!enabled) return "\x1b[<u";
  return `\x1b[>${platformDefaults(platform).keyboardProtocolFlags}u`;
}

/** 鼠标上报默认开启，可配置关闭。 */
export function mouseReportingEnabled(configured?: boolean): boolean {
  return configured ?? true;
}

/** CJK 宽度策略：三平台一致；歧义宽度按 1 列。 */
export function cjkWidthPolicy(_platform: PlatformId): { readonly wide: 2; readonly combining: 0; readonly ambiguous: 1 } {
  return { wide: 2, combining: 0, ambiguous: 1 };
}

/** 路径显示：Windows 用盘符与反斜杠，POSIX 用斜杠。 */
export function displayPlatformPath(platform: PlatformId, path: string): string {
  if (platform === "windows") {
    const normalized = path.replace(/\//g, "\\");
    return normalized;
  }
  return path.replace(/\\/g, "/");
}

/**
 * 粘贴路径文本：Windows 保留反斜杠（不当作转义），含空格时加双引号；
 * POSIX 用反斜杠转义 shell 特殊字符。
 */
export function pastePathText(platform: PlatformId, path: string): string {
  if (platform === "windows") {
    if (!/[\s"]/.test(path)) return path;
    return `"${path.replace(/"/g, '\\"')}"`;
  }
  return path.replace(/([\\\s"'$`!*?()[\]{};&|<>#~])/g, "\\$1");
}

export const TITLE_LIMIT = 40;

/** 标题截断到 40 字符（按码点，不切断代理对）。 */
export function truncateTitle(title: string): string {
  return [...title].slice(0, TITLE_LIMIT).join("");
}

const TITLE_CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/** 设置终端标题；关闭标题功能时不更新。 */
export function terminalTitleSequence(
  _platform: PlatformId,
  title: string,
  options: { readonly enabled?: boolean } = {},
): string {
  if (options.enabled === false) return "";
  const safe = truncateTitle(title).replace(TITLE_CONTROL, " ");
  return `\x1b]0;${safe}\x1b\\`;
}

/** 清空终端标题。 */
export function clearTerminalTitleSequence(): string {
  return "\x1b]0;\x1b\\";
}

/** 退出前的标题清理序列；Linux 额外显式清空一次。 */
export function exitTitleSequences(platform: PlatformId): readonly string[] {
  const clear = clearTerminalTitleSequence();
  return platform === "linux" ? [clear, clear] : [clear];
}

/** 打开外部链接的命令；只接受 http/https。 */
export function openExternalCommand(
  platform: PlatformId,
  url: string,
): { readonly command: string; readonly args: readonly string[] } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("无法打开链接：地址无效");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("无法打开链接：仅支持 http/https");
  }
  switch (platform) {
    case "windows":
      return { command: "cmd", args: ["/c", "start", "", url] };
    case "macos":
      return { command: "open", args: [url] };
    case "linux":
      return { command: "xdg-open", args: [url] };
  }
}

export type PlatformVerdict = "same" | "different";

export interface PlatformMatrixRow {
  readonly capability: string;
  readonly windows: string;
  readonly macos: string;
  readonly linux: string;
  readonly verdict: PlatformVerdict;
  readonly reason?: string;
}

/** 平台差异矩阵：每格非空；差异行必须带理由。 */
export const PLATFORM_MATRIX: readonly PlatformMatrixRow[] = [
  { capability: "默认键位表", windows: "同一套绑定", macos: "同一套绑定", linux: "同一套绑定", verdict: "same" },
  {
    capability: "修饰键命名",
    windows: "alt=Alt，super=Win",
    macos: "alt=Option，super=Command",
    linux: "alt=Alt，super=Super",
    verdict: "different",
    reason: "各系统对同一物理键的称呼不同；逻辑键位相同，只改显示名",
  },
  { capability: "旧式终端编码", windows: "控制字符/ESC 前缀", macos: "控制字符/ESC 前缀", linux: "控制字符/ESC 前缀", verdict: "same" },
  {
    capability: "现代键盘协议",
    windows: "尝试启用并请求松开事件",
    macos: "尝试启用",
    linux: "尝试启用",
    verdict: "different",
    reason: "Windows 终端需要显式松开事件才能可靠识别部分组合",
  },
  {
    capability: "粘贴",
    windows: "括号粘贴；保留反斜杠",
    macos: "括号粘贴；POSIX 转义",
    linux: "括号粘贴；POSIX 转义",
    verdict: "different",
    reason: "路径分隔符与转义规则由文件系统决定",
  },
  {
    capability: "复制默认方式",
    windows: "手动选择后复制",
    macos: "选中即复制",
    linux: "选中即复制",
    verdict: "different",
    reason: "Windows 终端通常自带选择复制，避免冲突",
  },
  {
    capability: "路径显示",
    windows: "盘符、反斜杠、大小写不敏感",
    macos: "斜杠、区分大小写",
    linux: "斜杠、区分大小写",
    verdict: "different",
    reason: "文件系统语义不同",
  },
  {
    capability: "挂起与恢复",
    windows: "不支持（禁用）",
    macos: "ctrl+z，SIGCONT 恢复",
    linux: "ctrl+z，SIGCONT 恢复",
    verdict: "different",
    reason: "Windows 无作业控制挂起语义",
  },
  { capability: "鼠标上报", windows: "默认开启，可关闭", macos: "默认开启，可关闭", linux: "默认开启，可关闭", verdict: "same" },
  { capability: "CJK 与宽字符", windows: "宽 2/组合 0/歧义 1", macos: "宽 2/组合 0/歧义 1", linux: "宽 2/组合 0/歧义 1", verdict: "same" },
  { capability: "终端标题", windows: "设置/清空", macos: "设置/清空", linux: "设置/清空，退出前额外清空", verdict: "same" },
  {
    capability: "外部编辑器",
    windows: "经系统 shell 启动",
    macos: "直接启动",
    linux: "直接启动",
    verdict: "different",
    reason: "Windows 下编辑器多为脚本或需要 shell 解析",
  },
  { capability: "打开外部链接", windows: "系统浏览器", macos: "系统浏览器", linux: "系统浏览器", verdict: "same" },
  { capability: "通知与声音", windows: "后端，缺失静默失败", macos: "后端，缺失静默失败", linux: "后端，缺失静默失败", verdict: "same" },
  { capability: "终端尺寸与断点", windows: "同一套断点", macos: "同一套断点", linux: "同一套断点", verdict: "same" },
];
