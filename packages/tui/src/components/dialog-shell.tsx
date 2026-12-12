/**
 * 对话框壳：尺寸档、遮罩、头部、footer、按钮行与关闭优先级。
 *
 * 只描述外部可观察行为：
 * - 三档宽度 60/88/116，实际取与「终端宽度减 2」的较小值；
 * - 非居中对话框自终端高度四分之一处开始，居中对话框垂直居中；
 * - 遮罩覆盖整屏并拦截鼠标，只有「遮罩内按下且遮罩内松开」才背景关闭；
 * - footer 次要动作靠左、主要动作靠右，窄屏（<60 列）纵向排列；
 * - 按钮行右对齐，左右/Tab 循环，回车执行激活项，悬停改变激活项。
 */
import { For, Show, createMemo, createSignal, type JSX } from "solid-js";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { useTheme } from "../theme-context";
import { clampHeight, clampWidth } from "./layout";
import { useDialogStack, type DialogSize } from "./dialog-stack";

export type DialogWidthKind = "compact" | "standard" | "wide" | "medium" | "large" | "xlarge";

const KIND_WIDTH: Readonly<Record<DialogWidthKind, number>> = {
  compact: 40,
  standard: 56,
  wide: 78,
  medium: 60,
  large: 88,
  xlarge: 116,
};

export const DIALOG_SIZE_WIDTH: Readonly<Record<DialogSize, number>> = Object.freeze({
  medium: 60,
  large: 88,
  xlarge: 116,
});

/** 实际对话框宽度：声明值与「终端宽度减 2」取较小者，至少 20 列。 */
export function dialogWidth(desired: number, terminalWidth: number): number {
  return Math.max(20, Math.min(desired, terminalWidth - 2));
}

/** 列表可视高度上限：终端高度一半向下取整减 6，再按内容行数收缩。 */
export function listVisibleHeight(terminalHeight: number, contentRows: number): number {
  return Math.max(1, Math.min(contentRows, Math.floor(terminalHeight / 2) - 6));
}

export interface EscapeState {
  readonly hasSelection: boolean;
  readonly editorText: string;
}

export type EscapeOutcome = "clear-selection" | "clear-editor" | "close";

/** 转义/控制键取消的优先级：清选择 → 清输入 → 关闭。 */
export function resolveEscape(state: EscapeState): EscapeOutcome {
  if (state.hasSelection) return "clear-selection";
  if (state.editorText.length > 0) return "clear-editor";
  return "close";
}

export interface DialogAction {
  readonly id: string;
  readonly label: string;
  /** 按键提示，如 "ctrl+d"；无绑定时整项隐藏。 */
  readonly key?: string;
  readonly group?: "secondary" | "primary";
  readonly disabled?: boolean;
  readonly visible?: boolean;
  readonly onTrigger?: () => void;
}

