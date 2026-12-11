import { createSignal } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";
import { atLeastWidth, displayWidth, truncateToWidth } from "../display-width";
import type { ContextBudget } from "../hud";
import { useTheme } from "../theme-context";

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
  readonly statusText?: string;
}

const STATUS_TEXT: Readonly<Record<string, string>> = {
  idle: "idle",
  streaming: "streaming",
  tool: "tool",
};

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

export function foldHome(path: string, home: string): string {
  if (home.length === 0) return path;
  if (path === home) return "~";
  const prefix = home.endsWith("/") ? home : `${home}/`;
  return path.startsWith(prefix) ? `~${path.slice(home.length)}` : path;
}

export function truncateWithGap(left: string, right: string, width: number): string {
  const gap = 2;
  const room = width - gap - displayWidth(right);
  if (room <= 0) return `${" ".repeat(gap)}${right}`;
  const head = truncateToWidth(left, room, "");
  return `${head}${" ".repeat(Math.max(gap, width - displayWidth(head) - displayWidth(right)))}${right}`;
}

export function composeRow(left: string, right: string, width: number): string {
  return truncateWithGap(left, right, width);
}

export function contextColorToken(percent: number): "muted" | "warning" | "error" {
  if (percent > 90) return "error";
  if (percent > 70) return "warning";
  return "muted";
}

function isHighFidelity(props: FooterViewProps): boolean {
  return props.model !== "__compact__";
}

import { detectGitBranch } from "../git-branch";

export function FooterView(props: FooterViewProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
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
    return truncateToWidth(base, width());
  };

  const secondLine = () => {
    const stats = leftMetrics();
    const ctx = `ctx ${props.budget.percent}%${stats.length > 0 ? "" : " (auto)"}`;
    const retrySuffix = props.retry !== undefined && props.retry !== "working" ? props.retry : "";
    const right = retrySuffix.length > 0 ? `${ctx}  ${retrySuffix}` : ctx;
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
