/**
 * 统一列表对话框：搜索、导航、分组、动作与空态渲染。
 *
 * 规格要点（L-01 至 L-19）：
 * - 搜索框获得焦点；当前值存在时选中并滚到中央，否则选第一项；
 * - 上下环绕、翻页 10 项、首末、分区导航；
 * - 查询非空时扁平化并隐藏分类头，标题权重高于分类与补充文本；
 * - 禁用项不出现在搜索结果中；无数据与无匹配是两种空态；
 * - 异步搜索丢弃过期响应，失败可重试；
 * - 锁定后导航、提交与动作无效，但仍可滚动查看。
 */
import { For, Show, createEffect, createMemo, createSignal, on, onMount, type JSX } from "solid-js";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { useTheme } from "../../theme-context";
import { graphemeSafeTruncate } from "../../paste";
import { DialogShell, dialogWidth, listVisibleHeight, type DialogAction } from "../dialog-shell";
import { DIALOG_COMMAND_IDS, dialogShortcut } from "../dialog-keymap";
import {
  buildListRows,
  filterListOptions,
  moveCursor,
  pageCursor,
  sectionCursor,
  type ListAction,
  type ListOption,
} from "./list-model";

export type { ListAction, ListOption, ListRow } from "./list-model";
export {
  buildListRows,
  filterListOptions,
  moveCursor,
  optionScore,
  pageCursor,
  sectionCursor,
} from "./list-model";


export type ListAsyncState = "idle" | "loading" | "error";

export interface ListDialogProps {
  readonly title: string;
  readonly options: readonly ListOption[];
  readonly onSelect: (option: ListOption) => void;
  readonly onCancel: () => void;
  /** 选项自身处理；返回 false 时不触发 onSelect。 */
  readonly onAccept?: (option: ListOption) => boolean | void;
  readonly current?: string;
  readonly width?: number;
  readonly height?: number;
  readonly placeholder?: string;
  readonly emptyText?: string;
  readonly noMatchText?: string;
  readonly loadingText?: string;
  readonly errorText?: string;
  readonly locked?: boolean;
  readonly groupByCategory?: boolean;
  /** 未搜索时在顶部复制到「建议」分组的选项值。 */
  readonly suggested?: readonly string[];
  readonly sectionNavigation?: boolean;
  readonly showSearch?: boolean;
  readonly maxVisible?: number;
  readonly footer?: readonly DialogAction[];
  readonly actions?: readonly ListAction[];
  readonly onQueryChange?: (query: string) => void;
  readonly asyncSearch?: (query: string) => Promise<readonly ListOption[]>;
  readonly preserveSelection?: boolean;
  readonly renderDetail?: (option: ListOption) => JSX.Element;
}

