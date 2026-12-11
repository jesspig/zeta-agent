/**
 * 转录会话命令：把规格中的会话级键位映射到 Transcript 暴露的动作句柄。
 *
 * 绑定数据是唯一来源：键位表由这里声明，分发也由这里完成；
 * 应用根只需把绑定并入键位表，并把动作交给句柄。
 */
import type { KeyBinding } from "./keymap";

export interface TranscriptActionsHandle {
  copy(): void;
  undo(): void;
  redo(): void;
  openTimeline(): void;
  find(): void;
  detailNext(): void;
}

export const TRANSCRIPT_SESSION_BINDINGS: readonly KeyBinding[] = Object.freeze([
  { combo: "leader+y", action: "transcript.copy", layer: "app" },
  { combo: "leader+u", action: "transcript.undo", layer: "app" },
  { combo: "leader+r", action: "transcript.redo", layer: "app" },
  { combo: "leader+g", action: "transcript.timeline", layer: "app" },
  { combo: "leader+f", action: "transcript.find", layer: "app" },
]);

export type TranscriptActionId =
  | "transcript.copy"
  | "transcript.undo"
  | "transcript.redo"
  | "transcript.timeline"
  | "transcript.find"
  | "transcript.detail";

/** 分发一个转录动作；句柄缺失或不认识该动作时返回 false。 */
export function dispatchTranscriptAction(
  action: string,
  handle: TranscriptActionsHandle | undefined,
): boolean {
  if (handle === undefined) return false;
  switch (action) {
    case "transcript.copy":
      handle.copy();
      return true;
    case "transcript.undo":
      handle.undo();
      return true;
    case "transcript.redo":
      handle.redo();
      return true;
    case "transcript.timeline":
      handle.openTimeline();
      return true;
    case "transcript.find":
      handle.find();
      return true;
    case "transcript.detail":
      handle.detailNext();
      return true;
    default:
      return false;
  }
}
