/**
 * 终端面板接线：会话生命周期、焦点隔离与视图。
 *
 * - 面板打开时惰性创建会话（宿主注入优先），关闭时销毁自有会话；
 * - 终端聚焦时暂停键位内核的托管输入并让出编辑器焦点，失焦后恢复。
 */
import { Show, createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js";
import type { FocusController } from "./keymap-focus";
import type { EditorHandle } from "./components/editor-state";
import { TerminalView, type TerminalSession } from "./components/terminal-view";
import { createPtyTerminalSession, type PtyTerminalSession } from "./terminal-session";

export interface RuntimeTerminalOptions {
  readonly injected?: TerminalSession;
  readonly panel: () => { readonly kind: string; readonly focus: string };
  readonly editorHandle: () => EditorHandle | undefined;
  readonly input: FocusController;
}

export interface RuntimeTerminal {
  readonly session: Accessor<TerminalSession | undefined>;
  readonly focused: () => boolean;
}

export function createRuntimeTerminal(options: RuntimeTerminalOptions): RuntimeTerminal {
  const [session, setSession] = createSignal<TerminalSession | undefined>(undefined);
  let owned: PtyTerminalSession | undefined;
  createEffect(on(() => options.panel().kind, (kind) => {
    if (kind === "terminal") {
      if (session() !== undefined) return;
      if (options.injected !== undefined) {
        setSession(options.injected);
      } else {
        owned = createPtyTerminalSession({ cols: 80, rows: 24 });
        setSession(owned);
      }
      return;
    }
    if (owned !== undefined) {
      owned.close();
      owned = undefined;
    }
    setSession(undefined);
  }));
  const focused = (): boolean => options.panel().kind === "terminal" && options.panel().focus === "right";
  createEffect(on(focused, (active) => {
    if (!active) {
      options.editorHandle()?.focus?.();
      return;
    }
    onCleanup(options.input.pause());
    options.editorHandle()?.blur?.();
  }));
  return { session, focused };
}

export interface TerminalPanelProps {
  readonly session?: TerminalSession;
  readonly focused: boolean;
  readonly width: number;
  readonly height: number;
}

export function TerminalPanel(props: TerminalPanelProps) {
  return (
    <Show when={props.session}>
      {(session: Accessor<TerminalSession>) => (
        <TerminalView
          session={session()}
          focused={props.focused}
          width={props.width}
          height={props.height}
        />
      )}
    </Show>
  );
}