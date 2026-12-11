import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type JSX } from "solid-js";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import type { AgentMessage } from "@zeta-agent/agent";
import { createAgentSignals, type EventSource } from "../signal";
import {
  applyTimelineEvent,
  createTimelineState,
  groupTimelineEntries,
  type TimelineDisplayEntry,
  type TimelineNoticeEntry,
  type TimelineState,
} from "../timeline";
import { useTheme } from "../theme-context";
import {
  captureScrollAnchor,
  createVariableLayout,
  isAtBottom,
  restoreScrollFromAnchor,
  type ScrollAnchor,
} from "../virtual";
import { estimateTextHeight, VirtualList } from "./virtual-list";
import { AssistantMessage, Notice, StartupHeader, ToolBlock, ToolGroupBlock, UserMessage, type TranscriptResources } from "./transcript-entries";
export { MarkdownView } from "./transcript-entries";
export type { TranscriptResources } from "./transcript-entries";
import { findEntryIndices, stepFindHit } from "../find";



interface TranscriptProps {
  readonly source: EventSource;
  readonly initialMessages?: readonly AgentMessage[];
  readonly cwd?: string;
  readonly resources?: TranscriptResources;
  /** 变化时重置时间线（/clear /new）。 */
  readonly resetKey?: number;
  /** 宿主注入的提示行（追加在时间线末尾）。 */
  readonly notices?: readonly TimelineNoticeEntry[];
  /** 测试/观测 seam：每个真正实例化的时间线条目回调一次。 */
  readonly onRenderEntry?: (entry: TimelineDisplayEntry, index: number) => void;
}

/** 长会话行高估计：条目文本 + 容器边距；上限防止单个巨型工具输出撑爆窗口计算；组行按展开态合计子条目。 */
function estimateEntryHeight(
  entry: TimelineDisplayEntry,
  width: number,
  expandedGroups?: ReadonlySet<string>,
): number {
  if (entry.kind === "tool-group") {
    if (expandedGroups !== undefined && expandedGroups.has(entry.id)) {
      return entry.tools.reduce((sum, tool) => sum + estimateEntryHeight(tool, width), 0) + 3;
    }
    return 3;
  }
  const text = entry.kind === "tool" ? `${entry.name} ${JSON.stringify(entry.args ?? {})}` : JSON.stringify(entry);
  const chrome = entry.kind === "user" || entry.kind === "tool" ? 3 : 1;
  return estimateTextHeight(text, width) + chrome;
}

/**
 * 对话视口：单一时间线内联渲染用户消息、思考、助手正文与工具执行。
 * Ctrl+O 全局展开/折叠工具输出，Ctrl+T 全局展开/折叠思考块（与目标终端 UI 一致）。
 */
