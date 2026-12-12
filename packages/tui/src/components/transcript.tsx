import { Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack, type JSX } from "solid-js";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import type { AgentMessage } from "@zeta-agent/agent";
import { createAgentSignals, type EventSource } from "../signal";
import {
  createTimelineState,
  groupTimelineEntries,
  mergeNotices,
  type TimelineDisplayEntry,
  type TimelineNoticeEntry,
  type TimelineState,
} from "../timeline";
import { useTheme } from "../theme-context";
import { useOsc } from "../osc-context";
import {
  captureScrollAnchor,
  createVariableLayout,
  restoreScrollFromAnchor,
  type VariableLayout,
} from "../virtual";
import {
  beginHome,
  closeFind,
  completeBackfill,
  completeHome,
  contentChanged,
  createInitialScroll,
  entriesAppended,
  failBackfill,
  failHome,
  jumpToLatest,
  navigateTo,
  nearBottom,
  nearTop,
  requestBackfill,
  resize,
  restoreMount,
  revealTail,
  scrollToLast,
  scrollToOffset,
  type TranscriptScrollState,
} from "../transcript-scroll";
import { VirtualList } from "./virtual-list";
import { StartupHeader, type TranscriptResources } from "./transcript-entries";
export { MarkdownView } from "./transcript-entries";
export type { TranscriptResources } from "./transcript-entries";
import { isExpandedGroup, estimateEntryHeight } from "./transcript-layout";
import { createTranscriptFind } from "./transcript-find";
import { createTranscriptActions } from "./transcript-actions";
import { createTranscriptKeyHandler } from "./transcript-keys";
import { createEntryRenderer } from "./transcript-entry-view";
import {
  cycleDetailLevel,
  detailLevelLabel,
  lastUserMessageIndex,
  nextMessageIndex,
  nextUserMessageIndex,
  previousMessageIndex,
  previousUserMessageIndex,
  type DetailLevel,
} from "../transcript-navigation";
import { MessageActionMenu, TranscriptTimeline } from "./transcript-menus";
import type { TranscriptActionsHandle } from "../transcript-commands";

interface TranscriptProps {
  readonly source: EventSource;
  readonly initialMessages?: readonly AgentMessage[];
  readonly cwd?: string;
  readonly resources?: TranscriptResources;
  readonly resetKey?: number;
  readonly notices?: readonly TimelineNoticeEntry[];
  readonly onRenderEntry?: (entry: TimelineDisplayEntry, index: number) => void;
  /** 回填更早历史；返回 false 表示失败（视口保持、不提示成功）。 */
  readonly onBackfill?: () => Promise<boolean> | boolean;
  /** 跳转首页前加载全部历史；返回 false 表示失败。 */
  readonly onLoadAllHistory?: () => Promise<boolean> | boolean;
  readonly onFork?: (request: { readonly entryIndex: number; readonly prompt: string }) => void;
  /** 撤销时把提示词恢复到输入区。 */
  readonly onRestorePrompt?: (text: string) => void;
  readonly sessionId?: string;
  /** 把动作句柄交给应用根，供会话级键位分发；卸载时以 undefined 撤销。 */
  readonly onReady?: (handle: TranscriptActionsHandle | undefined) => void;
  readonly onFindStateChange?: (open: boolean) => void;
  /** 转录内的菜单/时间线等覆盖层开关；打开时应暂停输入区。 */
  readonly onOverlayStateChange?: (open: boolean) => void;
}

const WHEEL_LINES = 3;
const TOAST_MS = 2000;

