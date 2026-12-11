/**
 * 转录滚动状态机：跟随底部、离底、回填、导航定位、查找定位与首页跳转。
 *
 * 状态迁移与可观察效果对齐转录规格第 5、6 节：
 * - 跟随（A）与离底（B）是基础状态，回填（C）、导航（D）、查找（E）、首页（F）是临时状态；
 * - 用户上滚即停止跟随；内容不足一屏时仍保持跟随；
 * - 接近顶部按批扩展挂载窗口；加载失败保持视口，不提示成功；
 * - 导航或查找需要未挂载条目时全量挂载，动作结束后恢复挂载预算；
 * - 尺寸变化清除导航与查找定位，并按距底部距离重算偏移。
 */
import {
  clampToLayout,
  createVariableLayout,
  isAtBottom,
  maxScroll,
} from "./virtual";
import type { VariableLayout } from "./virtual";

export type TranscriptMode = "follow" | "detached" | "backfill" | "navigation" | "find" | "home";

export interface MountWindow {
  readonly start: number;
  readonly end: number;
}

export interface TranscriptScrollState {
  readonly scrollTop: number;
  readonly followBottom: boolean;
  /** 导航定位的目标条目；手动滚动或跳转最新时清除。 */
  readonly navTarget?: number;
  /** 查找定位的目标条目；关闭查找或跳转最新时清除。 */
  readonly findTarget?: number;
  readonly homeLoading: boolean;
  readonly mount: MountWindow;
  readonly backfilling: boolean;
}

export interface TranscriptScrollOptions {
  /** 首次挂载的渲染单位数（条目数）。 */
  readonly initialMount?: number;
  /** 每次回填或揭示尾部的渲染单位数。 */
  readonly mountBatch?: number;
  /** 距顶部不足一屏时触发回填。 */
  readonly backfillThresholdScreens?: number;
}

export const DEFAULT_INITIAL_MOUNT = 40;
export const DEFAULT_MOUNT_BATCH = 60;

const DEFAULTS: Required<TranscriptScrollOptions> = {
  initialMount: DEFAULT_INITIAL_MOUNT,
  mountBatch: DEFAULT_MOUNT_BATCH,
  backfillThresholdScreens: 1,
};

export function modeOf(state: TranscriptScrollState): TranscriptMode {
  if (state.homeLoading) return "home";
  if (state.findTarget !== undefined) return "find";
  if (state.navTarget !== undefined) return "navigation";
  if (state.backfilling) return "backfill";
  return state.followBottom ? "follow" : "detached";
}

/** 初始状态：显示最新内容并跟随追加。 */
export function createInitialScroll(
  layout: VariableLayout,
  viewport: number,
  options: TranscriptScrollOptions = {},
): TranscriptScrollState {
  const mount = options.initialMount ?? DEFAULTS.initialMount;
  return {
    scrollTop: maxScroll(layout, viewport),
    followBottom: true,
    homeLoading: false,
    mount: { start: Math.max(0, layout.count - mount), end: layout.count },
    backfilling: false,
  };
}

function withScroll(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
  scrollTop: number,
): TranscriptScrollState {
  const next = clampToLayout(layout, scrollTop, viewport);
  return {
    ...state,
    scrollTop: next,
    followBottom: isAtBottom(layout, next, viewport),
  };
}

/** 手动滚动：清除导航定位，但不打断查找高亮；到达底部恢复跟随。 */
export function scrollToOffset(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
  scrollTop: number,
): TranscriptScrollState {
  const next = withScroll(state, layout, viewport, scrollTop);
  return { ...next, navTarget: undefined };
}

export function scrollLines(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
  delta: number,
): TranscriptScrollState {
  return scrollToOffset(state, layout, viewport, state.scrollTop + delta);
}

/** 半页滚动：方向 -1 向上、1 向下；至少一行。 */
export function scrollHalfPage(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
  direction: -1 | 1,
): TranscriptScrollState {
  return scrollLines(state, layout, viewport, direction * Math.max(1, Math.floor(viewport / 2)));
}

/** 翻页：保留两行上下文，与基线一致。 */
export function scrollPage(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
  direction: -1 | 1,
): TranscriptScrollState {
  return scrollLines(state, layout, viewport, direction * Math.max(1, viewport - 2));
}

/** 末条消息：清除导航与查找定位并回到底部跟随。 */
export function scrollToLast(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
): TranscriptScrollState {
  return {
    ...withScroll(state, layout, viewport, maxScroll(layout, viewport)),
    navTarget: undefined,
    findTarget: undefined,
    homeLoading: false,
  };
}