export function Transcript(props: TranscriptProps) {
  const theme = useTheme();
  // 种子时间线：历史消息先填入信号时间线，实时事件在其上追加，避免首事件冲掉历史条目。
  const signals = createAgentSignals(props.source, createTimelineState(props.initialMessages ?? []));
  const dimensions = useTerminalDimensions();
  const [state, setState] = createSignal<TimelineState>(createTimelineState(props.initialMessages ?? []));
  const [toolsExpanded, setToolsExpanded] = createSignal(false);
  // 推理默认最小模式（单行摘要），Ctrl+T 或点击展开由 thinkingExpanded 全局切换。
  const [thinkingExpanded, setThinkingExpanded] = createSignal(false);
  const [expandedGroups, setExpandedGroups] = createSignal<ReadonlySet<string>>(new Set());
  const toggleGroup = (id: string) =>
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  let lastResetKey = props.resetKey ?? 0;
  const resetIfNeeded = (): void => {
    const key = props.resetKey ?? 0;
    if (key !== lastResetKey) {
      lastResetKey = key;
      const fresh = createTimelineState();
      signals.timeline.set(fresh);
      setState(fresh);
    }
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

  useKeyboard((key) => {
    if (key.eventType === "release") return;
    if (key.ctrl && key.name === "f") {
      key.preventDefault();
      key.stopPropagation();
      setFindOpen((open) => !open);
      return;
    }
    if (findOpen()) {
      if (key.name === "escape") {
        key.preventDefault();
        key.stopPropagation();
        setFindOpen(false);
        return;
      }
      if (key.name === "return" || key.name === "enter") {
        key.preventDefault();
        key.stopPropagation();
        jumpToHit(key.shift ? -1 : 1);
        return;
      }
      if (key.name === "up" || key.name === "down") {
        key.preventDefault();
        key.stopPropagation();
        jumpToHit(key.name === "up" ? -1 : 1);
        return;
      }
      if (key.name === "backspace") {
        key.preventDefault();
        key.stopPropagation();
        setFindQuery((value) => value.slice(0, -1));
        return;
      }
      const typed = key.sequence !== undefined && key.sequence.length === 1 ? key.sequence : key.name;
      if (typed.length === 1 && !key.ctrl && !key.meta) {
        key.preventDefault();
        key.stopPropagation();
        setFindQuery((value) => value + typed);
        return;
      }
    }
    if (key.ctrl && key.name === "home") {
      key.preventDefault();
      key.stopPropagation();
      scrollToDisplayIndex(0);
      return;
    }
    if (key.ctrl && key.name === "end") {
      key.preventDefault();
      key.stopPropagation();
      scrollToLast();
      return;
    }
    if (key.name === "pageup" || (key.ctrl && key.name === "up")) {
      key.preventDefault();
      key.stopPropagation();
      moveScroll(-Math.max(1, viewport() - 2));
      return;
    }
    if (key.name === "pagedown" || (key.ctrl && key.name === "down")) {
      key.preventDefault();
      key.stopPropagation();
      moveScroll(Math.max(1, viewport() - 2));
      return;
    }
    if (key.ctrl && key.name === "o") {
      key.preventDefault();
      key.stopPropagation();
      setToolsExpanded((value) => !value);
      return;
    }
    if (key.ctrl && key.name === "t") {
      key.preventDefault();
      key.stopPropagation();
      setThinkingExpanded((value) => !value);
    }
  });

  const entries = createMemo(() => state().entries);
  const displayEntries = createMemo(() => groupTimelineEntries(entries()));
  const hasConversation = createMemo(() => entries().length > 0);
  const width = createMemo(() => Math.max(20, dimensions().width));
  const viewport = createMemo(() => Math.max(1, dimensions().height));
  const keys = createMemo(() => displayEntries().map((entry) => entry.id));
  const layout = createMemo(() =>
    createVariableLayout(displayEntries().length, (index) =>
      estimateEntryHeight(displayEntries()[index]!, width(), expandedGroups()),
    ),
  );
  const maxScroll = createMemo(() => Math.max(0, layout().totalHeight - viewport()));
  const virtualized = createMemo(() => layout().totalHeight > viewport() * 2);
  const [scrollTop, setScrollTop] = createSignal(0);
  const [followBottom, setFollowBottom] = createSignal(true);
  const [findOpen, setFindOpen] = createSignal(false);
  const [findQuery, setFindQuery] = createSignal("");
  const [hitIndex, setHitIndex] = createSignal(0);
  const hits = createMemo(() => findEntryIndices(displayEntries(), findQuery()));
  // 跳转后保持视口：条目变化时优先保住跳转位置，不被底部跟随或旧锚点拉走（AC-13）。
  let jumpHold = false;
  const scrollToDisplayIndex = (index: number): void => {
    const target = Math.max(0, Math.min(maxScroll(), layout().offsetOf(index) - Math.floor(viewport() / 2)));
    setScrollTop(target);
    setFollowBottom(isAtBottom(layout(), target, viewport()));
    jumpHold = !isAtBottom(layout(), target, viewport());
    previousAnchor = captureScrollAnchor(layout(), keys(), target);
  };
  const scrollToLast = (): void => {
    setScrollTop(maxScroll());
    setFollowBottom(true);
    jumpHold = false;
    previousAnchor = captureScrollAnchor(layout(), keys(), maxScroll());
  };
  const jumpToHit = (delta: number): void => {
    const currentHits = hits();
    if (currentHits.length === 0) return;
    const next = stepFindHit(hitIndex(), delta, currentHits.length);
    setHitIndex(next);
    scrollToDisplayIndex(currentHits[next]!);
  };
  createEffect(on(findQuery, (q) => {
    setHitIndex(0);
    const currentHits = findEntryIndices(displayEntries(), q);
    if (currentHits.length > 0) scrollToDisplayIndex(currentHits[0]!);
  }));

  let previousKeys: readonly string[] = [];
  let previousAnchor: ScrollAnchor | undefined;
  createEffect(() => {
    const currentKeys = keys();
    const currentLayout = layout();
    const height = viewport();
    const top = untrack(() => scrollTop());
    if (jumpHold && currentLayout.totalHeight > height * 2) {
      if (isAtBottom(currentLayout, top, height)) jumpHold = false;
      else {
        previousAnchor = captureScrollAnchor(currentLayout, currentKeys, top);
        previousKeys = currentKeys;
        return;
      }
    }
    const following = untrack(() => followBottom());
    let next = 0;
    // 短会话走完整渲染：滚动偏移恒为 0，保持既有逐条布局与帧快照。
    if (currentKeys.length > 0 && currentLayout.totalHeight > height * 2) {
      next = top;
      if (following || previousKeys.length === 0) {
        next = Math.max(0, currentLayout.totalHeight - height);
      } else if (previousAnchor !== undefined) {
        next = restoreScrollFromAnchor(currentLayout, currentKeys, previousAnchor, height, top);
      }
      next = Math.min(maxScroll(), next);
    }
    if (next !== top) setScrollTop(next);
    previousAnchor = captureScrollAnchor(currentLayout, currentKeys, next);
    previousKeys = currentKeys;
    setFollowBottom(isAtBottom(currentLayout, next, height));
  });

  const moveScroll = (delta: number): void => {
    const next = Math.max(0, Math.min(maxScroll(), untrack(() => scrollTop()) + delta));
    setScrollTop(next);
    setFollowBottom(isAtBottom(layout(), next, viewport()));
    jumpHold = !isAtBottom(layout(), next, viewport());
  };

  const renderEntry = (entry: TimelineDisplayEntry): JSX.Element => {
    if (entry.kind === "user") return <UserMessage entry={entry} />;
    if (entry.kind === "tool") {
      return <ToolBlock entry={entry} expanded={toolsExpanded()} cwd={props.cwd} />;
    }
    if (entry.kind === "tool-group") {
      return (
        <ToolGroupBlock
          group={entry}
          expanded={toolsExpanded() || expandedGroups().has(entry.id)}
          toolsExpanded={toolsExpanded()}
          cwd={props.cwd}
          onToggle={() => toggleGroup(entry.id)}
        />
      );
    }
    if (entry.kind === "notice") return <Notice entry={entry} />;
    return <AssistantMessage entry={entry} thinkingExpanded={thinkingExpanded()} />;
  };

  void width;
  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <Show when={findOpen()}>
        <box height={1} flexShrink={0} paddingLeft={1}>
          <text>
            <span style={{ fg: theme.color("accent") }}>{`查找: ${findQuery()}`}</span>
            <span style={{ fg: theme.color("muted") }}>
              {`  ${hits().length > 0 ? `${hitIndex() + 1}/${hits().length}` : "无结果"}  [Enter] 下一个 [Esc] 关闭`}
            </span>
          </text>
        </box>
      </Show>
      <scrollbox flexGrow={1} stickyScroll={true} stickyStart="bottom">
      <box flexDirection="column" width="100%">
        <Show when={!hasConversation()}>
          <StartupHeader resources={props.resources} />
        </Show>
        <VirtualList
          items={displayEntries()}
          estimateHeight={(entry, index) => estimateEntryHeight(displayEntries()[index] ?? entry, width(), expandedGroups())}
          viewportHeight={viewport()}
          scrollTop={scrollTop()}
          overscan={2}
          enabled={virtualized()}
          onRenderItem={props.onRenderEntry}
        >
          {(entry) => renderEntry(entry)}
        </VirtualList>
        <For each={props.notices ?? []}>{(notice) => <Notice entry={notice} />}</For>
      </box>
      </scrollbox>
    </box>
  );
}

export { applyTimelineEvent };
