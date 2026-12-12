/**
 * 转录内的短提示：单条文本，到时自动消失。
 */
import { createSignal, type Accessor } from "solid-js";

interface TranscriptToast {
  readonly text: Accessor<string | undefined>;
  notify(text: string): void;
  dispose(): void;
}

export function createTranscriptToast(durationMs = 2000): TranscriptToast {
  const [text, setText] = createSignal<string | undefined>(undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const dispose = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    text,
    notify(next) {
      setText(next);
      dispose();
      timer = setTimeout(() => setText(undefined), durationMs);
    },
    dispose,
  };
}