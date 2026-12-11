/**
 * 键位内核测试宿主：只在测试中模拟焦点、按键与销毁，
 * 通过 seam 构造真实 Keymap 实例，不直接依赖键位库。
 */
import {
  Keymap,
  type HostMetadata,
  type KeyStrokeInput,
  type KeymapEvent,
  type KeymapHost,
} from "../keymap-seam";

class TestTarget {
  parent: TestTarget | null = null;
  isDestroyed = false;
  constructor(readonly id: string) {}
  append(child: TestTarget): TestTarget {
    child.parent = this;
    return child;
  }
}

class TestEvent implements KeymapEvent {
  readonly name: string;
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
  readonly super: boolean;
  readonly hyper?: boolean;
  propagationStopped = false;
  defaultPrevented = false;
  constructor(name: string, modifiers: Partial<KeyStrokeInput> = {}) {
    this.name = name;
    this.ctrl = modifiers.ctrl ?? false;
    this.shift = modifiers.shift ?? false;
    this.meta = modifiers.meta ?? false;
    this.super = modifiers.super ?? false;
    if (modifiers.hyper === true) this.hyper = true;
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopPropagation(): void {
    this.propagationStopped = true;
  }
}

interface TestHostOptions {
  readonly platform?: HostMetadata["platform"];
  readonly primaryModifier?: HostMetadata["primaryModifier"];
}

class TestHost implements KeymapHost<TestTarget, TestEvent> {
  readonly metadata: HostMetadata;
  readonly rootTarget = new TestTarget("root");
  isDestroyed = false;
  private focusedTarget: TestTarget | null = null;
  private readonly keyPressListeners = new Set<(event: TestEvent) => void>();
  private readonly keyReleaseListeners = new Set<(event: TestEvent) => void>();
  private readonly focusListeners = new Set<(target: TestTarget | null) => void>();
  private readonly destroyListeners = new Set<() => void>();
  private readonly targetDestroyListeners = new WeakMap<TestTarget, Set<() => void>>();
  constructor(options: TestHostOptions = {}) {
    this.metadata = {
      platform: options.platform ?? "linux",
      primaryModifier: options.primaryModifier ?? "ctrl",
      modifiers: { ctrl: "supported", shift: "supported", meta: "supported", super: "supported", hyper: "supported" },
    };
  }
  createTarget(id: string): TestTarget {
    return new TestTarget(id);
  }
  getFocusedTarget(): TestTarget | null {
    return this.focusedTarget !== null && !this.focusedTarget.isDestroyed ? this.focusedTarget : null;
  }
  getParentTarget(target: TestTarget): TestTarget | null {
    return target.parent;
  }
  isTargetDestroyed(target: TestTarget): boolean {
    return target.isDestroyed;
  }
  onKeyPress(listener: (event: TestEvent) => void): () => void {
    this.keyPressListeners.add(listener);
    return () => this.keyPressListeners.delete(listener);
  }
  onKeyRelease(listener: (event: TestEvent) => void): () => void {
    this.keyReleaseListeners.add(listener);
    return () => this.keyReleaseListeners.delete(listener);
  }
  onFocusChange(listener: (target: TestTarget | null) => void): () => void {
    this.focusListeners.add(listener);
    return () => this.focusListeners.delete(listener);
  }
  onDestroy(listener: () => void): () => void {
    this.destroyListeners.add(listener);
    return () => this.destroyListeners.delete(listener);
  }
  onTargetDestroy(target: TestTarget, listener: () => void): () => void {
    const listeners = this.targetDestroyListeners.get(target) ?? new Set<() => void>();
    listeners.add(listener);
    this.targetDestroyListeners.set(target, listeners);
    return () => listeners.delete(listener);
  }
  createCommandEvent(): TestEvent {
    return new TestEvent("synthetic");
  }
  focus(target: TestTarget | null): void {
    this.focusedTarget = target;
    for (const listener of this.focusListeners) listener(target);
  }
  press(name: string, modifiers: Partial<KeyStrokeInput> = {}): TestEvent {
    const event = new TestEvent(name, modifiers);
    for (const listener of this.keyPressListeners) listener(event);
    return event;
  }
  release(name: string, modifiers: Partial<KeyStrokeInput> = {}): TestEvent {
    const event = new TestEvent(name, modifiers);
    for (const listener of this.keyReleaseListeners) listener(event);
    return event;
  }
  destroyTarget(target: TestTarget): void {
    target.isDestroyed = true;
    for (const listener of [...(this.targetDestroyListeners.get(target) ?? [])]) listener();
  }
  destroy(): void {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    for (const listener of [...this.destroyListeners]) listener();
  }
}

interface TestKeymapHarness {
  readonly keymap: Keymap<TestTarget, TestEvent>;
  readonly host: TestHost;
  readonly root: TestTarget;
  cleanup(): void;
}

/** 创建带真实 Keymap 的测试宿主；默认按键解析器由调用方按需安装。 */
export function createTestKeymapHarness(options: TestHostOptions = {}): TestKeymapHarness {
  const host = new TestHost(options);
  const keymap = new Keymap(host);
  return {
    keymap,
    host,
    root: host.rootTarget,
    cleanup() {
      host.destroy();
    },
  };
}
