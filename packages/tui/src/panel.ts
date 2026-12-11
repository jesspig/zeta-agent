/**
 * 右栏、终端与全屏的布局与焦点模型。
 *
 * 右栏同时只承载一个面板；宽度受 24 列下限、半屏上限与会话区 44 列保留约束。
 * 可用宽度不足 108 列时强制全屏，全屏时焦点固定在右栏。
 */

export type RightPanelKind = "none" | "plugin" | "terminal";
export type PanelFocus = "session" | "right";
export type PanelPresentation = "parallel" | "fullscreen";

export const PANEL_MIN_WIDTH = 24;
export const SESSION_MIN_WIDTH = 44;
export const PARALLEL_MIN_WIDTH = 108;
export const SEPARATOR_WIDTH = 2;
export const DOUBLE_CLICK_MS = 300;

export interface RightPanelState {
  readonly kind: RightPanelKind;
  readonly presentation: PanelPresentation;
  readonly width: number;
  readonly focus: PanelFocus;
}

export function closedPanel(): RightPanelState {
  return { kind: "none", presentation: "parallel", width: 0, focus: "session" };
}

export function panelPresentation(availableWidth: number, requested: PanelPresentation): PanelPresentation {
  if (availableWidth < PARALLEL_MIN_WIDTH) return "fullscreen";
  return requested;
}

export function defaultPanelWidth(availableWidth: number): number {
  return Math.max(1, Math.floor(availableWidth / 2));
}

export function clampPanelWidth(desired: number, availableWidth: number): number {
  const half = Math.floor(availableWidth / 2);
  const roomForSession = availableWidth - SESSION_MIN_WIDTH;
  if (roomForSession < PANEL_MIN_WIDTH || half < PANEL_MIN_WIDTH) return Math.max(1, half);
  const upper = Math.min(half, roomForSession);
  return Math.max(PANEL_MIN_WIDTH, Math.min(Math.round(desired), upper));
}

export function openPanel(
  state: RightPanelState,
  kind: Exclude<RightPanelKind, "none">,
  availableWidth: number,
  requested: PanelPresentation = "parallel",
): RightPanelState {
  const presentation = panelPresentation(availableWidth, requested);
  const width = clampPanelWidth(state.width > 0 ? state.width : defaultPanelWidth(availableWidth), availableWidth);
  return {
    kind,
    presentation,
    width,
    focus: presentation === "fullscreen" ? "right" : state.focus,
  };
}

export function closePanel(): RightPanelState {
  return closedPanel();
}

export function toggleFocus(state: RightPanelState): RightPanelState {
  if (state.kind === "none") return state;
  if (state.presentation === "fullscreen") return { ...state, focus: "right" };
  return { ...state, focus: state.focus === "session" ? "right" : "session" };
}

export function setPresentation(state: RightPanelState, requested: PanelPresentation, availableWidth: number): RightPanelState {
  const presentation = panelPresentation(availableWidth, requested);
  return {
    ...state,
    presentation,
    focus: presentation === "fullscreen" ? "right" : state.focus,
  };
}

export function resizePanel(state: RightPanelState, desired: number, availableWidth: number): RightPanelState {
  return { ...state, width: clampPanelWidth(desired, availableWidth) };
}

export function isDoubleClick(now: number, previous: number | undefined): boolean {
  return previous !== undefined && now - previous >= 0 && now - previous <= DOUBLE_CLICK_MS;
}

export function separatorPosition(availableWidth: number, panelWidth: number): number {
  return Math.max(0, availableWidth - panelWidth - SEPARATOR_WIDTH);
}

export function focusForClick(state: RightPanelState, region: "session" | "right"): RightPanelState {
  if (state.kind === "none") return state;
  if (state.presentation === "fullscreen") return { ...state, focus: "right" };
  return { ...state, focus: region };
}

export function editorMuted(state: RightPanelState): boolean {
  return state.kind !== "none" && state.focus === "right";
}
