/**
 * 鼠标交互状态机：区域能力表、按下捕获、拖动与点击判定、滚轮路由与选中复制策略。
 *
 * 组件只声明自己属于哪个登记区域并转发原始事件；判定规则集中在此模块，
 * 保证标签、转录、输入框、对话框、遮罩、跳转最新、图片缩略图与分栏分隔条行为一致。
 */
import type { CopyMode } from "./platform";

export type MouseButton = "left" | "middle" | "right";
export type WheelDirection = "up" | "down" | "left" | "right";

export interface MousePoint {
  readonly x: number;
  readonly y: number;
}

export interface MouseRegion {
  readonly id: string;
  readonly label: string;
  readonly parent?: string;
  readonly scrollable?: boolean;
  readonly left?: boolean;
  /** 右键语义：打开上下文菜单或复制选择。 */
  readonly right?: "menu" | "copy";
  readonly middle?: boolean;
  readonly drag?: boolean;
  readonly hover?: boolean;
  readonly selection?: boolean;
  readonly forwards?: boolean;
  readonly doubleClick?: boolean;
}

export const MOUSE_DOUBLE_CLICK_MS = 300;
export const MOUSE_DRAG_THRESHOLD = 1;

function region(id: string, label: string, caps: Omit<MouseRegion, "id" | "label"> = {}): MouseRegion {
  return { id, label, ...caps };
}

/** 登记区域能力表：与鼠标规格的区域矩阵一一对应。 */
export const MOUSE_REGIONS: readonly MouseRegion[] = Object.freeze([
  region("shell", "应用外壳"),
  region("session", "会话区", { parent: "shell" }),
  region("session-dock", "输入停靠区", { parent: "session" }),
  region("tab-strip", "标签条", { parent: "shell", scrollable: true }),
  region("tab", "标签", { parent: "tab-strip", left: true, right: "menu", middle: true, drag: true, hover: true }),
  region("tab-close", "标签关闭标记", { parent: "tab", left: true }),
  region("new-tab", "新建标签按钮", { parent: "tab-strip", left: true, right: "menu", hover: true }),
  region("tab-search", "标签条搜索按钮", { parent: "tab-strip", left: true, hover: true }),
  region("tab-separator", "竖向标签分隔条", { parent: "tab-strip", drag: true, hover: true, doubleClick: true }),
  region("tab-menu", "标签右键菜单", { scrollable: true }),
  region("tab-menu-item", "标签右键菜单项", { parent: "tab-menu", left: true, hover: true }),
  region("transcript", "转录视口", { parent: "session", scrollable: true, selection: true, drag: true }),
  region("user-message", "用户消息正文", { parent: "transcript", left: true, right: "copy", hover: true }),
  region("group-header", "分组头或摘要行", { parent: "transcript", left: true, right: "copy", hover: true }),
  region("tool-row", "可展开工具行", { parent: "transcript", left: true, right: "copy", hover: true }),
  region("thinking-header", "思考头", { parent: "transcript", left: true, right: "copy" }),
  region("revert-banner", "回退横幅", { parent: "transcript", left: true, right: "copy", hover: true }),
  region("queue-bar", "队列提示条", { parent: "transcript", left: true, right: "copy", hover: true }),
  region("jump-latest", "跳转最新", { parent: "transcript", left: true, hover: true }),
  region("editor", "输入框文本区", { parent: "session-dock", left: true, right: "copy", drag: true }),
  region("image-thumbnail", "图片缩略图", { parent: "editor", left: true }),
  region("more-images", "更多图片块", { parent: "editor", left: true }),
  region("backdrop", "背景遮罩", { left: true, right: "copy" }),
  region("dialog", "对话框内容", { scrollable: true }),
  region("dialog-item", "对话框列表项", { parent: "dialog", left: true, hover: true }),
  region("dialog-close", "对话框关闭标记", { parent: "dialog", left: true }),
  region("image-prev", "上一张图片", { parent: "dialog", left: true }),
  region("image-next", "下一张图片", { parent: "dialog", left: true }),
  region("splitter", "分栏分隔条", { drag: true, hover: true, doubleClick: true }),
  region("sidebar", "侧栏", { scrollable: true, left: true, right: "copy", hover: true }),
  region("drawer-mask", "抽屉遮罩", { left: true }),
  region("terminal", "终端", { left: true, right: "copy", middle: true, drag: true, hover: true, scrollable: true, forwards: true }),
  region("toast", "Toast", { left: true }),
]);

