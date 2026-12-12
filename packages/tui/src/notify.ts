/**
 * 通知与声音：事件 → 提醒决策。
 *
 * 默认桌面通知关闭、声音关闭、音量 0.4。通知只在终端失焦时发送，
 * 焦点未知时抑制；声音默认不受焦点影响，可按调用要求只在失焦或聚焦时播放。
 * 子会话请求只播放声音；父会话完成音在有直接子代理运行时延后。
 * 后端不可用时静默失败，不阻塞界面。
 */

export interface NotifySettings {
  readonly desktop: boolean;
  readonly sound: boolean;
  readonly volume: number;
  /** 按事件覆盖声音文件/名称。 */
  readonly soundOverrides?: Readonly<Record<string, string>>;
}

export const DEFAULT_NOTIFY_SETTINGS: NotifySettings = Object.freeze({
  desktop: false,
  sound: false,
  volume: 0.4,
});

export const SOUND_NAMES = Object.freeze({
  question: "question",
  permission: "permission",
  complete: "complete",
  subagentComplete: "subagent-complete",
  error: "error",
  fallback: "notify",
});

export const PRODUCT_NAME = "zeta";

export const NOTIFY_LIMITS = Object.freeze({ title: 80, body: 240 });

export type NotifyEvent =
  | { readonly type: "question"; readonly formId: string; readonly title: string }
  | { readonly type: "permission"; readonly requestId: string; readonly title?: string }
  | {
      readonly type: "session";
      readonly status: "success" | "interrupted" | "failed";
      readonly title: string;
      readonly error?: unknown;
      readonly subagent?: boolean;
      readonly hasRunningChild?: boolean;
      readonly quotaError?: boolean;
    }
  | { readonly type: "subagent-end"; readonly hasChild?: boolean };

export type SoundFocus = "any" | "focused" | "unfocused";

export interface NotifyContext {
  readonly settings: NotifySettings;
  /** 终端焦点：true 聚焦、false 失焦、undefined 未知（抑制通知）。 */
  readonly focused?: boolean;
  readonly soundFocus?: SoundFocus;
  readonly productName?: string;
}

export interface NotifyMessage {
  readonly title: string;
  readonly body: string;
}

export interface NotifyDecision {
  readonly notification?: NotifyMessage;
  readonly sound?: { readonly name: string; readonly volume: number };
  /** 被抑制或去重的原因，便于日志断言。 */
  readonly skipped?: "empty" | "duplicate" | "quota" | "desktop-disabled" | "sound-disabled" | "unfocused-suppressed" | "focus-unknown";
}

const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f-\u009f]/g;

/** 去除 ANSI 与控制字符、折叠空白，并按上限截断。 */
export function sanitizeNotifyText(text: string, maxLength: number): string {
  const plain = text.replace(ANSI_PATTERN, "").replace(CONTROL_PATTERN, " ").replace(/\s+/g, " ").trim();
  return plain.length > maxLength ? plain.slice(0, maxLength) : plain;
}

/** 音量夹取到 0 至 1；非有限数按 0。 */
export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message;
  }
  return "";
}

/** 声音名解析：调用方覆盖优先；未知声音名回退到默认音。 */
export function resolveSoundName(name: string, settings: NotifySettings): string {
  const override = settings.soundOverrides?.[name];
  if (override !== undefined && override.trim().length > 0) return override;
  const known: readonly string[] = Object.values(SOUND_NAMES);
  return known.includes(name) ? name : SOUND_NAMES.fallback;
}

function soundAllowed(focus: SoundFocus, focused: boolean | undefined): boolean {
  if (focus === "unfocused") return focused === false;
  if (focus === "focused") return focused === true;
  return true;
}

/**
 * 计算一次事件的提醒决策（纯函数）。事件的去重与延后由 createNotifyCenter 处理。
 */
