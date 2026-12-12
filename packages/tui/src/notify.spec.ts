import { describe, expect, test } from "bun:test";
import {
  DEFAULT_NOTIFY_SETTINGS,
  SOUND_NAMES,
  clampVolume,
  createNotifyCenter,
  decideNotification,
  resolveSoundName,
  sanitizeNotifyText,
  type NotifyBackend,
  type NotifyEvent,
  type NotifySettings,
} from "./notify";

const settings = (patch: Partial<NotifySettings> = {}): NotifySettings => ({ ...DEFAULT_NOTIFY_SETTINGS, ...patch });

function recorder() {
  const notifications: string[] = [];
  const sounds: string[] = [];
  const backend: NotifyBackend = {
    notify: (message) => notifications.push(message.title + "|" + message.body),
    playSound: (sound) => sounds.push(sound.name + "@" + sound.volume),
  };
  return { backend, notifications, sounds };
}

const question: NotifyEvent = { type: "question", formId: "f1", title: "登录表单" };

describe("T-39 通知默认值与焦点抑制", () => {
  test("默认：桌面通知关闭、声音关闭、音量 0.4", () => {
    expect(DEFAULT_NOTIFY_SETTINGS).toEqual({ desktop: false, sound: false, volume: 0.4 });
  });

  test("通知只在终端失焦时发送；聚焦或焦点未知时抑制", () => {
    const base = { settings: settings({ desktop: true }) };
    expect(decideNotification(question, { ...base, focused: true }).notification).toBeUndefined();
    expect(decideNotification(question, { ...base, focused: undefined }).notification).toBeUndefined();
    const unfocused = decideNotification(question, { ...base, focused: false });
    expect(unfocused.notification).toEqual({ title: "登录表单", body: "输入需要回应" });
  });

  test("声音默认不受焦点影响；可按调用限制聚焦/失焦", () => {
    const base = { settings: settings({ sound: true }) };
    expect(decideNotification(question, { ...base, focused: true }).sound).toEqual({ name: SOUND_NAMES.question, volume: 0.4 });
    expect(decideNotification(question, { ...base, focused: undefined }).sound).toBeDefined();
    expect(decideNotification(question, { ...base, focused: true, soundFocus: "unfocused" }).sound).toBeUndefined();
    expect(decideNotification(question, { ...base, focused: false, soundFocus: "unfocused" }).sound).toBeDefined();
    expect(decideNotification(question, { ...base, focused: false, soundFocus: "focused" }).sound).toBeUndefined();
    expect(decideNotification(question, { ...base, focused: true, soundFocus: "focused" }).sound).toBeDefined();
  });

  test("总开关关闭时对应通道不触发", () => {
    const off = decideNotification(question, { settings: settings(), focused: false });
    expect(off.notification).toBeUndefined();
    expect(off.sound).toBeUndefined();
  });

  test("权限请求的通知正文为「权限需要输入」", () => {
    const decision = decideNotification(
      { type: "permission", requestId: "p1" },
      { settings: settings({ desktop: true }), focused: false },
    );
    expect(decision.notification?.body).toBe("权限需要输入");
    expect(decision.notification?.title).toBe("zeta");
  });
});

describe("T-39 通知事件矩阵", () => {
  test("子会话请求只播放声音，不发送桌面通知", () => {
    const decision = decideNotification(
      { type: "session", status: "success", title: "子会话", subagent: true },
      { settings: settings({ desktop: true, sound: true }), focused: false },
    );
    expect(decision.notification).toBeUndefined();
    expect(decision.sound?.name).toBe(SOUND_NAMES.subagentComplete);
  });

  test("会话失败：标题「会话失败」+ 错误正文 + 错误音", () => {
    const decision = decideNotification(
      { type: "session", status: "failed", title: "主会话", error: new Error("模型超时") },
      { settings: settings({ desktop: true, sound: true }), focused: false },
    );
    expect(decision.notification).toEqual({ title: "会话失败", body: "模型超时" });
    expect(decision.sound?.name).toBe(SOUND_NAMES.error);
  });

  test("额度类错误不提醒", () => {
    const decision = decideNotification(
      { type: "session", status: "failed", title: "主会话", error: new Error("额度不足"), quotaError: true },
      { settings: settings({ desktop: true, sound: true }), focused: false },
    );
    expect(decision).toEqual({ skipped: "quota" });
  });

  test("子代理会话结束：不通知；有子会话时播放子代理完成音", () => {
    const noChild = decideNotification({ type: "subagent-end" }, { settings: settings({ desktop: true, sound: true }), focused: false });
    expect(noChild).toEqual({});
    const withChild = decideNotification({ type: "subagent-end", hasChild: true }, { settings: settings({ sound: true }) });
    expect(withChild.notification).toBeUndefined();
    expect(withChild.sound?.name).toBe(SOUND_NAMES.subagentComplete);
  });

  test("父会话完成音在有直接子代理运行时延后到子代理结束", () => {
    const { backend, sounds } = recorder();
    const center = createNotifyCenter({
      settings: () => settings({ sound: true }),
      backend,
    });
    center.handle({ type: "session", status: "success", title: "父会话", hasRunningChild: true });
    expect(sounds).toEqual([]);
    expect(center.pendingSounds()).toEqual([SOUND_NAMES.complete]);
    center.childFinished();
    expect(sounds).toEqual([SOUND_NAMES.complete + "@0.4"]);
    expect(center.pendingSounds()).toEqual([]);
  });
});

