/**
 * 覆盖层路由：进入、退出、叠加、快速切换与路由清理。
 *
 * 语义对照反馈、时序与覆盖层规格第 6 节：
 * - 启动加载、重连、迁移、主题错误与更新通知不夺取焦点，也不暂停底层交互；
 * - 更新对话框与版本高亮属于对话框类：进入时暂停底层交互，退出时恢复；
 * - 重连与迁移不使用对话框栈，关闭时不触发对话框焦点恢复流程；
 * - 覆盖层从不改变路由；离开首页时清理只在首页出现的覆盖层；
 * - 会话删除时退出绑定该会话的覆盖层；
 * - 同一版本的提示只出现一次，版本历史最多保留 100 条。
 *
 * 条目存放在 Solid 信号中，视图读取即订阅；纯逻辑测试可脱离组件根使用。
 */
import { createSignal } from "solid-js";

export type OverlayKind =
  | "startup-loading"
  | "reconnect"
  | "migration"
  | "theme-error"
  | "update-notification"
  | "update-dialog"
  | "version-highlight";

export type UpdateStatus =
  | "checking"
  | "available"
  | "installing"
  | "installed"
  | "latest"
  | "unavailable"
  | "failed";

type OverlayRoute = "home" | "session";

interface OverlayTraits {
  /** 对话框类：暂停底层交互，同一时刻只显示最顶层一个。 */
  readonly modal: boolean;
  /** 只在首页出现；离开首页即退出。 */
  readonly homeOnly?: boolean;
  /** 带版本号：同一版本只提示一次。 */
  readonly versioned?: boolean;
}

const OVERLAY_TRAITS: Readonly<Record<OverlayKind, OverlayTraits>> = Object.freeze({
  "startup-loading": { modal: false },
  reconnect: { modal: false },
  migration: { modal: false },
  "theme-error": { modal: false },
  "update-notification": { modal: false, versioned: true },
  "update-dialog": { modal: true },
  "version-highlight": { modal: true, homeOnly: true, versioned: true },
});

interface OverlayPayload {
  readonly label?: string;
  readonly message?: string;
  readonly completed?: number;
  readonly total?: number;
  readonly version?: string;
  readonly status?: UpdateStatus;
  readonly highlights?: readonly string[];
  readonly themeName?: string;
}

export interface OverlayEntry {
  readonly id: number;
  readonly kind: OverlayKind;
  readonly sessionId?: string;
  /** 进入时所在的路由；覆盖层自身从不改变路由。 */
  readonly route: OverlayRoute;
  readonly payload: OverlayPayload;
}

export interface OverlayRouter {
  /** 当前路由（读取外部事实源）。 */
  route(): OverlayRoute;
  /**
   * 进入覆盖层。首页专用层在非首页返回 undefined；
   * 已提示过的版本不再进入；对话框类进入时替换现有对话框。
   */
  enter(kind: OverlayKind, options?: {
    readonly sessionId?: string;
    readonly payload?: OverlayPayload;
  }): OverlayEntry | undefined;
  /** 按条目关闭；不存在时返回 false。 */
  exit(id: number): boolean;
  /** 关闭某类全部条目，返回关闭数量。 */
  exitKind(kind: OverlayKind): number;
  /** 会话删除：关闭绑定该会话的全部条目。 */
  exitSession(sessionId: string): number;
  /** 路由切换：清理不再适用的条目，返回关闭数量。 */
  syncRoute(): number;
  /** 栈内全部条目，从底到顶。 */
  stack(): readonly OverlayEntry[];
  /** 可见条目：非对话框类全部可见，对话框类只显示最顶层。 */
  visible(): readonly OverlayEntry[];
  top(): OverlayEntry | undefined;
  topModal(): OverlayEntry | undefined;
  find(kind: OverlayKind): OverlayEntry | undefined;
  has(kind: OverlayKind): boolean;
  /** 是否有覆盖层暂停底层交互。 */
  blocking(): boolean;
  seenVersion(version: string): boolean;
  markVersionSeen(version: string): void;
  seenVersions(): readonly string[];
  dispose(): void;
}

const DEFAULT_HISTORY_LIMIT = 100;

export function createOverlayRouter(options: {
  readonly route: () => OverlayRoute;
  readonly seenVersions?: readonly string[];
  readonly historyLimit?: number;
}): OverlayRouter {
  const [entries, setEntries] = createSignal<readonly OverlayEntry[]>([]);
  const seen: string[] = [];
  const limit = Math.max(1, options.historyLimit ?? DEFAULT_HISTORY_LIMIT);
  const remember = (version: string): void => {
    if (version.length === 0 || seen.includes(version)) return;
    seen.push(version);
    while (seen.length > limit) seen.shift();
  };
  for (const version of options.seenVersions ?? []) remember(version);

  let nextId = 1;
  const traits = (kind: OverlayKind): OverlayTraits => OVERLAY_TRAITS[kind];
  const isModal = (entry: OverlayEntry): boolean => traits(entry.kind).modal;
  const remove = (predicate: (entry: OverlayEntry) => boolean): number => {
    const current = entries();
    const kept = current.filter((entry) => !predicate(entry));
    const removed = current.length - kept.length;
    if (removed > 0) setEntries(kept);
    return removed;
  };

  return {
    route: () => options.route(),
    enter(kind, enterOptions = {}) {
      const trait = traits(kind);
      const route = options.route();
      if (trait.homeOnly === true && route !== "home") return undefined;
      const version = enterOptions.payload?.version;
      if (trait.versioned === true && version !== undefined && seen.includes(version)) return undefined;
      // 对话框类叠加时替换当前对话框：同一时刻至多一个可见。
      if (trait.modal) remove(isModal);
      const entry: OverlayEntry = {
        id: nextId++,
        kind,
        route,
        payload: enterOptions.payload ?? {},
        ...(enterOptions.sessionId !== undefined ? { sessionId: enterOptions.sessionId } : {}),
      };
      setEntries([...entries(), entry]);
      return entry;
    },
    exit(id) {
      return remove((entry) => entry.id === id) > 0;
    },
    exitKind(kind) {
      return remove((entry) => entry.kind === kind);
    },
    exitSession(sessionId) {
      return remove((entry) => entry.sessionId === sessionId);
    },
    syncRoute() {
      const route = options.route();
      return remove((entry) => traits(entry.kind).homeOnly === true && route !== "home");
    },
    stack: () => [...entries()],
    visible() {
      const current = entries();
      const modal = current.filter(isModal).at(-1);
      return current.filter((entry) => !isModal(entry) || entry === modal);
    },
    top: () => entries().at(-1),
    topModal: () => entries().filter(isModal).at(-1),
    find: (kind) => entries().filter((entry) => entry.kind === kind).at(-1),
    has: (kind) => entries().some((entry) => entry.kind === kind),
    blocking: () => entries().some(isModal),
    seenVersion: (version) => seen.includes(version),
    markVersionSeen: remember,
    seenVersions: () => [...seen],
    dispose() {
      setEntries([]);
    },
  };
}
