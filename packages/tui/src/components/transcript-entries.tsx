import { For, Show, createEffect, createMemo, type JSX } from "solid-js";
import { TextAttributes } from "@opentui/core";
import { useTerminalDimensions } from "@opentui/solid";
import { parseMarkdown } from "../markdown-blocks";
import { extractMarkdownLinks } from "../osc";
import { useOsc } from "../osc-context";
import { useTheme } from "../theme-context";
import { atLeastWidth, truncateRuns } from "../display-width";
import { presentTool, type StyledLine, type StyledRun } from "../tool-view";
import type {
  TimelineAssistantEntry,
  TimelineCompactionEntry,
  TimelineDisplayEntry,
  TimelineGroupEntry,
  TimelineNoticeEntry,
  TimelineToolEntry,
  TimelineToolGroupEntry,
  TimelineUserEntry,
} from "../timeline";

export interface TranscriptResources {
  readonly models?: readonly string[];
  readonly prompts?: readonly string[];
  readonly skills?: readonly string[];
  readonly extensions?: readonly string[];
}

function formatDurationMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function thinkingSummary(text: string): string {
  const first = text.split("\n").map((line) => line.trim()).find((line) => line.length > 0);
  return first === undefined || first.length === 0 ? "Thinking..." : first;
}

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

export interface HighlightSpec {
  readonly query: string;
  readonly current: boolean;
  readonly token: "warning" | "accent";
}

/** 在最终显示文本上切分高亮区间：不改变未命中文本，命中片段单独成 run。 */
function highlightRuns(
  runs: readonly StyledRun[],
  query: string,
  token: StyledRun["token"],
): StyledRun[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...runs];
  const out: StyledRun[] = [];
  for (const run of runs) {
    const haystack = run.text.toLowerCase();
    let from = 0;
    for (;;) {
      const at = haystack.indexOf(needle, from);
      if (at < 0) {
        if (from < run.text.length) out.push({ ...run, text: run.text.slice(from) });
        break;
      }
      if (at > from) out.push({ ...run, text: run.text.slice(from, at) });
      out.push({ text: run.text.slice(at, at + needle.length), token, bold: true });
      from = at + needle.length;
    }
  }
  return out;
}

export function MarkdownView(props: {
  readonly text: string;
  readonly italic?: boolean;
  readonly token?: StyledRun["token"];
  readonly highlight?: HighlightSpec;
}) {
  const theme = useTheme();
  const osc = useOsc();
  const dimensions = useTerminalDimensions();
  const width = () => atLeastWidth(dimensions().width);
  const lines = createMemo(() => parseMarkdown(props.text));
  createEffect(() => {
    for (const url of extractMarkdownLinks(props.text)) osc.link(url);
  });
  return (
    <box flexDirection="column">
      <For each={lines()}>
        {(line) => {
          const fitted = () => truncateRuns(line, width());
          const highlighted = () => {
            const spec = props.highlight;
            const runs = fitted().runs;
            return spec === undefined ? runs : highlightRuns(runs, spec.query, spec.token);
          };
          return (
            <text>
              <Show when={fitted().runs.length > 0} fallback={<span style={{}}>{" "}</span>}>
                <For each={highlighted()}>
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

export function UserMessage(props: {
  readonly entry: TimelineUserEntry;
  readonly highlight?: HighlightSpec;
  readonly onActivate?: () => void;
}) {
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
      onMouseUp={props.onActivate === undefined ? undefined : () => props.onActivate?.()}
    >
      <MarkdownView text={props.entry.text} token="userMessageText" highlight={props.highlight} />
    </box>
  );
}

function ThinkingRun(props: {
  readonly text: string;
  readonly expanded: boolean;
  readonly streaming: boolean;
  readonly highlight?: HighlightSpec;
  readonly onToggle?: () => void;
}) {
  const theme = useTheme();
  return (
    <Show
      when={props.expanded}
      fallback={
        <text
          fg={theme.color("thinkingText")}
          attributes={TextAttributes.ITALIC}
          onMouseUp={props.onToggle === undefined ? undefined : () => props.onToggle?.()}
        >
          {thinkingSummary(props.text)}
        </text>
      }
    >
      <box flexDirection="column" onMouseUp={props.onToggle === undefined ? undefined : () => props.onToggle?.()}>
        <MarkdownView text={props.text} italic={true} token="thinkingText" highlight={props.highlight} />
      </box>
    </Show>
  );
}

export function AssistantMessage(props: {
  readonly entry: TimelineAssistantEntry;
  readonly thinkingExpanded: boolean;
  readonly onToggleThinking?: () => void;
  readonly highlight?: HighlightSpec;
}) {
  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1} marginBottom={1}>
      <Show when={props.entry.thinking.trim().length > 0}>
        <ThinkingRun
          text={props.entry.thinking}
          expanded={props.thinkingExpanded}
          streaming={props.entry.streaming}
          highlight={props.highlight}
          onToggle={props.onToggleThinking}
        />
        <Show when={props.entry.text.trim().length > 0}>
          <text>{" "}</text>
        </Show>
      </Show>
      <Show when={props.entry.text.trim().length > 0}>
        <MarkdownView
          text={props.entry.text}
          token={props.entry.text.trimStart().startsWith("Error:") ? "error" : "text"}
          highlight={props.highlight}
        />
      </Show>
    </box>
  );
}

export function ToolBlock(props: {
  readonly entry: TimelineToolEntry;
  readonly expanded: boolean;
  readonly cwd?: string;
  readonly onToggle?: () => void;
}) {
  const theme = useTheme();
  const view = createMemo(() => presentTool(props.entry, { cwd: props.cwd, expanded: props.expanded }));
  const expandable = () => view().body.length > 0 || entryHasMore(props.entry);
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
      onMouseUp={() => {
        if (expandable()) props.onToggle?.();
      }}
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

/** 工具是否还有可展开的输入或输出。 */
function entryHasMore(entry: TimelineToolEntry): boolean {
  return entry.result !== undefined || entry.partialResult !== undefined;
}

export function TranscriptGroupBlock(props: {
  readonly group: TimelineGroupEntry;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly renderChild: (entry: TimelineDisplayEntry) => JSX.Element;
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
          <For each={props.group.children}>{(child) => props.renderChild(child)}</For>
        </box>
      </Show>
    </box>
  );
}

export function ToolGroupBlock(props: {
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

export function CompactionBlock(props: { readonly entry: TimelineCompactionEntry }) {
  const theme = useTheme();
  const label = (): string => {
    switch (props.entry.phase) {
      case "queued":
        return "等待压缩上下文";
      case "running":
        return "正在压缩上下文";
      case "done":
        return `已压缩上下文${props.entry.summary !== undefined && props.entry.summary.length > 0 ? "：" + props.entry.summary : ""}`;
      case "failed":
        return `压缩失败${props.entry.error !== undefined ? "：" + props.entry.error : ""}`;
      case "cancelled":
        return "压缩已取消";
    }
  };
  const color = (): string =>
    props.entry.phase === "failed"
      ? theme.color("error")
      : props.entry.phase === "done"
        ? theme.color("success")
        : theme.color("muted");
  return (
    <box flexDirection="column" paddingTop={1} paddingBottom={1}>
      <text fg={color()}>{`── ${label()} ──`}</text>
    </box>
  );
}

export function Notice(props: { readonly entry: TimelineNoticeEntry }) {
  const theme = useTheme();
  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1} marginBottom={1}>
      <text fg={theme.color(props.entry.tone)}>{props.entry.text}</text>
    </box>
  );
}

export function StartupHeader(props: { readonly resources?: TranscriptResources }) {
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

