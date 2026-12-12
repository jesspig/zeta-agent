/**
 * 多键序列、leader、待定状态与超时。
 *
 * - leader 默认 ctrl+x，可配置；超时默认 2000ms，只对以 leader 开头的序列计时，
 *   每按一个键重新计时；
 * - 待定期间按键不写入输入框；未命中时整个序列被消费；
 * - Esc 清空待定序列，退格弹出最后一个待定键；
 * - 同一命令的多个替代序列由逗号分隔或数组声明。
 */
import type { KeyLike, KeySequencePart, KeymapLike } from "./keymap-seam";
import {
  registerBackspacePopsPendingSequence,
  registerEscapeClearsPendingSequence,
  registerLeader,
} from "./keymap-seam";
import { DEFAULT_LEADER_KEY, DEFAULT_LEADER_TIMEOUT_MS, formatKeyStroke } from "./keymap-keys";

export interface PendingKeyHint {
  readonly key: string;
  readonly commandId?: string;
}

export interface PendingSequenceView {
  /** 已按键序列的展示文本，逐键格式化。 */
  readonly keys: readonly string[];
  /** 下一步可用的按键与命令。 */
  readonly hints: readonly PendingKeyHint[];
}

export interface SequenceControllerOptions {
  readonly keymap: KeymapLike;
  /** leader 键；传 null 表示禁用 leader（leader 键按普通键处理）。 */
  readonly leader?: KeyLike | null;
  readonly leaderTimeoutMs?: number;
}

export interface SequenceController {
  readonly leader: KeyLike | null;
  readonly leaderTimeoutMs: number;
  pending(): PendingSequenceView | null;
  isPending(): boolean;
  clear(): void;
  pop(): boolean;
  dispose(): void;
}

export function createSequenceController(options: SequenceControllerOptions): SequenceController {
  const { keymap } = options;
  const leader = options.leader === undefined ? DEFAULT_LEADER_KEY : options.leader;
  const leaderTimeoutMs = options.leaderTimeoutMs ?? DEFAULT_LEADER_TIMEOUT_MS;
  const disposers: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deferredActive = false;
  let disposed = false;

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  if (leader !== null) disposers.push(registerLeader(keymap, { trigger: leader }));
  disposers.push(registerEscapeClearsPendingSequence(keymap));
  disposers.push(registerBackspacePopsPendingSequence(keymap));

  // 序列未命中或 leader 绑定的命令被拒绝：整个序列被消费，最后一个键不落字。
  disposers.push(
    keymap.intercept("key:after", (ctx) => {
      if (ctx.reason === "sequence-miss") ctx.consume();
      else if (ctx.reason === "binding-rejected" && ctx.sequence[0]?.tokenName === "leader") ctx.consume();
    }),
  );

  // 完整匹配同时是更长序列的前缀：非 leader 序列等待下一键；leader 序列由超时收束。
  disposers.push(
    keymap.prependDisambiguationResolver((ctx) => {
      if (ctx.exact.length === 0 || ctx.continuations.length === 0) return undefined;
      if (ctx.sequence[0]?.tokenName !== "leader") return ctx.continueSequence();
      deferredActive = true;
      return ctx.defer(async (deferred) => {
        try {
          const timedOut = await deferred.sleep(leaderTimeoutMs);
          return timedOut ? deferred.runExact() : undefined;
        } finally {
          // 决策结果在微任务中应用；延迟一个宏任务再解除标记，避免超时清理抢先取消它。
          setTimeout(() => {
            deferredActive = false;
          }, 0);
        }
      });
    }),
  );

  const onPendingChange = (parts: readonly KeySequencePart[]): void => {
    if (disposed) return;
    clearTimer();
    if (parts.length === 0) return;
    if (parts[0]?.tokenName !== "leader") return;
    timer = setTimeout(() => {
      timer = undefined;
      if (disposed || !keymap.hasPendingSequence()) return;
      if (deferredActive) return;
      keymap.clearPendingSequence();
    }, leaderTimeoutMs);
  };
  disposers.push(keymap.on("pendingSequence", onPendingChange));

  return {
    leader,
    leaderTimeoutMs,
    pending() {
      const parts = keymap.getPendingSequence();
      if (parts.length === 0) return null;
      const hints: PendingKeyHint[] = keymap
        .getActiveKeys({ includeMetadata: true })
        .map((active) => {
          const commandId =
            typeof active.command === "string"
              ? active.command
              : active.bindings?.find((binding) => typeof binding.command === "string")?.command;
          return {
            key: formatKeyStroke(active.stroke),
            commandId: typeof commandId === "string" ? commandId : undefined,
          };
        });
      return {
        keys: parts.map((part) => formatKeyStroke(part.stroke)),
        hints,
      };
    },
    isPending() {
      return keymap.hasPendingSequence();
    },
    clear() {
      clearTimer();
      keymap.clearPendingSequence();
    },
    pop() {
      return keymap.popPendingSequence();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimer();
      for (const dispose of disposers.reverse()) dispose();
    },
  };
}