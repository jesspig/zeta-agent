import { createMemo, createSignal, untrack } from "solid-js";
import {
  canRedo,
  forkRequest,
  messageCopyText,
  redo,
  revertBanner,
  undo,
  type ForkRequest,
  type RevertBanner,
  type RevertState,
} from "../message-actions";
import { userTimelineItems, type TimelineItem } from "../transcript-navigation";
import type { TranscriptScrollState } from "../transcript-scroll";
import type { TimelineDisplayEntry, TimelineEntry } from "../timeline";
import type { MessageActionId } from "./transcript-menus";

interface TranscriptActionsOptions {
  readonly entries: () => readonly TimelineEntry[];
  readonly displayEntries: () => readonly TimelineDisplayEntry[];
  readonly scroll: () => TranscriptScrollState;
  readonly jumpToIndex: (index: number | undefined) => void;
  readonly copyText: (text: string) => boolean;
  readonly notify: (text: string) => void;
  readonly onRestorePrompt?: (text: string) => void;
  readonly onFork?: (request: ForkRequest) => void;
}

export interface TranscriptActions {
  revert(): RevertState;
  banner(): RevertBanner | undefined;
  menuIndex(): number | undefined;
  setMenuIndex(index: number | undefined): void;
  timelineOpen(): boolean;
  timelineItems(): readonly TimelineItem[];
  openTimeline(): void;
  closeTimeline(): void;
  undo(): void;
  redo(): void;
  copyCurrent(): void;
  copyMessageAt(index: number): void;
  activateMenu(id: MessageActionId): void;
}

/** 消息操作控制器：复制、撤销/重做、分叉菜单与时间线开关。 */
export function createTranscriptActions(options: TranscriptActionsOptions): TranscriptActions {
  const [revert, setRevert] = createSignal<RevertState>({});
  const [menuIndex, setMenuIndex] = createSignal<number | undefined>(undefined);
  const [timelineOpen, setTimelineOpen] = createSignal(false);
  const banner = createMemo(() => revertBanner(options.entries(), revert()));
  const timelineItems = createMemo(() => userTimelineItems(options.displayEntries()));

  const performUndo = (): void => {
    const result = undo(untrack(options.entries), untrack(revert));
    if (result.entryIndex === undefined) {
      options.notify("没有可撤销的消息");
      return;
    }
    setRevert(result.state);
    if (result.prompt !== undefined) options.onRestorePrompt?.(result.prompt);
    options.notify("已回退；重做可恢复");
  };

  const performRedo = (): void => {
    const current = untrack(revert);
    if (!canRedo(current)) {
      options.notify("没有可重做的操作");
      return;
    }
    setRevert(redo(current));
    options.notify("已重做");
  };

  const copyMessageAt = (index: number): void => {
    const entry = untrack(options.displayEntries)[index];
    if (entry === undefined) return;
    const text = messageCopyText(entry);
    if (text === undefined) {
      options.notify("该条目没有可复制的文本");
      return;
    }
    options.copyText(text);
  };

  const copyCurrent = (): void => {
    const target =
      untrack(options.scroll).navTarget ??
      untrack(options.displayEntries).findLastIndex((entry) => entry.kind === "assistant");
    if (target < 0) {
      options.notify("没有可复制的消息");
      return;
    }
    copyMessageAt(target);
  };

  const activateMenu = (id: MessageActionId): void => {
    const index = untrack(menuIndex);
    setMenuIndex(undefined);
    if (index === undefined) return;
    if (id === "jump") {
      options.jumpToIndex(index);
      return;
    }
    if (id === "revert") {
      performUndo();
      return;
    }
    if (id === "copy") {
      copyMessageAt(index);
      return;
    }
    const request = forkRequest(untrack(options.displayEntries), index);
    if (request === undefined) {
      options.notify("该消息无法分叉");
      return;
    }
    if (options.onFork === undefined) {
      options.notify("当前宿主不支持分叉");
      return;
    }
    options.onFork(request);
    options.notify("已请求分叉");
  };

  return {
    revert,
    banner,
    menuIndex,
    setMenuIndex,
    timelineOpen,
    timelineItems,
    openTimeline: () => setTimelineOpen(true),
    closeTimeline: () => setTimelineOpen(false),
    undo: performUndo,
    redo: performRedo,
    copyCurrent,
    copyMessageAt,
    activateMenu,
  };
}