export interface DialogButton {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface DialogShellProps {
  readonly title: string;
  /** 兼容旧用法：边框底部的提示行。 */
  readonly hint?: string;
  readonly description?: string;
  /** 头部右侧的关闭提示；默认不显示。 */
  readonly closeHint?: string;
  readonly kind?: DialogWidthKind;
  readonly size?: DialogSize;
  readonly width?: number;
  readonly height?: number;
  readonly centered?: boolean;
  /** 内容紧贴边框：左右内边距为 0。 */
  readonly bleed?: boolean;
  /** 覆盖非居中布局的顶部起始行。 */
  readonly topOffset?: number;
  /** 内联渲染：不绘制遮罩与整屏定位，只显示对话框本体（用于停靠区）。 */
  readonly inline?: boolean;
  /** 左右内边距，默认 3；列表类传 4。 */
  readonly padding?: number;
  readonly footer?: readonly DialogAction[];
  readonly buttons?: readonly DialogButton[];
  readonly defaultButton?: string | "first" | "last";
  /** 按钮行是否截获方向键/Tab/回车，默认 true。 */
  readonly buttonKeys?: boolean;
  readonly onButton?: (button: DialogButton) => void;
  readonly onClose?: () => void;
  readonly onBackgroundClose?: () => void;
  readonly hasSelection?: () => boolean;
  readonly clearSelection?: () => void;
  readonly children: JSX.Element;
}

function actionVisible(action: DialogAction): boolean {
  return action.visible !== false && action.key !== "";
}

function DialogFooter(props: {
  readonly actions: readonly DialogAction[];
  readonly narrow: boolean;
  readonly theme: ReturnType<typeof useTheme>;
}) {
  const [hovered, setHovered] = createSignal<string | undefined>(undefined);
  const secondary = () => props.actions.filter((action) => actionVisible(action) && action.group !== "primary");
  const primary = () => props.actions.filter((action) => actionVisible(action) && action.group === "primary");
  const label = (action: DialogAction) => (action.key === undefined ? action.label : `${action.label} ${action.key}`);
  const tone = (action: DialogAction) =>
    action.disabled === true
      ? props.theme.color("dim")
      : hovered() === action.id
        ? props.theme.color("accent")
        : props.theme.color("muted");
  const actionProps = (action: DialogAction) => ({
    onMouseOver: () => setHovered(action.id),
    onMouseOut: () => setHovered(undefined),
    onMouseUp: () => {
      if (action.disabled !== true) action.onTrigger?.();
    },
  });
  return (
    <box
      flexDirection={props.narrow ? "column" : "row"}
      justifyContent="space-between"
      flexShrink={0}
      paddingTop={1}
      gap={1}
    >
      <box flexDirection="row" gap={2}>
        <For each={secondary()}>
          {(action) => (
            <box {...actionProps(action)}>
              <text fg={tone(action)}>{label(action)}</text>
            </box>
          )}
        </For>
      </box>
      <box flexDirection="row" gap={2} justifyContent="flex-end">
        <For each={primary()}>
          {(action) => (
            <box {...actionProps(action)}>
              <text fg={tone(action)}>{label(action)}</text>
            </box>
          )}
        </For>
      </box>
    </box>
  );
}

function DialogButtons(props: {
  readonly buttons: readonly DialogButton[];
  readonly defaultButton?: string | "first" | "last";
  readonly keys: boolean;
  readonly onButton?: (button: DialogButton) => void;
  readonly theme: ReturnType<typeof useTheme>;
}) {
  const [override, setOverride] = createSignal<number | undefined>(undefined);
  const count = () => props.buttons.length;
  const defaultIndex = (): number => {
    if (count() === 0) return 0;
    const value = props.defaultButton;
    if (value === "last") return count() - 1;
    if (value === undefined || value === "first") return 0;
    const found = props.buttons.findIndex((button) => button.id === value);
    return found >= 0 ? found : 0;
  };
  const active = (): number => Math.min(override() ?? defaultIndex(), Math.max(0, count() - 1));
  const move = (delta: number): void => {
    if (count() === 0) return;
    setOverride((value) => ((value ?? defaultIndex()) + delta + count()) % count());
  };
  const trigger = (button: DialogButton | undefined): void => {
    if (button === undefined || button.disabled === true) return;
    props.onButton?.(button);
  };

  useKeyboard((key) => {
    if (!props.keys || count() === 0 || key.eventType === "release") return;
    if (key.name === "left" || (key.name === "tab" && key.shift)) {
      key.preventDefault();
      key.stopPropagation();
      move(-1);
      return;
    }
    if (key.name === "right" || key.name === "tab") {
      key.preventDefault();
      key.stopPropagation();
      move(1);
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      key.stopPropagation();
      trigger(props.buttons[active()]);
    }
  });

  return (
    <box flexDirection="row" justifyContent="flex-end" gap={2} flexShrink={0} paddingTop={1}>
      <For each={props.buttons}>
        {(button, index) => (
          <box
            onMouseOver={() => setOverride(index())}
            onMouseUp={() => trigger(button)}
          >
            <text
              fg={
                button.disabled === true
                  ? props.theme.color("dim")
                  : index() === active()
                    ? props.theme.color("accent")
                    : props.theme.color("text")
              }
            >
              {`${index() === active() ? "[ " : "  "}${button.label}${index() === active() ? " ]" : "  "}`}
            </text>
          </box>
        )}
      </For>
    </box>
  );
}

export function DialogShell(props: DialogShellProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const stack = useDialogStack();
  const desiredWidth = (): number => {
    if (props.width !== undefined) return props.width;
    if (props.size !== undefined) return DIALOG_SIZE_WIDTH[props.size];
    return KIND_WIDTH[props.kind ?? "standard"];
  };
  const width = createMemo(() => dialogWidth(desiredWidth(), dimensions().width));
  const height = createMemo(() =>
    props.height === undefined ? undefined : clampHeight(props.height, dimensions().height),
  );
  const narrow = createMemo(() => dimensions().width < 60);
  const topOffset = createMemo(() =>
    props.topOffset ??
    Math.min(Math.floor(dimensions().height / 4), Math.max(0, dimensions().height - 4)),
  );
  const padding = (): number => (props.bleed === true ? 0 : (props.padding ?? 3));
  const close = (): void => {
    if (props.onClose !== undefined) props.onClose();
    else stack?.close();
  };
  let pressedOnMask = false;

  return (
    <box
      position={props.inline === true ? "relative" : "absolute"}
      left={0}
      top={0}
      width="100%"
      height={props.inline === true ? undefined : "100%"}
      flexDirection="column"
      alignItems="center"
      justifyContent={props.inline === true ? "flex-start" : props.centered === true ? "center" : "flex-start"}
      paddingTop={props.inline === true || props.centered === true ? 0 : topOffset()}
    >
      <Show when={props.inline !== true}>
        <box
          position="absolute"
          left={0}
          top={0}
          width="100%"
          height="100%"
          backgroundColor="#000000"
          opacity={0.55}
          onMouseDown={() => {
            if (props.hasSelection?.() === true) {
              pressedOnMask = false;
              props.clearSelection?.();
              return;
            }
            pressedOnMask = true;
          }}
          onMouseUp={() => {
            if (!pressedOnMask) return;
            pressedOnMask = false;
            (props.onBackgroundClose ?? close)();
          }}
        />
      </Show>
      <box
        flexDirection="column"
        border={true}
        borderColor={theme.color("borderAccent")}
        backgroundColor={theme.color("bgRaised")}
        title={props.title}
        bottomTitle={props.hint}
        width={props.inline === true ? "100%" : width()}
        height={height()}
        maxHeight={Math.max(3, dimensions().height - 1)}
        paddingLeft={padding()}
        paddingRight={padding()}
        flexShrink={0}
      >
        <Show when={props.description !== undefined || props.closeHint !== undefined}>
          <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
            <text fg={theme.color("muted")}>{props.description ?? ""}</text>
            <Show when={props.closeHint !== undefined}>
              <box onMouseUp={() => close()}>
                <text fg={theme.color("dim")}>{props.closeHint}</text>
              </box>
            </Show>
          </box>
        </Show>
        <box flexDirection="column" flexGrow={1} minHeight={0}>
          {props.children}
        </box>
        <Show when={(props.footer?.length ?? 0) > 0 && dimensions().height >= 10}>
          <DialogFooter actions={props.footer ?? []} narrow={narrow()} theme={theme} />
        </Show>
        <Show when={(props.buttons?.length ?? 0) > 0 && dimensions().height >= 10}>
          <DialogButtons
            buttons={props.buttons ?? []}
            defaultButton={props.defaultButton}
            keys={props.buttonKeys !== false}
            onButton={props.onButton}
            theme={theme}
          />
        </Show>
      </box>
    </box>
  );
}
