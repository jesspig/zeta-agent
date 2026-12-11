import type { FrameState } from "./frame-state";
import type { ScreenMode } from "./dual-mode";
import { OpenTuiBackend } from "./backend-opentui";

export interface Frame {
  readonly snapshot: string;
}

export interface TestRenderOptions {
  readonly width: number;
  readonly height: number;
}

export interface TestHandle {
  renderOnce(): Promise<void>;
  captureCharFrame(): string;
  destroy(): void;
}

export interface BackendSize {
  readonly width: number;
  readonly height: number;
}

export interface BackendKeyEvent {
  readonly name: string;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly meta?: boolean;
  readonly option?: boolean;
  readonly super?: boolean;
  readonly eventType?: "press" | "release" | "repeat";
  readonly defaultPrevented?: boolean;
  readonly propagationStopped?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

export interface BackendMountOptions extends BackendSize {
  readonly screenMode?: ScreenMode;
  readonly useKittyKeyboard?: boolean;
}

export type BackendEvent =
  | { readonly type: "key"; readonly key: BackendKeyEvent }
  | { readonly type: "paste"; readonly text: string }
  | { readonly type: "resize"; readonly size: BackendSize };

export interface BackendClipboard {
  copy(text: string): void;
}

export interface RendererBackend {
  render(frame: FrameState): Frame;
  mount(options: BackendMountOptions): Promise<void> | void;
  input(event: BackendKeyEvent): boolean;
  event(listener: (event: BackendEvent) => void): () => void;
  resize(size: BackendSize): void;
  readonly clipboard: BackendClipboard;
  testRender(app: () => FrameState, opts: TestRenderOptions): Promise<TestHandle>;
  renderApp?(app: () => unknown, opts: AppRenderOptions): Promise<AppRenderHandle>;
  destroy(): void;
}

export interface TuiHandle {
  readonly backend: RendererBackend;
  render(frame: FrameState): Frame;
  mount(options: BackendMountOptions): Promise<void> | void;
  input(event: BackendKeyEvent): boolean;
  event(listener: (event: BackendEvent) => void): () => void;
  resize(size: BackendSize): void;
  readonly clipboard: BackendClipboard;
  destroy(): void;
}

export interface AppRenderHandle {
  waitForExit(): Promise<void>;
  destroy(): Promise<void>;
}

export interface AppRenderOptions extends BackendMountOptions {
  readonly renderer?: unknown;
}

export interface CreateTuiOptions {
  readonly backend?: RendererBackend;
}

export function createBackendKeyEvent(
  input: Omit<BackendKeyEvent, "preventDefault" | "stopPropagation" | "defaultPrevented" | "propagationStopped"> & {
    readonly onPreventDefault?: () => void;
    readonly onStopPropagation?: () => void;
  },
): BackendKeyEvent {
  const { onPreventDefault, onStopPropagation, ...fields } = input;
  let defaultPrevented = false;
  let propagationStopped = false;
  return {
    ...fields,
    get defaultPrevented() {
      return defaultPrevented;
    },
    get propagationStopped() {
      return propagationStopped;
    },
    preventDefault() {
      defaultPrevented = true;
      onPreventDefault?.();
    },
    stopPropagation() {
      propagationStopped = true;
      onStopPropagation?.();
    },
  };
}

export function frameSnapshot(handle: TestHandle): string {
  return handle.captureCharFrame();
}

export function createTui(options: CreateTuiOptions = {}): TuiHandle {
  const backend = options.backend ?? new OpenTuiBackend();
  return {
    backend,
    render: (frame) => backend.render(frame),
    mount: (mountOptions) => backend.mount(mountOptions),
    input: (event) => backend.input(event),
    event: (listener) => backend.event(listener),
    resize: (size) => backend.resize(size),
    get clipboard() {
      return backend.clipboard;
    },
    destroy: () => backend.destroy(),
  };
}
