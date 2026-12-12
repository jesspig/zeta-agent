/**
 * 中断取回：第二次中断后，若模型尚未产出任何条目、输入区为空且无待发消息，
 * 把刚发送的提示词放回输入区；否则只停止。
 */
interface InterruptRetrievalOptions {
  readonly abort: () => void;
  readonly editorText: () => string;
  readonly queuedFollowUps: () => number;
  readonly timelineLength: () => number;
  readonly restorePrompt: (prompt: string) => void;
}

interface InterruptRetrieval {
  /** 提交被接受后登记提示词与当时的条目数。 */
  record(prompt: string, entries: number): void;
  /** 处理一次已确认的中断。 */
  interrupt(): void;
}

export function createInterruptRetrieval(options: InterruptRetrievalOptions): InterruptRetrieval {
  let last: string | undefined;
  let entriesAtSend = 0;
  return {
    record(prompt, entries) {
      last = prompt;
      entriesAtSend = entries;
    },
    interrupt() {
      options.abort();
      const prompt = last;
      if (prompt === undefined) return;
      if (options.editorText().trim().length > 0 || options.queuedFollowUps() > 0) return;
      if (options.timelineLength() > entriesAtSend) return;
      last = undefined;
      options.restorePrompt(prompt);
    },
  };
}