export function ListDialog(props: ListDialogProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const [query, setQuery] = createSignal("");
  const [cursor, setCursor] = createSignal(0);
  const [asyncOptions, setAsyncOptions] = createSignal<readonly ListOption[]>([]);
  const [asyncState, setAsyncState] = createSignal<ListAsyncState>("idle");
  const [wheelShift, setWheelShift] = createSignal(0);
  let generation = 0;
  // 上一次渲染的列表，用于数据刷新时按值保持选择。
  let previousOptions: readonly ListOption[] = props.options;

  const width = createMemo(() => dialogWidth(props.width ?? 60, dimensions().width));
  const contentWidth = createMemo(() => Math.max(8, width() - 2 - 8));
  const searching = () => query().length > 0;

  const results = createMemo<readonly ListOption[]>(() => {
    if (props.asyncSearch !== undefined && searching()) return asyncOptions();
    return filterListOptions(query(), props.options);
  });

  const hasDetails = createMemo(
    () => props.renderDetail !== undefined || props.options.some((option) => option.detail !== undefined),
  );

  // 可视行同时受规格上限与对话框实际可用高度约束，避免在小终端溢出挤压。
  const visibleCount = createMemo(() => {
    const topOffset = Math.min(
      Math.floor(dimensions().height / 4),
      Math.max(0, dimensions().height - 4),
    );
    const chrome =
      (props.showSearch !== false ? 1 : 0) +
      (dimensions().height >= 10 ? 2 : 0) +
      (hasDetails() ? 4 : 0);
    const available = dimensions().height - topOffset - 2 - chrome;
    // 极矮终端下规格上限可能小于 3；保留 3 行，保证既有选择器的最小可用性。
    const capped = Math.max(3, listVisibleHeight(dimensions().height, props.maxVisible ?? 10));
    return Math.max(1, Math.min(props.maxVisible ?? 10, capped, available));
  });
  const rows = createMemo(() =>
    buildListRows(results(), searching(), props.groupByCategory !== false, props.suggested ?? []),
  );

  const cursorRow = createMemo(() => {
    const index = cursor();
    const found = rows().findIndex((row) => row.kind === "option" && row.index === index);
    return found >= 0 ? found : 0;
  });

  const windowStart = createMemo(() => {
    const total = rows().length;
    const max = Math.max(1, Math.min(visibleCount(), total));
    const centered = cursorRow() - Math.floor(max / 2);
    const clamped = Math.min(Math.max(0, centered + wheelShift()), Math.max(0, total - max));
    return clamped;
  });

  const visibleRows = createMemo(() => rows().slice(windowStart(), windowStart() + visibleCount()));
  const selected = (): ListOption | undefined => results()[cursor()];

  const placeCursor = (): void => {
    const list = results();
    if (list.length === 0) {
      setCursor(0);
      return;
    }
    const found = props.current === undefined ? -1 : list.findIndex((option) => option.value === props.current);
    setCursor(found >= 0 ? found : Math.min(cursor(), list.length - 1));
  };

  const updateQuery = (next: string): void => {
    setQuery(next);
    setWheelShift(0);
    props.onQueryChange?.(next);
    if (next.length === 0) {
      placeCursor();
    } else {
      setCursor(0);
    }
    if (props.asyncSearch !== undefined && next.length > 0) {
      const current = ++generation;
      setAsyncState("loading");
      void props
        .asyncSearch(next)
        .then((items) => {
          if (current !== generation) return;
          setAsyncOptions(items);
          setAsyncState("idle");
          setCursor(0);
        })
        .catch(() => {
          if (current !== generation) return;
          setAsyncState("error");
        });
    } else if (next.length === 0) {
      generation += 1;
      setAsyncState("idle");
      setAsyncOptions([]);
    }
  };

  onMount(() => {
    placeCursor();
  });

  createEffect(
    on(results, (list) => {
      setCursor((value) => Math.min(Math.max(0, value), Math.max(0, list.length - 1)));
    }),
  );

  createEffect(
    on(
      () => props.options,
      (next) => {
        if (props.preserveSelection === false) {
          previousOptions = next;
          setCursor((value) => Math.min(value, Math.max(0, next.length - 1)));
          return;
        }
        // 用刷新前的列表按当前索引取旧值，再在新列表中按值找回。
        const value = previousOptions[cursor()]?.value ?? props.current;
        previousOptions = next;
        if (value === undefined) return;
        const found = results().findIndex((option) => option.value === value);
        setCursor(found >= 0 ? found : Math.min(cursor(), Math.max(0, next.length - 1)));
      },
      { defer: true },
    ),
  );

  const submit = (option: ListOption | undefined): void => {
    if (props.locked === true || option === undefined || option.disabled === true) return;
    if (props.onAccept?.(option) === false) return;
    props.onSelect(option);
  };

  const comboOf = (key: {
    readonly name: string;
    readonly ctrl?: boolean;
    readonly shift?: boolean;
    readonly meta?: boolean;
  }): string => {
    const parts: string[] = [];
    if (key.ctrl === true) parts.push("ctrl");
    if (key.shift === true) parts.push("shift");
    if (key.meta === true) parts.push("meta");
    parts.push(key.name.toLowerCase());
    return parts.join("+");
  };

  useKeyboard((key) => {
    if (key.eventType === "release") return;
    const combo = comboOf(key);
    const action = props.actions?.find((entry) => entry.key.toLowerCase() === combo);
    if (action !== undefined) {
      key.preventDefault();
      key.stopPropagation();
      if (action.disabled !== true && props.locked !== true) action.run(selected());
      return;
    }
    if (key.name === "up" || (key.ctrl === true && key.name === "p")) {
      key.preventDefault();
      key.stopPropagation();
      if (props.locked !== true) {
        setWheelShift(0);
        setCursor((value) => moveCursor(value, -1, results().length));
      }
      return;
    }
    if (key.name === "down" || (key.ctrl === true && key.name === "n")) {
      key.preventDefault();
      key.stopPropagation();
      if (props.locked !== true) {
        setWheelShift(0);
        setCursor((value) => moveCursor(value, 1, results().length));
      }
      return;
    }
    if (key.name === "pageup" || key.name === "pagedown") {
      key.preventDefault();
      key.stopPropagation();
      if (props.locked !== true) {
        setCursor((value) => pageCursor(value, key.name === "pageup" ? -1 : 1, results().length));
      }
      return;
    }
    if (key.name === "home" || key.name === "end") {
      key.preventDefault();
      key.stopPropagation();
      if (props.locked !== true) setCursor(key.name === "home" ? 0 : Math.max(0, results().length - 1));
      return;
    }
    if (
      props.sectionNavigation === true &&
      (key.name === "left" || key.name === "right" || (key.meta === true && (key.name === "up" || key.name === "down")))
    ) {
      key.preventDefault();
      key.stopPropagation();
      if (props.locked !== true) {
        const direction: 1 | -1 = key.name === "left" || key.name === "up" ? -1 : 1;
        setCursor((value) => sectionCursor(results(), value, direction));
      }
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      key.stopPropagation();
      submit(selected());
      return;
    }
    if (key.name === "escape") {
      key.preventDefault();
      key.stopPropagation();
      props.onCancel();
      return;
    }
    if (key.ctrl === true && key.name === "c") {
      key.preventDefault();
      key.stopPropagation();
      if (query().length > 0) updateQuery("");
      else props.onCancel();
      return;
    }
    if (key.name === "backspace") {
      if (!searching()) return;
      key.preventDefault();
      key.stopPropagation();
      updateQuery(query().slice(0, -1));
      return;
    }
    if (props.showSearch !== false && key.name.length === 1 && key.ctrl !== true && key.meta !== true) {
      key.preventDefault();
      key.stopPropagation();
      updateQuery(query() + key.name);
    }
  });

  const footerActions = (): readonly DialogAction[] => {
    const fromProps = (props.footer ?? []).map((action) => ({ ...action, group: action.group ?? "primary" as const }));
    const fromActions = (props.actions ?? [])
      .filter((action) => action.hidden !== true)
      .map((action) => ({
        id: action.id,
        label: action.label,
        key: action.key,
        group: action.group ?? ("secondary" as const),
        disabled: action.disabled,
      }));
    return [
      ...fromActions,
      ...fromProps,
      {
        id: "dialog-confirm",
        label: "确认",
        key: dialogShortcut(DIALOG_COMMAND_IDS.selectSubmit) || "Enter",
        group: "primary",
      },
      {
        id: "dialog-cancel",
        label: "取消",
        key: dialogShortcut(DIALOG_COMMAND_IDS.close) || "Esc",
        group: "primary",
      },
    ];
  };

  const rowText = (option: ListOption): string => {
    const prefix = results()[cursor()]?.value === option.value ? "> " : "  ";
    const suffix = option.footer === undefined ? "" : `  ${option.footer}`;
    const body = option.description === undefined ? option.title : `${option.title} — ${option.description}`;
    return graphemeSafeTruncate(`${prefix}${body}${suffix}`, contentWidth());
  };

  const rowColor = (option: ListOption): string => {
    if (option.disabled === true || props.locked === true) return theme.color("dim");
    if (results()[cursor()]?.value === option.value) return theme.color("accent");
    return option.color ?? theme.color("text");
  };

  return (
    <DialogShell
      title={props.title}
      width={width()}
      height={props.height}
      padding={4}
      footer={footerActions()}
    >
      <Show when={props.showSearch !== false}>
        <text fg={theme.color("accent")}>{"> "}{query().length > 0 ? query() : (props.placeholder ?? "搜索…")}</text>
      </Show>
      <Show when={props.locked === true}>
        <text fg={theme.color("warning")}>列表已锁定，仅可滚动查看</text>
      </Show>
      <Show when={asyncState() === "loading" && searching()}>
        <text fg={theme.color("muted")}>{props.loadingText ?? "搜索中…"}</text>
      </Show>
      <Show when={asyncState() === "error" && searching()}>
        <text fg={theme.color("error")}>{props.errorText ?? "搜索失败，继续输入可重试"}</text>
      </Show>
      <Show when={asyncState() !== "loading" && asyncState() !== "error" && results().length === 0}>
        <text fg={theme.color("muted")}>
          {props.options.length === 0 && !searching()
            ? (props.emptyText ?? "暂无内容")
            : (props.noMatchText ?? "无匹配项")}
        </text>
      </Show>
      <For each={visibleRows()}>
        {(row) =>
          row.kind === "group" ? (
            <text fg={theme.color("mdHeading")}>{row.category}</text>
          ) : (
            <box
              onMouseOver={() => {
                if (props.locked !== true) setCursor(row.index);
              }}
              onMouseUp={() => submit(row.option)}
            >
              <text fg={rowColor(row.option)}>{rowText(row.option)}</text>
            </box>
          )
        }
      </For>
      <Show when={hasDetails()}>
        <box height={3} flexDirection="column" flexShrink={0} paddingTop={1}>
          <Show when={selected() !== undefined}>
            <Show
              when={props.renderDetail !== undefined}
              fallback={<text fg={theme.color("muted")}>{selected()?.detail ?? ""}</text>}
            >
              {props.renderDetail?.(selected()!)}
            </Show>
          </Show>
        </box>
      </Show>
      <box
        flexGrow={1}
        minHeight={0}
        onMouseScroll={(event) => {
          const direction = event.scroll?.direction;
          if (direction !== "up" && direction !== "down") return;
          const delta = direction === "down" ? 3 : -3;
          if (props.locked === true) {
            setWheelShift((value) => Math.max(0, value + delta));
          } else {
            setCursor((value) => moveCursor(value, delta, results().length, false));
          }
        }}
      />
    </DialogShell>
  );
}