const REGION_INDEX = new Map<string, MouseRegion>(MOUSE_REGIONS.map((entry) => [entry.id, entry]));

export function mouseRegion(id: string | undefined): MouseRegion | undefined {
  return id === undefined ? undefined : REGION_INDEX.get(id);
}

/** 滚轮先给最内层可滚动区域，不可滚时沿父链向外传递。 */
export function scrollTarget(id: string | undefined): string | undefined {
  let current = id;
  while (current !== undefined) {
    const entry = REGION_INDEX.get(current);
    if (entry === undefined) return undefined;
    if (entry.scrollable === true) return current;
    current = entry.parent;
  }
  return undefined;
}

export type MouseOutput =
  | { readonly kind: "click"; readonly region: string; readonly button: MouseButton }
  | { readonly kind: "context-menu"; readonly region: string }
  | { readonly kind: "middle-click"; readonly region: string }
  | { readonly kind: "drag-start"; readonly region: string; readonly point: MousePoint }
  | { readonly kind: "drag-move"; readonly region: string; readonly point: MousePoint }
  | { readonly kind: "drag-end"; readonly region: string; readonly drop: string | undefined; readonly point: MousePoint }
  | { readonly kind: "selection-start"; readonly region: string; readonly point: MousePoint }
  | { readonly kind: "selection-update"; readonly point: MousePoint }
  | { readonly kind: "selection-end"; readonly point: MousePoint; readonly copied: boolean }
  | { readonly kind: "copy-selection"; readonly text: string; readonly region: string }
  | { readonly kind: "clear-selection"; readonly region: string }
  | { readonly kind: "scroll"; readonly region: string; readonly direction: WheelDirection }
  | { readonly kind: "hover"; readonly region: string | undefined }
  | { readonly kind: "backdrop-close" }
  | { readonly kind: "resize-reset" };

interface PressState {
  readonly region: string;
  readonly button: MouseButton;
  readonly point: MousePoint;
  readonly selection: boolean;
  dragging: boolean;
}

export interface DoubleClickTracker {
  click(): boolean;
  reset(): void;
}

/** 300 毫秒内的第二次按下视为双击；时间源可注入以便测试。 */
export function createDoubleClickTracker(options: {
  readonly now?: () => number;
  readonly thresholdMs?: number;
} = {}): DoubleClickTracker {
  const now = options.now ?? Date.now;
  const threshold = options.thresholdMs ?? MOUSE_DOUBLE_CLICK_MS;
  let last: number | undefined;
  return {
    click() {
      const at = now();
      const double = last !== undefined && at - last >= 0 && at - last <= threshold;
      last = at;
      return double;
    },
    reset() {
      last = undefined;
    },
  };
}

export interface MouseControllerOptions {
  /** 鼠标捕获开关；关闭后所有区域不适用。 */
  readonly enabled?: () => boolean;
  readonly copyMode?: () => CopyMode;
  readonly now?: () => number;
  readonly dragThreshold?: number;
}

export interface MouseController {
  press(region: string | undefined, button: MouseButton, point: MousePoint): readonly MouseOutput[];
  move(point: MousePoint): readonly MouseOutput[];
  release(region: string | undefined, point: MousePoint): readonly MouseOutput[];
  scroll(region: string | undefined, direction: WheelDirection): readonly MouseOutput[];
  hover(region: string | undefined): readonly MouseOutput[];
  setSelection(text: string | undefined): void;
  selectedText(): string | undefined;
  hasSelection(): boolean;
  pressed(): PressState | undefined;
  reset(): void;
}

function distance(a: MousePoint, b: MousePoint): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

