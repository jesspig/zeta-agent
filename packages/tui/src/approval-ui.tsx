/**
 * 权限提示：选项矩阵、全屏、拒绝理由、并发队列与自动接受。
 *
 * 状态机对照规格 P-01 至 P-14：
 * - 默认选中第一个选项，左右环绕；回车执行，转义等同拒绝；
 * - 「始终允许」只在请求给出可保存的模式时出现，选中时展示模式清单；
 * - 子会话拒绝先进入理由输入；根会话立即拒绝；
 * - 已显示的请求保持显示直到被答复，新请求排队；自动接受逐个答复未决请求。
 */
import {
  type ApprovalChannel,
  type ApprovalReply,
  type ApprovalRequest,
  type ApprovalState,
} from "@zeta-agent/agent";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { For, Show, createEffect, createSignal, on, type Accessor } from "solid-js";
import { useTheme } from "./theme-context";
import { DialogShell } from "./components/dialog-shell";

export type { ApprovalChannel, ApprovalRequest, ApprovalReply, ApprovalState };

/** 权限请求的可选扩展字段；基础协议不要求提供。 */
export interface ApprovalPromptExtras {
  readonly patterns?: readonly string[];
  readonly category?: string;
  readonly summary?: string;
  readonly diff?: string;
  readonly directory?: string;
}

export function approvalExtras(request: ApprovalRequest): ApprovalPromptExtras {
  const source = request as ApprovalRequest & ApprovalPromptExtras;
  return {
    patterns: source.patterns,
    category: source.category,
    summary: source.summary,
    diff: source.diff,
    directory: source.directory,
  };
}

export interface ApprovalUiOptions {
  /** 当前会话是否有父会话；决定拒绝时是否先输入理由。 */
  readonly hasParentSession?: () => boolean;
  /** 「始终允许」被选中时回调可保存的模式。 */
  readonly onAlwaysAllow?: (patterns: readonly string[]) => void;
  readonly initialAutoAccept?: boolean;
}

export interface ApprovalUiChannel {
  readonly channel: ApprovalChannel;
  readonly pending: Accessor<ApprovalRequest | undefined>;
  readonly queued?: Accessor<number>;
  respond(state: ApprovalState, reason?: string): void;
  setAutoAccept?(enabled: boolean): void;
  isAutoAccept?(): boolean;
  readonly hasParentSession?: () => boolean;
  readonly onAlwaysAllow?: (patterns: readonly string[]) => void;
}

interface PendingEntry {
  readonly request: ApprovalRequest;
  readonly resolve: (reply: ApprovalReply) => void;
  readonly reject: (error: Error) => void;
  answered: boolean;
}

export function createApprovalUiChannel(options: ApprovalUiOptions = {}): ApprovalUiChannel {
  const [queue, setQueue] = createSignal<readonly PendingEntry[]>([]);
  const [autoAccept, setAutoAcceptSignal] = createSignal(options.initialAutoAccept ?? false);
  let replySeq = 0;

  const makeReply = (request: ApprovalRequest, state: ApprovalState, reason?: string): ApprovalReply => ({
    requestId: request.requestId,
    replyId: `approval-reply-${++replySeq}`,
    state,
    ...(reason !== undefined && reason.length > 0 ? { reason } : {}),
  });

  const settle = (entry: PendingEntry, state: ApprovalState, reason?: string): void => {
    if (entry.answered) return;
    entry.answered = true;
    setQueue((current) => current.filter((item) => item !== entry));
    entry.resolve(makeReply(entry.request, state, reason));
  };

  const channel: ApprovalChannel = {
    request(request, signal) {
      if (autoAccept()) return Promise.resolve(makeReply(request, "allowed-once"));
      return new Promise<ApprovalReply>((resolve, reject) => {
        const entry: PendingEntry = { request, resolve, reject, answered: false };
        setQueue((current) => [...current, entry]);
        signal?.addEventListener(
          "abort",
          () => {
            if (entry.answered) return;
            entry.answered = true;
            setQueue((current) => current.filter((item) => item !== entry));
            reject(new Error("APPROVAL_CANCELLED"));
          },
          { once: true },
        );
      });
    },
  };

  return {
    channel,
    pending: () => queue()[0]?.request,
    queued: () => queue().length,
    respond(state, reason) {
      const head = queue()[0];
      if (head === undefined) return;
      settle(head, state, reason);
    },
    setAutoAccept(enabled) {
      setAutoAcceptSignal(enabled);
      if (!enabled) return;
      for (;;) {
        const head = queue()[0];
        if (head === undefined) break;
        settle(head, "allowed-once");
      }
    },
    isAutoAccept: () => autoAccept(),
    ...(options.hasParentSession !== undefined ? { hasParentSession: options.hasParentSession } : {}),
    ...(options.onAlwaysAllow !== undefined ? { onAlwaysAllow: options.onAlwaysAllow } : {}),
  };
}