export function decideNotification(event: NotifyEvent, context: NotifyContext): NotifyDecision {
  const settings = context.settings;
  const product = context.productName ?? PRODUCT_NAME;
  const volume = clampVolume(settings.volume);
  const sound = (name: string): NotifyDecision["sound"] | undefined =>
    settings.sound && soundAllowed(context.soundFocus ?? "any", context.focused)
      ? { name: resolveSoundName(name, settings), volume }
      : undefined;
  const notification = (title: string, body: string, subagent = false): NotifyMessage | undefined => {
    if (!settings.desktop) return undefined;
    if (subagent) return undefined;
    if (context.focused !== false) return undefined;
    const safeTitle = sanitizeNotifyText(title, NOTIFY_LIMITS.title) || sanitizeNotifyText(product, NOTIFY_LIMITS.title);
    const safeBody = sanitizeNotifyText(body, NOTIFY_LIMITS.body);
    if (safeBody.length === 0) return undefined;
    return { title: safeTitle, body: safeBody };
  };

  switch (event.type) {
    case "question": {
      const message = notification(event.title, "输入需要回应", false);
      const tone = sound(SOUND_NAMES.question);
      return { ...(message !== undefined ? { notification: message } : {}), ...(tone !== undefined ? { sound: tone } : {}) };
    }
    case "permission": {
      const message = notification(event.title ?? product, "权限需要输入", false);
      const tone = sound(SOUND_NAMES.permission);
      return { ...(message !== undefined ? { notification: message } : {}), ...(tone !== undefined ? { sound: tone } : {}) };
    }
    case "session": {
      if (event.quotaError === true) return { skipped: "quota" };
      if (event.status === "failed") {
        const body = errorMessage(event.error);
        const message = notification("会话失败", body.length > 0 ? body : "会话失败", event.subagent === true);
        const tone = sound(SOUND_NAMES.error);
        return { ...(message !== undefined ? { notification: message } : {}), ...(tone !== undefined ? { sound: tone } : {}) };
      }
      const message = notification(event.title, "会话完成", event.subagent === true);
      if (event.subagent === true) {
        const tone = sound(SOUND_NAMES.subagentComplete);
        return tone !== undefined ? { sound: tone } : {};
      }
      const tone = sound(SOUND_NAMES.complete);
      return { ...(message !== undefined ? { notification: message } : {}), ...(tone !== undefined ? { sound: tone } : {}) };
    }
    case "subagent-end": {
      if (event.hasChild !== true) return {};
      const tone = sound(SOUND_NAMES.subagentComplete);
      return tone !== undefined ? { sound: tone } : {};
    }
    default:
      return {};
  }
}

export interface NotifyBackend {
  notify(message: NotifyMessage): void;
  playSound(sound: { readonly name: string; readonly volume: number }): void;
}

export interface NotifyCenterOptions {
  readonly settings: () => NotifySettings;
  readonly focused?: () => boolean | undefined;
  readonly soundFocus?: SoundFocus;
  readonly backend: NotifyBackend;
  readonly productName?: string;
  readonly onSkipped?: (event: NotifyEvent, reason: string) => void;
}

export interface NotifyCenter {
  handle(event: NotifyEvent): NotifyDecision;
  /** 表单或权限请求已答复/取消，允许再次提醒。 */
  resolve(id: string): void;
  /** 直接子代理结束：播放被延后的父会话完成音。 */
  childFinished(): void;
  pendingSounds(): readonly string[];
}

/** 事件去重、完成音延后与后端静默失败。 */
export function createNotifyCenter(options: NotifyCenterOptions): NotifyCenter {
  const seen = new Set<string>();
  const pending: string[] = [];
  const play = (sound: { readonly name: string; readonly volume: number }): void => {
    try {
      options.backend.playSound(sound);
    } catch {
      // 音频设备不可用：静默失败。
    }
  };
  const send = (message: NotifyMessage): void => {
    try {
      options.backend.notify(message);
    } catch {
      // 终端不支持桌面通知：静默失败。
    }
  };
  return {
    handle(event) {
      if (event.type === "question" || event.type === "permission") {
        const id = event.type === "question" ? "form:" + event.formId : "permission:" + event.requestId;
        if (seen.has(id)) {
          options.onSkipped?.(event, "duplicate");
          return { skipped: "duplicate" };
        }
        seen.add(id);
      }
      const decision = decideNotification(event, {
        settings: options.settings(),
        ...(options.focused !== undefined ? { focused: options.focused() } : {}),
        ...(options.soundFocus !== undefined ? { soundFocus: options.soundFocus } : {}),
        ...(options.productName !== undefined ? { productName: options.productName } : {}),
      });
      if (decision.notification !== undefined) send(decision.notification);
      if (decision.sound !== undefined) {
        if (event.type === "session" && event.status !== "failed" && event.subagent !== true && event.hasRunningChild === true) {
          pending.push(decision.sound.name);
        } else {
          play(decision.sound);
        }
      }
      if (decision.skipped !== undefined) options.onSkipped?.(event, decision.skipped);
      return decision;
    },
    resolve(id) {
      seen.delete("form:" + id);
      seen.delete("permission:" + id);
    },
    childFinished() {
      for (const name of pending.splice(0)) play({ name, volume: clampVolume(options.settings().volume) });
    },
    pendingSounds: () => [...pending],
  };
}
