import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack, type JSX } from "solid-js";
import { TextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import type { AgentMessage } from "@zeta-agent/agent";
import { createAgentSignals, type EventSource } from "../signal";
import {
  applyTimelineEvent,
  createTimelineState,
  groupTimelineEntries,
  type TimelineAssistantEntry,
  type TimelineDisplayEntry,
  type TimelineEntry,
  type TimelineNoticeEntry,
  type TimelineState,
  type TimelineToolEntry,
  type TimelineToolGroupEntry,
  type TimelineUserEntry,
} from "../timeline";
import { presentTool, type StyledLine, type StyledRun } from "../tool-view";
import { atLeastWidth, truncateRuns } from "../display-width";
import { parseMarkdown } from "../markdown-blocks";
import { extractMarkdownLinks } from "../osc";
import { useOsc } from "../osc-context";
import { useTheme } from "../theme-context";
import {
  captureScrollAnchor,
  createVariableLayout,
  isAtBottom,
  restoreScrollFromAnchor,
  type ScrollAnchor,
} from "../virtual";
import { estimateTextHeight, VirtualList } from "./virtual-list";


export interface TranscriptResources {
  readonly models?: readonly string[];
  readonly prompts?: readonly string[];
  readonly extensions?: readonly string[];
  readonly skills?: readonly string[];
}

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

function formatDurationMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

/** 推理摘要：首个非空行（最小模式单行呈现用）。 */
function thinkingSummary(text: string): string {
  const first = text.split("\n").map((line) => line.trim()).find((line) => line.length > 0);
  return first === undefined || first.length === 0 ? "Thinking..." : first;
}

/** 一行样式化文本：run → span，保留主题 token 与粗斜体属性。 */
function StyledLineText(props: { readonly line: StyledLine }) {
  const theme = useTheme();
  return (
    <text>
      <For each={props.line}>
        {(run: StyledRun) => {
          return (
            <span style={{ fg: run.token === undefined ? undefined : theme.color(run.token), bold: run.bold, italic: run.italic }}>
              {run.text}
            </span>
          );
        }}
      </For>
    </text>
  );
}

/** 一段 Markdown：逐行投影为样式化文本。 */
export function MarkdownView(props: { readonly text: string; readonly italic?: boolean; readonly token?: StyledRun["token"] }) {
  const theme = useTheme();
  const osc = useOsc();
  const dimensions = useTerminalDimensions();
  const width = () => atLeastWidth(dimensions().width);
  const lines = createMemo(() => parseMarkdown(props.text));
  // 产线触发 OSC 8：每显示一条 Markdown 链接，就向终端登记对应 URL 的超链接。
  createEffect(() => {
    for (const url of extractMarkdownLinks(props.text)) osc.link(url);
  });
  return (
    <box flexDirection="column">
      <For each={lines()}>
        {(line) => {
          const fitted = () => truncateRuns(line, width());
          return (
            <text>
              <Show when={fitted().runs.length > 0} fallback={<span style={{}}>{" "}</span>}>
                <For each={fitted().runs}>
                  {(run) => (
                    <span style={{ fg: theme.color(run.token ?? props.token ?? "text"), bold: run.bold, italic: props.italic }}>
                      {run.text}
                    </span>
                  )}
                </For>
                <Show when={fitted().truncated}><span>…</span></Show>
              </Show>
            </text>
          );
        }}
      </For>
    </box>
  );
}

function UserMessage(props: { readonly entry: TimelineUserEntry }) {
  const theme = useTheme();
  return (
    <box
      flexDirection="column"
      width="100%"
      backgroundColor={theme.color("userMessageBg")}
      paddingLeft={1}
      paddingRight={1}
      paddingTop={1}
      paddingBottom={1}
    >
      <MarkdownView text={props.entry.text} token="userMessageText" />
    </box>
  );
}

function ThinkingRun(props: { readonly text: string; readonly expanded: boolean; readonly streaming: boolean }) {
  const theme = useTheme();
  return (
    <Show
      when={props.expanded}
      fallback={
        <text fg={theme.color("thinkingText")} attributes={TextAttributes.ITALIC}>
          {thinkingSummary(props.text)}
        </text>
      }
    >
      <box flexDirection="column">
        <MarkdownView text={props.text} italic={true} token="thinkingText" />
      </box>
    </Show>
  );
}

function AssistantMessage(props: { readonly entry: TimelineAssistantEntry; readonly thinkingExpanded: boolean }) {
  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1} marginBottom={1}>
      <Show when={props.entry.thinking.trim().length > 0}>
        <ThinkingRun
          text={props.entry.thinking}
          expanded={props.thinkingExpanded}
          streaming={props.entry.streaming}
        />
        <Show when={props.entry.text.trim().length > 0}>
          <text>{" "}</text>
        </Show>
      </Show>
      <Show when={props.entry.text.trim().length > 0}>
        <MarkdownView
          text={props.entry.text}
          token={props.entry.text.trimStart().startsWith("Error:") ? "error" : "text"}
        />
      </Show>
    </box>
  );
}