export { createSharedApproval } from "@zeta-agent/agent";

export type PermissionOptionId = "allow" | "always" | "reject";

export interface PermissionOption {
  readonly id: PermissionOptionId;
  readonly label: string;
}

/** 选项矩阵：允许一次、始终允许（有模式时）、拒绝。 */
export function approvalOptions(request: ApprovalRequest | undefined): readonly PermissionOption[] {
  if (request === undefined) return [];
  const options: PermissionOption[] = [{ id: "allow", label: "允许一次" }];
  if ((approvalExtras(request).patterns?.length ?? 0) > 0) options.push({ id: "always", label: "始终允许" });
  options.push({ id: "reject", label: "拒绝" });
  return options;
}

export interface ApprovalOverlayProps {
  readonly channel: ApprovalUiChannel;
}

export function ApprovalOverlay(props: ApprovalOverlayProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const [selected, setSelected] = createSignal(0);
  const [mode, setMode] = createSignal<"prompt" | "reason">("prompt");
  const [fullscreen, setFullscreen] = createSignal(false);
  const [reason, setReason] = createSignal("");

  const request = (): ApprovalRequest | undefined => props.channel.pending();
  const options = (): readonly PermissionOption[] => approvalOptions(request());
  const selectedOption = (): PermissionOption | undefined =>
    options()[Math.min(selected(), Math.max(0, options().length - 1))];
  const extras = (): ApprovalPromptExtras => (request() === undefined ? {} : approvalExtras(request()!));

  createEffect(
    on(
      () => request()?.requestId,
      () => {
        setSelected(0);
        setMode("prompt");
        setReason("");
      },
    ),
  );

  const reject = (): void => {
    if (props.channel.hasParentSession?.() === true) {
      setMode("reason");
      return;
    }
    props.channel.respond("rejected");
  };

  const execute = (option: PermissionOption | undefined): void => {
    if (option === undefined) return;
    if (option.id === "allow") {
      props.channel.respond("allowed-once");
      return;
    }
    if (option.id === "always") {
      props.channel.onAlwaysAllow?.(extras().patterns ?? []);
      props.channel.respond("allowed-once");
      return;
    }
    reject();
  };

  useKeyboard((key) => {
    if (key.eventType === "release" || request() === undefined) return;
    if (mode() === "reason") {
      if (key.name === "return" || key.name === "enter") {
        key.preventDefault();
        key.stopPropagation();
        props.channel.respond("rejected", reason());
        return;
      }
      if (key.name === "escape") {
        key.preventDefault();
        key.stopPropagation();
        setMode("prompt");
        return;
      }
      if (key.ctrl === true && key.name === "c") {
        key.preventDefault();
        key.stopPropagation();
        if (reason().length > 0) setReason("");
        else setMode("prompt");
        return;
      }
      if (key.name === "backspace") {
        key.preventDefault();
        key.stopPropagation();
        setReason((value) => value.slice(0, -1));
        return;
      }
      if (key.name.length === 1 && key.ctrl !== true && key.meta !== true) {
        key.preventDefault();
        key.stopPropagation();
        setReason((value) => value + key.name);
      }
      return;
    }
    if (key.ctrl === true && key.name === "f") {
      key.preventDefault();
      key.stopPropagation();
      setFullscreen((value) => !value);
      return;
    }
    if (key.name === "escape") {
      key.preventDefault();
      key.stopPropagation();
      if (fullscreen()) setFullscreen(false);
      else reject();
      return;
    }
    if (key.name === "left" || key.name === "right" || key.name === "tab") {
      key.preventDefault();
      key.stopPropagation();
      const count = options().length;
      if (count <= 1) return;
      const delta = key.name === "left" || (key.name === "tab" && key.shift === true) ? -1 : 1;
      setSelected((value) => ((value + delta) % count + count) % count);
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      key.stopPropagation();
      execute(selectedOption());
      return;
    }
    // 兼容既有快捷答复。
    if (key.name === "y") {
      key.preventDefault();
      key.stopPropagation();
      props.channel.respond("allowed-once");
      return;
    }
    if (key.name === "n") {
      key.preventDefault();
      key.stopPropagation();
      reject();
    }
  });

  const fullscreenWidth = (): number => Math.max(20, dimensions().width - 4);

  return (
    <Show when={request()}>
      {(current: Accessor<ApprovalRequest>) => (
        <DialogShell
          title="需要权限"
          inline={!fullscreen()}
          centered={fullscreen()}
          topOffset={1}
          width={fullscreen() ? fullscreenWidth() : undefined}
          height={fullscreen() ? Math.max(5, dimensions().height - 2) : undefined}
          padding={2}
          footer={[
            ...(options().length > 1 ? [{ id: "switch", label: "切换", key: "←→" }] : []),
            { id: "fullscreen", label: fullscreen() ? "还原" : "全屏", key: "Ctrl+F" },
            { id: "confirm", label: "确认", key: "Enter", group: "primary" as const },
          ]}
        >
          <text fg={theme.color("text")}>{`需要确认：工具 ${current().tool}`}</text>
          <Show when={current().reason !== undefined}>
            <text fg={theme.color("muted")}>{current().reason}</text>
          </Show>
          <Show when={extras().category !== undefined}>
            <text fg={theme.color("muted")}>{`类别：${extras().category}`}</text>
          </Show>
          <Show when={extras().directory !== undefined}>
            <text fg={theme.color("muted")}>{`目录：${extras().directory}`}</text>
          </Show>
          <Show when={extras().summary !== undefined}>
            <text fg={theme.color("text")}>{extras().summary}</text>
          </Show>
          <Show when={extras().diff !== undefined}>
            <For each={(extras().diff ?? "").split("\n").slice(0, 6)}>
              {(line) => <text fg={theme.color("muted")}>{line}</text>}
            </For>
          </Show>
          <Show when={selectedOption()?.id === "always"}>
            <text fg={theme.color("warning")}>将始终放行：</text>
            <For each={extras().patterns ?? []}>
              {(pattern) => <text fg={theme.color("warning")}>{`  ${pattern}`}</text>}
            </For>
          </Show>
          <Show when={dimensions().height >= 8}>
          <box height={1} />
          <Show
            when={mode() === "reason"}
            fallback={
              <box
                flexDirection={dimensions().width < 80 ? "column" : "row"}
                gap={2}
              >
                <For each={options()}>
                  {(option, index) => (
                    <text
                      fg={index() === selected() ? theme.color("accent") : theme.color("muted")}
                    >
                      {`${index() === selected() ? "[ " : "  "}${option.label}${index() === selected() ? " ]" : "  "}`}
                    </text>
                  )}
                </For>
              </box>
            }
          >
            <text fg={theme.color("accent")}>{`拒绝理由（可留空）：${reason()}`}</text>
            <text fg={theme.color("muted")}>Enter 发送  Esc 返回  Ctrl+C 清除</text>
          </Show>
          </Show>
        </DialogShell>
      )}
    </Show>
  );
}
