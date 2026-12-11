import { createSignal } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";
import { atLeastWidth, displayWidth, truncateToWidth } from "../display-width";
import type { ContextBudget } from "../hud";
import { useTheme } from "../theme-context";

/** 第 2 行右侧的遥测契约：真实 token/成本尚未从 Agent 接通，由调用方注入或登记占位。 */
export interface FooterMetrics {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly cacheHitPercent: number;
  readonly costUsd: number;
}

interface FooterViewProps {
  readonly model: string;
  readonly status: string;
  readonly budget: ContextBudget;
  readonly retry?: string;
  readonly pwd?: string;
  readonly home?: string;
  readonly branch?: string;
  readonly session?: string;
  readonly metrics?: FooterMetrics;
  readonly provider?: string;
  readonly modelId?: string;
  readonly thinking?: boolean;
  /** 扩展状态行文本（setStatus），落在第 3 行。 */
  readonly statusText?: string;
}

const STATUS_TEXT: Readonly<Record<string, string>> = {
  idle: "idle",
  streaming: "streaming",
  tool: "tool",
};

/** token 紧凑格式：<1000 原样；1k~10k 保留一位；10k+ 整数 k；M 同理。 */
export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return String(value);
  if (value < 1000) return String(value);
  if (value < 1_000_000) {
    if (value < 10_000) return `${(value / 1000).toFixed(1)}k`;
    return `${Math.round(value / 1000)}k`;
  }
  if (value < 10_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  return `${Math.round(value / 1_000_000)}M`;
}

/**
 * 路径简略显示：保留结尾三段（如 …/Projects/VibeCoding/zeta-agent），
 * 家目录折叠路径保留 ~ 前缀与末尾两段；段数不多时原样返回。
 * 分隔符统一输出为 `/`（Windows 路径同样折叠反斜杠）。
 */
export function abbreviateFooterPath(path: string): string {
  const trimmed = path.trim();
  if (trimmed.length === 0) return trimmed;
  const parts = trimmed.split(/[\\/]+/).filter((part) => part.length > 0);
  if (parts[0] === "~") {
    return parts.length <= 3 ? trimmed : `~/${parts.slice(-2).join("/")}`;
  }
  if (parts.length <= 3) return trimmed;
  return `…/${parts.slice(-3).join("/")}`;
}

/** 仅在路径位于 home 之内时折叠为 ~，避免误伤无关绝对路径。 */
export function foldHome(path: string, home: string): string {
  if (home.length === 0) return path;
  if (path === home) return "~";
  const prefix = home.endsWith("/") ? home : `${home}/`;
  return path.startsWith(prefix) ? `~${path.slice(home.length)}` : path;
}

/** 左串按宽度截断，与右串之间保底保留 2 个空格间距。 */
export function truncateWithGap(left: string, right: string, width: number): string {
  const gap = 2;
  const room = width - gap - displayWidth(right);
  if (room <= 0) return `${" ".repeat(gap)}${right}`;
  const head = truncateToWidth(left, room, "");
  return `${head}${" ".repeat(Math.max(gap, width - displayWidth(head) - displayWidth(right)))}${right}`;
}

/** 组装右对齐行，返回定宽字符串。 */
export function composeRow(left: string, right: string, width: number): string {
  return truncateWithGap(left, right, width);
}

/** >70% 黄、>90% 红，其余用 muted。 */
export function contextColorToken(percent: number): "muted" | "warning" | "error" {
  if (percent > 90) return "error";
  if (percent > 70) return "warning";
  return "muted";
}

/** 默认启用高保真双行布局；仅在显式要求精简（model 为特殊占位）时回退单行。 */
function isHighFidelity(props: FooterViewProps): boolean {
  return props.model !== "__compact__";
}

import { detectGitBranch } from "../git-branch";

export function FooterView(props: FooterViewProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  // 容器实测宽优先：侧边栏在场时主列窄于终端宽，按终端宽组装的行会被截断。
  const [measuredWidth, setMeasuredWidth] = createSignal(0);
  const width = () => atLeastWidth(measuredWidth() > 0 ? measuredWidth() : dimensions().width, 20);
  const hiFi = () => isHighFidelity(props);
  const branch = () => props.branch ?? detectGitBranch(props.pwd);

  const statusLabel = () => STATUS_TEXT[props.status] ?? props.status;

  const leftMetrics = () => {
    const m = props.metrics;
    if (!m) return "";
    return [
      `↑${formatTokens(m.inputTokens)}`,
      `↓${formatTokens(m.outputTokens)}`,
      `R${formatTokens(m.cacheReadTokens)}`,
      `W${formatTokens(m.cacheWriteTokens)}`,
      `CH${m.cacheHitPercent}%`,
      `$${m.costUsd.toFixed(2)}`,
      `ctx ${props.budget.percent}%`,
    ].join(" ");
  };

  // 右侧只保留状态与思考标记；供应商/模型身份由编辑器元信息行承载，避免同一信息在停靠区重复出现。
  const rightMetrics = () => {
    let identity = props.status ? statusLabel() : "";
    if (props.thinking) identity += " thinking";
    return identity.trim();
  };

  if (!hiFi()) {
    return (
      <box flexDirection="row" height={1}>
        <text fg={theme.color("accent")}>{props.model}</text>
        <text> </text>
        <text fg={theme.color("info")}>{statusLabel()}</text>
        {props.retry ? <text fg={theme.color("warning")}> {props.retry}</text> : null}
        <text> </text>
        <text fg={theme.color("muted")}>{`ctx ${props.budget.percent}%`}</text>
      </box>
    );
  }

  const firstLine = () => {
    const path = abbreviateFooterPath(foldHome(props.pwd ?? "~", props.home ?? ""));
    const b = branch();
    let base = b ? `${path}:${b}` : path;
    if (props.session) base += ` • ${props.session}`;
    // 按终端显示列截断（CJK/emoji 记 2 列），避免路径换行挤占停靠区高度。
    return truncateToWidth(base, width());
  };

  const secondLine = () => {
    const stats = leftMetrics();
    const ctx = `ctx ${props.budget.percent}%${stats.length > 0 ? "" : " (auto)"}`;
    const statusNote = props.retry ?? props.statusText;
    const right = `${ctx}  ${rightMetrics()}${statusNote ? ` ${statusNote}` : ""}`.trim();
    if (stats.length === 0) return composeRow("", right, width());
    return composeRow(stats, right, width());
  };

  return (
    <box
      flexDirection="column"
      flexShrink={0}
      height={2}
      onSizeChange={function (this: { readonly width: number }) {
        setMeasuredWidth(this.width);
      }}
    >
      <text fg={theme.color("footerText")}>{firstLine()}</text>
      <text fg={theme.color(contextColorToken(props.budget.percent))}>{secondLine()}</text>
    </box>
  );
}