/** 跳转最新：离底提示消失，恢复跟随；同时取消首页跳转与定位。 */
export function jumpToLatest(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
): TranscriptScrollState {
  return scrollToLast(state, layout, viewport);
}

/** 首条消息加载：进入首页状态；成功后停在顶部，失败恢复原视口并提示错误。 */
export function beginHome(
  state: TranscriptScrollState,
): TranscriptScrollState {
  return { ...state, homeLoading: true };
}

export function completeHome(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
): TranscriptScrollState {
  return {
    ...state,
    homeLoading: false,
    scrollTop: 0,
    followBottom: false,
    navTarget: undefined,
    findTarget: undefined,
    mount: { start: 0, end: layout.count },
  };
}

export function failHome(state: TranscriptScrollState): TranscriptScrollState {
  return { ...state, homeLoading: false };
}

/**
 * 导航定位：目标条目对齐视口顶部；内容不足一屏时允许底部留空。
 * 导航期间全量挂载（S-06），结束后再恢复预算。
 */
export function navigateTo(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
  index: number,
): TranscriptScrollState {
  if (index < 0 || index >= layout.count) return state;
  // 导航允许越过常规最大偏移：内容不足一屏时底部留空，把目标放到顶部（N-08）。
  const top = Math.max(0, layout.offsetOf(index));
  return {
    ...state,
    scrollTop: top,
    followBottom: false,
    navTarget: index,
    findTarget: undefined,
    homeLoading: false,
    mount: { start: 0, end: layout.count },
  };
}

/** 导航状态下的偏移上限：常规最大偏移与目标顶部取大者。 */
function navigationLimit(state: TranscriptScrollState, layout: VariableLayout, viewport: number): number {
  const base = maxScroll(layout, viewport);
  if (state.navTarget === undefined || layout.count === 0) return base;
  return Math.max(base, layout.offsetOf(Math.min(state.navTarget, layout.count - 1)));
}

/** 查找定位：当前匹配居中显示；查找期间全量挂载。 */
export function findAt(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
  index: number,
): TranscriptScrollState {
  if (index < 0 || index >= layout.count) return state;
  const centered = layout.offsetOf(index) - Math.floor(viewport / 2);
  return {
    ...state,
    scrollTop: clampToLayout(layout, centered, viewport),
    followBottom: isAtBottom(layout, clampToLayout(layout, centered, viewport), viewport),
    findTarget: index,
    mount: { start: 0, end: layout.count },
  };
}

/** 恢复挂载预算：围绕当前视口保留一批预取条目。 */
export function restoreMount(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
  options: TranscriptScrollOptions = {},
): TranscriptScrollState {
  const batch = options.mountBatch ?? DEFAULTS.mountBatch;
  const first = layout.indexOfOffset(state.scrollTop);
  const last = layout.indexOfOffset(state.scrollTop + viewport);
  return {
    ...state,
    mount: {
      start: Math.max(0, first - Math.floor(batch / 2)),
      end: Math.min(layout.count, last + Math.floor(batch / 2)),
    },
  };
}

/** 关闭查找：清除定位并恢复挂载预算，视口保持不动。 */
export function closeFind(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
  options: TranscriptScrollOptions = {},
): TranscriptScrollState {
  return { ...restoreMount(state, layout, viewport, options), findTarget: undefined };
}

/** 视口顶部的条目下标，消息导航的起点。 */
export function topIndex(state: TranscriptScrollState, layout: VariableLayout): number {
  if (layout.count === 0) return -1;
  return Math.min(layout.count - 1, layout.indexOfOffset(state.scrollTop));
}

/** 尺寸变化：清除导航与查找定位，按距底部距离重算；跟随者仍贴底。 */
export function resize(
  state: TranscriptScrollState,
  oldLayout: VariableLayout,
  oldViewport: number,
  layout: VariableLayout,
  viewport: number,
): TranscriptScrollState {
  const distance = Math.max(0, maxScroll(oldLayout, oldViewport) - state.scrollTop);
  const top = state.followBottom ? maxScroll(layout, viewport) : clampToLayout(layout, maxScroll(layout, viewport) - distance, viewport);
  return {
    ...state,
    scrollTop: top,
    followBottom: isAtBottom(layout, top, viewport),
    navTarget: undefined,
    findTarget: undefined,
    homeLoading: false,
  };
}

/**
 * 内容变化：跟随者贴底；离底者保持视口，不因内容缩短自动回底。
 * 只有仍处于底部时才转回跟随。
 */
