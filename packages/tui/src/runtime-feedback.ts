/**
 * 运行时反馈接线：终端焦点跟踪、通知中心与短暂提示。
 *
 * - 只有明确失焦时才发送桌面通知，焦点未知时按规格抑制；
 * - 后端降级为 OSC 9 桌面通知与终端响铃，终端不支持时自行忽略。
 */
import { CliRenderEvents, type CliRenderer } from "@opentui/core";
import { createSignal, onCleanup, type Accessor } from "solid-js";
import {
  createNotifyCenter,
  DEFAULT_NOTIFY_SETTINGS,
  type NotifyBackend,
  type NotifyCenter,
  type NotifySettings,
} from "./notify";
import { createToastController, type ToastController, type ToastSnapshot } from "./toast";

interface RuntimeFeedbackOptions {
  readonly renderer: CliRenderer;
  readonly notifications?: Partial<NotifySettings>;
}

interface RuntimeFeedback {
  readonly notifier: NotifyCenter;
  readonly toasts: ToastController;
  readonly toastSnapshot: Accessor<ToastSnapshot>;
  readonly toastHovered: Accessor<boolean>;
  setToastHovered(hovered: boolean): void;
}

export function createRuntimeFeedback(options: RuntimeFeedbackOptions): RuntimeFeedback {
  const [terminalFocused, setTerminalFocused] = createSignal<boolean | undefined>(undefined);
  const onTerminalFocus = (): void => { setTerminalFocused(true); };
  const onTerminalBlur = (): void => { setTerminalFocused(false); };
  options.renderer.on(CliRenderEvents.FOCUS, onTerminalFocus);
  options.renderer.on(CliRenderEvents.BLUR, onTerminalBlur);
  onCleanup(() => {
    options.renderer.off(CliRenderEvents.FOCUS, onTerminalFocus);
    options.renderer.off(CliRenderEvents.BLUR, onTerminalBlur);
  });
  const settings = (): NotifySettings => ({ ...DEFAULT_NOTIFY_SETTINGS, ...options.notifications });
  const backend: NotifyBackend = {
    notify: (message) => { process.stdout.write(`\u001b]9;${message.title}: ${message.body}\u0007`); },
    playSound: () => { process.stdout.write("\u0007"); },
  };
  const notifier = createNotifyCenter({ settings, focused: () => terminalFocused(), backend });
  const toasts = createToastController();
  const [toastSnapshot, setToastSnapshot] = createSignal(toasts.snapshot());
  onCleanup(toasts.subscribe(() => setToastSnapshot(toasts.snapshot())));
  onCleanup(() => toasts.dispose());
  const [toastHovered, setToastHovered] = createSignal(false);
  return { notifier, toasts, toastSnapshot, toastHovered, setToastHovered };
}
/** 附件降级提示：宿主有处理器时转交，否则只提示一次。 */
export function createAttachmentDegradedNotice(options: {
  readonly onDegraded?: (count: number) => void;
  readonly notify: (text: string) => void;
}): (count: number) => void {
  let notified = false;
  return (count) => {
    if (options.onDegraded !== undefined) {
      options.onDegraded(count);
      return;
    }
    if (notified) return;
    notified = true;
    options.notify("当前通道不支持直接识图，图片已转为引用");
  };
}