describe("T-39 去重与后端", () => {
  test("同一表单或权限请求只提醒一次；答复后允许再次提醒", () => {
    const { backend, notifications } = recorder();
    const center = createNotifyCenter({ settings: () => settings({ desktop: true }), focused: () => false, backend });
    expect(center.handle(question).skipped).toBeUndefined();
    expect(center.handle(question).skipped).toBe("duplicate");
    expect(center.handle({ type: "permission", requestId: "p1" }).skipped).toBeUndefined();
    expect(center.handle({ type: "permission", requestId: "p1" }).skipped).toBe("duplicate");
    expect(notifications).toHaveLength(2);
    center.resolve("f1");
    expect(center.handle(question).skipped).toBeUndefined();
    expect(notifications).toHaveLength(3);
  });

  test("后端抛错时静默失败，不阻塞调用方", () => {
    const bad: NotifyBackend = {
      notify: () => {
        throw new Error("no notification daemon");
      },
      playSound: () => {
        throw new Error("no audio device");
      },
    };
    const center = createNotifyCenter({
      settings: () => settings({ desktop: true, sound: true }),
      focused: () => false,
      backend: bad,
    });
    expect(() => center.handle(question)).not.toThrow();
  });
});

describe("T-39 文本清理、音量与声音名", () => {
  test("去除 ANSI 与控制字符，折叠空白并截断", () => {
    expect(sanitizeNotifyText("\u001b[31m红色\u001b[0m\u0007  文本\n下一行", 240)).toBe("红色 文本 下一行");
    expect(sanitizeNotifyText("x".repeat(100), 80)).toHaveLength(80);
    expect(sanitizeNotifyText("y".repeat(300), 240)).toHaveLength(240);
  });

  test("标题截断 80、正文截断 240，空标题回退产品名", () => {
    const decision = decideNotification(
      { type: "session", status: "interrupted", title: "t".repeat(100) },
      { settings: settings({ desktop: true }), focused: false },
    );
    expect(decision.notification?.title).toHaveLength(80);
    const failed = decideNotification(
      { type: "session", status: "failed", title: "x", error: "e".repeat(300) },
      { settings: settings({ desktop: true }), focused: false },
    );
    expect(failed.notification?.body).toHaveLength(240);
    const ansiTitle = decideNotification(
      { type: "question", formId: "f2", title: "\u001b[31m\u001b[0m" },
      { settings: settings({ desktop: true }), focused: false },
    );
    expect(ansiTitle.notification?.title).toBe("zeta");
  });

  test("音量夹取到 0 至 1", () => {
    expect(clampVolume(-1)).toBe(0);
    expect(clampVolume(0.4)).toBe(0.4);
    expect(clampVolume(2)).toBe(1);
    expect(clampVolume(Number.NaN)).toBe(0);
  });

  test("未知声音名回退默认音；覆盖优先", () => {
    expect(resolveSoundName("mystery", settings())).toBe(SOUND_NAMES.fallback);
    expect(resolveSoundName("mystery", settings({ soundOverrides: { mystery: "custom.wav" } }))).toBe("custom.wav");
    expect(resolveSoundName(SOUND_NAMES.error, settings())).toBe(SOUND_NAMES.error);
  });
});
