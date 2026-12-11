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
  TimelineNoticeEntry,
  TimelineToolEntry,
  TimelineToolGroupEntry,
  TimelineUserEntry,
} from "../timeline";

/** 启动头中展示的资源分组（模型、提示词、技能、扩展）。 */
export interface TranscriptResources {
  readonly models?: readonly string[];
  readonly prompts?: readonly string[];
  readonly skills?: readonly string[];
  readonly extensions?: readonly string[];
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

export function UserMessage(props: { readonly entry: TimelineUserEntry }) {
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

export function AssistantMessage(props: { readonly entry: TimelineAssistantEntry; readonly thinkingExpanded: boolean }) {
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

export function ToolBlock(props: { readonly entry: TimelineToolEntry; readonly expanded: boolean; readonly cwd?: string }) {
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