export function Transcript(props: TranscriptProps) {
  const theme = useTheme();
  const osc = useOsc();
  const signals = createAgentSignals(props.source, createTimelineState(props.initialMessages ?? []));
  const dimensions = useTerminalDimensions();
  const [state, setState] = createSignal<TimelineState>(createTimelineState(props.initialMessages ?? []));
  const [toolsExpanded, setToolsExpanded] = createSignal(false);
  const [thinkingExpanded, setThinkingExpanded] = createSignal(false);
  const [expandedTools, setExpandedTools] = createSignal<ReadonlySet<string>>(new Set());
  const [expandedThinking, setExpandedThinking] = createSignal<ReadonlySet<string>>(new Set());
  const [expandedGroups, setExpandedGroups] = createSignal<ReadonlySet<string>>(new Set());
  const [detail, setDetail] = createSignal<DetailLevel>("medium");
  const [grouping, setGrouping] = createSignal(true);
  const [hoverLatest, setHoverLatest] = createSignal(false);
  const [toast, setToast] = createSignal<string | undefined>(undefined);
  const [scroll, setScroll] = createSignal<TranscriptScrollState>(
    createInitialScroll(createVariableLayout(0, () => 1), 1),
  );

  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const notify = (text: string): void => {
    setToast(text);
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => setToast(undefined), TOAST_MS);
  };
  onCleanup(() => {
    if (toastTimer !== undefined) clearTimeout(toastTimer);
  });

  const copyText = (text: string): boolean => {
    if (text.length === 0) {
      notify("没有可复制的内容");
      return false;
    }
    try {
      osc.copySelection(text);
      notify("已复制");
      return true;
    } catch {
      notify("复制失败：剪贴板不可用");
      return false;
    }
  };

  let lastResetKey = props.resetKey ?? 0;
  const resetIfNeeded = (): void => {
    const key = props.resetKey ?? 0;
    if (key === lastResetKey) return;
    lastResetKey = key;
    const fresh = createTimelineState();
    signals.timeline.set(fresh);
    setState(fresh);
  };

  createEffect(() => {
    void props.resetKey;
    resetIfNeeded();
  });

  onMount(() => {
    const off = signals.timeline.subscribe((next) => {
      resetIfNeeded();
      setState(next);
    });
    onCleanup(() => {
      off();
      signals.dispose();
    });
  });

  const entries = createMemo(() => state().entries);
  const displayEntries = createMemo(() =>
    groupTimelineEntries(mergeNotices(entries(), props.notices ?? []), {
      grouping: grouping(),
      detail: detail(),
      thinkingVisible: thinkingExpanded(),
    }),
  );
  const hasConversation = createMemo(() => entries().length > 0);
  const width = createMemo(() => Math.max(20, dimensions().width));
  const viewport = createMemo(() => Math.max(1, dimensions().height));
  const keys = createMemo(() => displayEntries().map((entry) => entry.id));
  const isExpanded = (entry: TimelineDisplayEntry): boolean =>
    entry.kind === "tool-group"
      ? toolsExpanded() || isExpandedGroup(entry, expandedGroups(), detail())
      : isExpandedGroup(entry, expandedGroups(), detail());
  const layout = createMemo<VariableLayout>(() =>
    createVariableLayout(displayEntries().length, (index) =>
      estimateEntryHeight(displayEntries()[index]!, width(), isExpanded),
    ),
  );

  let previousLayout: VariableLayout | undefined;
  let previousViewport: number | undefined;
  createEffect(() => {
    const nextLayout = layout();
    const nextViewport = viewport();
    const before = previousLayout;
    const beforeViewport = previousViewport;
    previousLayout = nextLayout;
    previousViewport = nextViewport;
    if (before === undefined || beforeViewport === undefined) {
      setScroll((current) => entriesAppended(createInitialScroll(nextLayout, nextViewport), nextLayout));
      return;
    }
    if (beforeViewport !== nextViewport) {
      setScroll((current) => resize(current, before, beforeViewport, nextLayout, nextViewport));
      return;
    }
    setScroll((current) => entriesAppended(contentChanged(current, nextLayout, nextViewport), nextLayout));
  });

  const maybeBackfill = (): void => {
    const current = untrack(scroll);
    const currentLayout = untrack(layout);
    const height = untrack(viewport);
    if (nearTop(current, currentLayout, height)) {
      const request = requestBackfill(current);
      if (request !== undefined) {
        setScroll(request.state);
        const load = props.onBackfill?.() ?? true;
        Promise.resolve(load)
          .then((ok) => setScroll((next) => (ok === false ? failBackfill(next) : completeBackfill(next))))
          .catch(() => setScroll(failBackfill));
      }
    }
    if (nearBottom(untrack(scroll), currentLayout, height)) {
      setScroll((next) => revealTail(next, currentLayout));
    }
  };

  const applyScroll = (transition: (current: TranscriptScrollState) => TranscriptScrollState): void => {
    const before = untrack(scroll);
    setScroll(transition);
    const after = untrack(scroll);
    if (before.navTarget !== undefined && after.navTarget === undefined) {
      setScroll((current) => restoreMount(current, untrack(layout), untrack(viewport)));
    }
    maybeBackfill();
  };

  const jumpToIndex = (index: number | undefined): void => {
    if (index === undefined) return;
    applyScroll((current) => navigateTo(current, untrack(layout), untrack(viewport), index));
  };

  const goFirstMessage = async (): Promise<void> => {
    setScroll(beginHome);
    try {
      const ok = await (props.onLoadAllHistory?.() ?? true);
      if (ok === false) {
        setScroll(failHome);
        notify("加载历史失败");
        return;
      }
      setScroll((current) => completeHome(current, untrack(layout), untrack(viewport)));
    } catch {
      setScroll(failHome);
      notify("加载历史失败");
    }
  };

  const topEntryIndex = (): number => {
    return untrack(() => {
      const currentLayout = layout();
      const top = untrack(scroll).scrollTop;
      return currentLayout.count === 0 ? -1 : Math.min(currentLayout.count - 1, currentLayout.indexOfOffset(top));
    });
  };

  const goLastUserMessage = (): void => {
    jumpToIndex(lastUserMessageIndex(untrack(displayEntries)));
  };
  const goNextMessage = (): void => {
    jumpToIndex(nextMessageIndex(untrack(displayEntries), topEntryIndex()));
  };
  const goPreviousMessage = (): void => {
    jumpToIndex(previousMessageIndex(untrack(displayEntries), topEntryIndex()));
  };
  const goNextUserMessage = (): void => {
    jumpToIndex(nextUserMessageIndex(untrack(displayEntries), topEntryIndex()));
  };
  const goPreviousUserMessage = (): void => {
    jumpToIndex(previousUserMessageIndex(untrack(displayEntries), topEntryIndex()));
  };

  const restoreAnchor = (anchor: ReturnType<typeof captureScrollAnchor>): void => {
    const nextLayout = untrack(layout);
    const nextKeys = untrack(keys);
    const restored = anchor === undefined
      ? untrack(scroll).scrollTop
      : restoreScrollFromAnchor(nextLayout, nextKeys, anchor, untrack(viewport), untrack(scroll).scrollTop);
    applyScroll((current) => scrollToOffset(current, nextLayout, untrack(viewport), restored));
  };

  const cycleDetail = (): void => {
    const anchor = captureScrollAnchor(untrack(layout), untrack(keys), untrack(scroll).scrollTop);
    const next = cycleDetailLevel(untrack(detail));
    setDetail(next);
    restoreAnchor(anchor);
    notify(`详细度：${detailLevelLabel(next)}`);
  };

  const toggleGrouping = (): void => {
    const anchor = captureScrollAnchor(untrack(layout), untrack(keys), untrack(scroll).scrollTop);
    setGrouping((value) => !value);
    restoreAnchor(anchor);
    notify(`分组：${untrack(grouping) ? "开" : "关"}`);
  };

  const toggleGroup = (id: string): void => {
    const index = untrack(displayEntries).findIndex((entry) => entry.id === id);
    const following = untrack(scroll).followBottom;
    const before = index >= 0 ? untrack(layout).offsetOf(index) - untrack(scroll).scrollTop : 0;
    setExpandedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (following || index < 0) return;
    const after = untrack(layout).offsetOf(index);
    applyScroll((current) => scrollToOffset(current, untrack(layout), untrack(viewport), after - before));
  };

  const find = createTranscriptFind({
    entries: displayEntries,
    layout,
    viewport,
    applyScroll,
  });
  createEffect(() => { props.onFindStateChange?.(find.isOpen()); onCleanup(() => props.onFindStateChange?.(false)); });

  const actions = createTranscriptActions({
    entries,
    displayEntries,
    scroll,
    jumpToIndex,
    copyText,
    notify,
    onRestorePrompt: props.onRestorePrompt,
    onFork: props.onFork,
  });

  createEffect(() => {
    props.onOverlayStateChange?.(actions.timelineOpen() || actions.menuIndex() !== undefined);
    onCleanup(() => props.onOverlayStateChange?.(false));
  });

  const handleReady: TranscriptActionsHandle = {
    copy: actions.copyCurrent,
    undo: actions.undo,
    redo: actions.redo,
    openTimeline: actions.openTimeline,
    find: find.toggle,
    detailNext: cycleDetail,
  };
  onMount(() => {
    props.onReady?.(handleReady);
    onCleanup(() => props.onReady?.(undefined));
  });

  const toggleTool = (id: string): void => {
    setExpandedTools((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleThinking = (id: string): void => {
    setExpandedThinking((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  useKeyboard(createTranscriptKeyHandler({
    find,
    isModalOpen: () => actions.timelineOpen() || actions.menuIndex() !== undefined,
    scroll,
    layout,
    viewport,
    displayEntries,
    applyScroll,
    goFirstMessage: () => { void goFirstMessage(); },
    goLastUserMessage,
    goNextMessage,
    goPreviousMessage,
    goNextUserMessage,
    goPreviousUserMessage,
    toggleGroup,
    cycleDetail,
    toggleGrouping,
    toggleTools: () => setToolsExpanded((value) => !value),
    toggleThinking: () => setThinkingExpanded((value) => !value),
  }));

  const renderEntry = createEntryRenderer({
    find,
    actions,
    toolsExpanded,
    expandedTools,
    thinkingExpanded,
    expandedThinking,
    isExpanded,
    toggleGroup,
    toggleTool,
    toggleThinking,
    cwd: props.cwd,
  });

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <Show when={find.isOpen()}>
        <box height={1} flexShrink={0} paddingLeft={1}>
          <text>
            <span style={{ fg: theme.color("accent") }}>{`查找: ${find.query()}`}</span>
            <span style={{ fg: theme.color("muted") }}>
              {`  ${find.countLabel()}  [Enter] 下一个 [Shift+Enter] 上一个 [Esc] 关闭`}
            </span>
          </text>
        </box>
      </Show>
      <scrollbox
        flexGrow={1}
        stickyScroll={true}
        stickyStart="bottom"
        onMouseScroll={(event) => {
          const direction = event.scroll?.direction;
          if (direction !== "up" && direction !== "down") return;
          event.preventDefault();
          event.stopPropagation();
          applyScroll((current) =>
            scrollToOffset(
              current,
              untrack(layout),
              untrack(viewport),
              current.scrollTop + (direction === "up" ? -WHEEL_LINES : WHEEL_LINES),
            ),
          );
        }}
      >
        <box flexDirection="column" width="100%">
          <Show when={!hasConversation()}>
            <StartupHeader resources={props.resources} />
          </Show>
          <VirtualList
            items={displayEntries()}
            estimateHeight={(entry, index) => estimateEntryHeight(displayEntries()[index] ?? entry, width(), isExpanded)}
            viewportHeight={viewport()}
            scrollTop={scroll().scrollTop}
            mountStart={scroll().mount.start}
            mountEnd={scroll().mount.end}
            onRenderItem={props.onRenderEntry}
          >
            {(entry, index) => renderEntry(entry, index)}
          </VirtualList>
        </box>
      </scrollbox>
      <Show when={actions.banner()}>
        {(value: () => NonNullable<ReturnType<typeof actions.banner>>) => (
          <box flexShrink={0} onMouseUp={actions.redo}>
            <text fg={theme.color("warning")}>
              {`已回退 ${value().count} 条消息：${value().summary}  ·  ${value().redoHint}`}
            </text>
          </box>
        )}
      </Show>
      <Show when={!scroll().followBottom}>
        <box
          flexShrink={0}
          onMouseUp={() => applyScroll((current) => jumpToLatest(current, untrack(layout), untrack(viewport)))}
          onMouseOver={() => setHoverLatest(true)}
          onMouseOut={() => setHoverLatest(false)}
        >
          <text fg={theme.color(hoverLatest() ? "info" : "muted")}>↓ 跳转最新</text>
        </box>
      </Show>
      <Show when={toast()}>
        <box flexShrink={0}>
          <text fg={theme.color("muted")}>{toast()}</text>
        </box>
      </Show>
      <Show when={actions.timelineOpen()}>
        <TranscriptTimeline
          items={actions.timelineItems()}
          onJump={(index) => {
            actions.closeTimeline();
            jumpToIndex(index);
          }}
          onClose={actions.closeTimeline}
        />
      </Show>
      <Show when={actions.menuIndex() !== undefined}>
        {() => {
          const index = () => actions.menuIndex() ?? 0;
          const entry = () => displayEntries()[index()];
          return (
            <Show when={entry()}>
              {(value: () => TimelineDisplayEntry) => (
                <MessageActionMenu
                  entry={value()}
                  onAction={actions.activateMenu}
                  onClose={() => actions.setMenuIndex(undefined)}
                />
              )}
            </Show>
          );
        }}
      </Show>
    </box>
  );
}