/**
 * 低层事件 API（T-22 / IF-13，state-and-events.md §10）：
 * `runAgentLoop(emit)` 与 `AgentEventSink` 只保序、不等待异步处理——需要
 * 屏障（所有 listener 完成后才算 idle）时用高层 `Agent` 类（runLoop/subscribe）。
 *
 * run 守卫：无 active run 时调用 emit 抛
 * "Agent listener invoked outside active run"（pi 语义，保留）。
 * 守卫按 run token 精确限定：只影响经 createRunGuard 创建的 sink 分发，
 * 不触碰高层 stream 的既有 emit 链路。
 */
import type { AgentEvent } from "./agent";

/** 事件汇：同步分发、无返回值（低层不等待任何异步处理）。 */
export type AgentEventSink = (event: AgentEvent) => void;

/** run token：active-run 校验的最小凭据；由 createRunGuard 创建。 */
export interface RunToken {
  /** 当前是否处于 active run。 */
  isActive(): boolean;
}

export interface RunGuard {
  readonly token: RunToken;
  /** 进入 active run（幂等）。 */
  begin(): void;
  /** 结束 active run；此后经 guard 的 emit 全部拒绝（幂等）。 */
  end(): void;
  /** run 外调用即抛（pi 语义的错误文案）。 */
  assertInRun(): void;
}

export function createRunGuard(): RunGuard {
  let active = false;
  const token: RunToken = {
    isActive: () => active,
  };
  return {
    token,
    begin() {
      active = true;
    },
    end() {
      active = false;
    },
    assertInRun() {
      if (!active) throw new Error("Agent listener invoked outside active run");
    },
  };
}

/** 创建绑定 run 守卫的 sink：run 外分发被拒，run 内同步保序。 */
export function createGuardedSink(guard: RunGuard, sink: AgentEventSink): AgentEventSink {
  return (event: AgentEvent) => {
    guard.assertInRun();
    sink(event);
  };
}

export interface RunAgentLoopOptions {
  /** 事件源：数组或异步可迭代，按产生顺序消费（保序）。 */
  readonly source: readonly AgentEvent[] | AsyncIterable<AgentEvent>;
  /** 事件汇：经 createGuardedSink 绑定守卫（或自带校验的 sink）。 */
  readonly emit: AgentEventSink;
  /** 单事件处理前的宿主钩子（可选）；同步返回值被忽略——低层不等待。 */
  readonly onEvent?: (event: AgentEvent) => void;
}

/**
 * 低层事件循环：按序把 source 事件分发到 emit（同步、不等待 listener）。
 * 与高层 runLoop(runtime) 的关系：runLoop 负责 turn 决策/工具管线/续跑判定，
 * 本函数只做「事件 → sink」的保序搬运，供嵌入方自建管线。
 */
export async function runAgentLoop(options: RunAgentLoopOptions): Promise<number> {
  let dispatched = 0;
  if (Array.isArray(options.source)) {
    for (const event of options.source) {
      options.onEvent?.(event);
      options.emit(event);
      dispatched += 1;
    }
    return dispatched;
  }
  for await (const event of options.source) {
    options.onEvent?.(event);
    options.emit(event);
    dispatched += 1;
  }
  return dispatched;
}