export function createMouseController(options: MouseControllerOptions = {}): MouseController {
  const enabled = options.enabled ?? (() => true);
  const copyMode = options.copyMode ?? (() => "manual" as CopyMode);
  const threshold = options.dragThreshold ?? MOUSE_DRAG_THRESHOLD;
  const doubleClick = createDoubleClickTracker(options.now === undefined ? {} : { now: options.now });
  let press: PressState | undefined;
  let hovered: string | undefined;
  let selection: string | undefined;

  const hasSelection = (): boolean => selection !== undefined && selection.length > 0;
  const copy = (regionId: string): MouseOutput | undefined =>
    hasSelection() ? { kind: "copy-selection", text: selection ?? "", region: regionId } : undefined;

  return {
    press(regionId, button, point) {
      if (!enabled() || regionId === undefined) return [];
      const entry = REGION_INDEX.get(regionId);
      if (entry === undefined) return [];
      if (button === "middle") {
        return entry.middle === true ? [{ kind: "middle-click", region: regionId }] : [];
      }
      if (entry.doubleClick === true && button === "left" && doubleClick.click()) {
        press = { region: regionId, button, point, selection: false, dragging: false };
        return [{ kind: "resize-reset" }];
      }
      const selectionRegion = button === "left" && entry.selection === true;
      press = { region: regionId, button, point, selection: selectionRegion, dragging: false };
      if (selectionRegion) return [{ kind: "selection-start", region: regionId, point }];
      if (button === "left" && entry.drag === true) return [{ kind: "drag-start", region: regionId, point }];
      return [];
    },

    move(point) {
      if (!enabled() || press === undefined) return [];
      if (!press.dragging) {
        if (distance(press.point, point) < threshold) return [];
        press.dragging = true;
      }
      if (press.selection) return [{ kind: "selection-update", point }];
      const entry = REGION_INDEX.get(press.region);
      if (entry?.drag === true) return [{ kind: "drag-move", region: press.region, point }];
      return [];
    },

    release(regionId, point) {
      if (!enabled() || press === undefined) return [];
      const current = press;
      press = undefined;
      const same = current.region === regionId;
      const entry = REGION_INDEX.get(current.region);
      if (current.button === "right") {
        if (entry?.forwards === true) return [];
        if (hasSelection()) {
          if (copyMode() !== "manual") return [];
          const copied = copy(current.region);
          return copied === undefined ? [] : [copied];
        }
        if (same && entry?.right === "menu") return [{ kind: "context-menu", region: current.region }];
        return [];
      }
      if (current.button !== "left") return [];
      if (current.dragging) {
        if (current.selection) {
          const copied = copyMode() === "selection" && hasSelection();
          const events: MouseOutput[] = [{ kind: "selection-end", point, copied }];
          if (copied) {
            const copiedEvent = copy(current.region);
            if (copiedEvent !== undefined) events.push(copiedEvent);
          }
          return events;
        }
        if (entry?.drag === true) {
          return [{ kind: "drag-end", region: current.region, drop: same ? undefined : regionId, point }];
        }
        return [];
      }
      if (current.selection) {
        const copied = copyMode() === "selection" && hasSelection();
        const events: MouseOutput[] = [{ kind: "selection-end", point, copied }];
        if (copied) {
          const copiedEvent = copy(current.region);
          if (copiedEvent !== undefined) events.push(copiedEvent);
        }
        return events;
      }
      if (hasSelection()) {
        if (same && current.region === "backdrop") {
          if (copyMode() === "selection") {
            const copied = copy("backdrop");
            return copied === undefined ? [] : [copied];
          }
          return [{ kind: "clear-selection", region: "backdrop" }];
        }
        return [];
      }
      if (!same) return [];
      if (current.region === "backdrop") return [{ kind: "backdrop-close" }];
      if (entry?.left === true) return [{ kind: "click", region: current.region, button: "left" }];
      return [];
    },

    scroll(regionId, direction) {
      if (!enabled()) return [];
      const target = scrollTarget(regionId);
      if (target === undefined) return [];
      const entry = REGION_INDEX.get(target);
      if (entry?.forwards === true && target !== regionId) return [];
      return [{ kind: "scroll", region: target, direction }];
    },

    hover(regionId) {
      if (!enabled()) return [];
      const events: MouseOutput[] = [];
      if (hovered !== undefined && hovered !== regionId && REGION_INDEX.get(hovered)?.hover === true) {
        events.push({ kind: "hover", region: undefined });
      }
      hovered = regionId;
      if (regionId !== undefined && REGION_INDEX.get(regionId)?.hover === true) {
        events.push({ kind: "hover", region: regionId });
      }
      return events;
    },

    setSelection(text) {
      selection = text;
    },

    selectedText() {
      return selection;
    },

    hasSelection,

    pressed() {
      return press;
    },

    reset() {
      press = undefined;
      hovered = undefined;
    },
  };
}