export function contentChanged(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
): TranscriptScrollState {
  if (state.navTarget !== undefined) {
    const top = Math.min(navigationLimit(state, layout, viewport), Math.max(0, state.scrollTop));
    return { ...state, scrollTop: top, followBottom: false };
  }
  const top = state.followBottom ? maxScroll(layout, viewport) : clampToLayout(layout, state.scrollTop, viewport);
  return {
    ...state,
    scrollTop: top,
    followBottom: isAtBottom(layout, top, viewport),
  };
}

/** 是否已接近顶部，应在下一次滚动时回填。 */
export function nearTop(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
  options: TranscriptScrollOptions = {},
): boolean {
  const screens = options.backfillThresholdScreens ?? DEFAULTS.backfillThresholdScreens;
  if (state.mount.start <= 0) return false;
  return state.scrollTop <= viewport * screens;
}

/** 是否已接近底部，应在下一次滚动时揭示未挂载的尾部。 */
export function nearBottom(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
): boolean {
  if (state.mount.end >= layout.count) return false;
  return state.scrollTop + viewport >= layout.totalHeight - viewport;
}

export interface BackfillRequest {
  readonly state: TranscriptScrollState;
  readonly range: MountWindow;
}

/**
 * 请求回填：向上扩展挂载窗口。
 * 返回的 range 是本次新挂载的条目区间；连续滚动时状态里的 backfilling 合并请求。
 */
export function requestBackfill(
  state: TranscriptScrollState,
  options: TranscriptScrollOptions = {},
): BackfillRequest | undefined {
  if (state.backfilling || state.mount.start <= 0) return undefined;
  const batch = options.mountBatch ?? DEFAULTS.mountBatch;
  const start = Math.max(0, state.mount.start - batch);
  const next: TranscriptScrollState = {
    ...state,
    backfilling: true,
    mount: { start, end: state.mount.end },
  };
  return { state: next, range: { start, end: state.mount.start } };
}

/** 回填完成：保持原视口；仍在顶部附近时允许下一次继续。 */
export function completeBackfill(state: TranscriptScrollState): TranscriptScrollState {
  return { ...state, backfilling: false };
}

/** 回填失败：视口不变、不提示成功；下一次滚动可重试。 */
export function failBackfill(state: TranscriptScrollState): TranscriptScrollState {
  return { ...state, backfilling: false };
}

/** 向下揭示尾部：扩展挂载窗口。 */
export function revealTail(
  state: TranscriptScrollState,
  layout: VariableLayout,
  options: TranscriptScrollOptions = {},
): TranscriptScrollState {
  if (state.mount.end >= layout.count) return state;
  const batch = options.mountBatch ?? DEFAULTS.mountBatch;
  return { ...state, mount: { start: state.mount.start, end: Math.min(layout.count, state.mount.end + batch) } };
}

/** 新条目到达：挂载窗口跟随尾部，视口由 contentChanged 决定。 */
export function entriesAppended(
  state: TranscriptScrollState,
  layout: VariableLayout,
  options: TranscriptScrollOptions = {},
): TranscriptScrollState {
  if (!state.followBottom) return state;
  const minimum = options.initialMount ?? DEFAULTS.initialMount;
  const size = Math.max(minimum, state.mount.end - state.mount.start);
  return { ...state, mount: { start: Math.max(0, layout.count - size), end: layout.count } };
}

/**
 * 历史前置：在顶部插入 earlier 条并保持首个可见条目的屏幕位置。
 * 插入前捕获的 anchorKey 与 offsetWithin 由调用方给出。
 */
export function prependHistory(
  state: TranscriptScrollState,
  layout: VariableLayout,
  viewport: number,
  anchor: { readonly index: number; readonly offsetWithin: number },
  insertedHeight: number,
): TranscriptScrollState {
  const top = clampToLayout(layout, state.scrollTop + insertedHeight, viewport);
  return {
    ...state,
    scrollTop: top,
    followBottom: isAtBottom(layout, top, viewport),
    mount: { start: 0, end: Math.max(state.mount.end, anchor.index + 1) },
  };
}

/** 挂载窗口的条目是否全部可见（导航与查找用的全量挂载）。 */
export function isFullyMounted(state: TranscriptScrollState, layout: VariableLayout): boolean {
  return state.mount.start === 0 && state.mount.end >= layout.count;
}

/** 供测试与组件构造：按高度数组建布局。 */
export function layoutOf(heights: readonly number[]): VariableLayout {
  return createVariableLayout(heights.length, (index) => heights[index] ?? 1);
}