function ToolBlock(props: { readonly entry: TimelineToolEntry; readonly expanded: boolean; readonly cwd?: string }) {
  const theme = useTheme();
  const view = createMemo(() => presentTool(props.entry, { cwd: props.cwd, expanded: props.expanded }));
  const background = () => {
    if (props.entry.status === "running") return theme.color("toolPendingBg");
    if (props.entry.status === "error") return theme.color("toolErrorBg");
    return theme.color("toolSuccessBg");
  };
  return (
    <box
      flexDirection="column"
      width="100%"
      backgroundColor={background()}
      paddingLeft={1}
      paddingRight={1}
      paddingTop={1}
      paddingBottom={1}
      marginBottom={1}
    >
      <StyledLineText line={view().header} />
      <Show when={view().body.length > 0}>
        <text> </text>
        <For each={view().body}>{(line) => <StyledLineText line={line} />}</For>
      </Show>
      <Show when={view().note !== undefined}>
        <text> </text>
        <StyledLineText line={view().note!} />
      </Show>
    </box>
  );
}

/**
 * 工具组行：折叠时只显示摘要头（标签、条数、耗时），展开后逐条渲染子工具卡片；
 * 全局工具展开（Ctrl+O）时组行强制展开。组行高度不随流式子条目更新而丢展开态（以组 id 为键）。
 */
function ToolGroupBlock(props: {
  readonly group: TimelineToolGroupEntry;
  readonly expanded: boolean;
  readonly toolsExpanded: boolean;
  readonly cwd?: string;
  readonly onToggle: () => void;
}) {
  const theme = useTheme();
  const background = () => {
    if (props.group.hasError) return theme.color("toolErrorBg");
    if (props.group.running) return theme.color("toolPendingBg");
    return theme.color("toolSuccessBg");
  };
  const header = () =>
    `${props.expanded ? "▾" : "▸"} ${props.group.label}（${props.group.count} 项）` +
    `${props.group.durationMs > 0 ? ` · ${formatDurationMs(props.group.durationMs)}` : ""}` +
    `${props.group.running ? " · 运行中" : ""}`;
  return (
    <box flexDirection="column" marginBottom={1}>
      <box
        flexDirection="column"
        backgroundColor={background()}
        paddingLeft={1}
        paddingRight={1}
        paddingTop={1}
        paddingBottom={1}
        onMouseUp={() => props.onToggle()}
      >
        <text fg={theme.color("toolTitle")}>{header()}</text>
      </box>
      <Show when={props.expanded}>
        <box flexDirection="column" paddingLeft={2}>
          <For each={props.group.tools}>
            {(tool) => <ToolBlock entry={tool} expanded={props.toolsExpanded} cwd={props.cwd} />}
          </For>
        </box>
      </Show>
    </box>
  );
}

function Notice(props: { readonly entry: TimelineNoticeEntry }) {
  const theme = useTheme();
  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1} marginBottom={1}>
      <text fg={theme.color(props.entry.tone)}>{props.entry.text}</text>
    </box>
  );
}

function StartupHeader(props: { readonly resources?: TranscriptResources }) {
  const theme = useTheme();
  const rows = createMemo<readonly { readonly text: string; readonly token: "muted" | "warning" | "info" | "success" }[]>(() => {
    const resources = props.resources;
    const out: { text: string; token: "muted" | "warning" | "info" | "success" }[] = [];
    if ((resources?.models?.length ?? 0) > 0) {
      out.push({ text: `[Models] ${resources!.models!.join(", ")}`, token: "muted" });
    }
    if ((resources?.prompts?.length ?? 0) > 0) {
      out.push({ text: `[Prompts] ${resources!.prompts!.map((name) => `/${name}`).join(", ")}`, token: "warning" });
    }
    if ((resources?.skills?.length ?? 0) > 0) {
      out.push({ text: `[Skills] ${resources!.skills!.join(", ")}`, token: "info" });
    }
    if ((resources?.extensions?.length ?? 0) > 0) {
      out.push({ text: `[Extensions] ${resources!.extensions!.join(", ")}`, token: "info" });
    }
    if (out.length > 0) out.push({ text: " ", token: "muted" });
    out.push({ text: "✓ New session started", token: "success" });
    return out;
  });
  return (
    <box flexDirection="column" marginBottom={1}>
      <text>
        <For each={rows()}>
          {(row, index) => (
            <span style={{ fg: theme.color(row.token) }}>
              {row.text + (index() < rows().length - 1 ? "\n" : "")}
            </span>
          )}
        </For>
      </text>
    </box>
  );
}

/**
 * 对话视口：单一时间线内联渲染用户消息、思考、助手正文与工具执行。
 * Ctrl+O 全局展开/折叠工具输出，Ctrl+T 全局展开/折叠思考块（与目标终端 UI 一致）。
 */
export function Transcript(props: TranscriptProps) {
  const signals = createAgentSignals(props.source);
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

  let previousKeys: readonly string[] = [];
  let previousAnchor: ScrollAnchor | undefined;
  createEffect(() => {
    const currentKeys = keys();
    const currentLayout = layout();
    const height = viewport();
    const top = untrack(() => scrollTop());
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
  );
}

export { applyTimelineEvent };
