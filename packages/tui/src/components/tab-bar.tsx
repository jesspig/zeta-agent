import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { truncateToWidth } from "../display-width";
import { createDoubleClickTracker } from "../mouse";
import {
  horizontalTabWidth,
  SPINNER_FRAME_MS,
  spinnerFrame,
  indicatorFor,
  tabOverflow,
  type ClosedTab,
  type TabIndicatorStyle,
  type TabInfo,
  type TabMenuState,
  type TabOrientation,
  type TabState,
} from "../tabs";
import { useTheme } from "../theme-context";

export interface TabBarProps {
  readonly state: TabState;
  readonly orientation?: TabOrientation;
  readonly width?: number;
  readonly indicatorStyle?: TabIndicatorStyle;
  /** 忙碌标签的旋转动画；默认开启，可按实例关闭。 */
  readonly animations?: boolean;
  readonly menu?: TabMenuState | undefined;
  readonly onActivate?: (id: string) => void;
  readonly onClose?: (id: string) => void;
  readonly onNew?: () => void;
  readonly onSearch?: () => void;
  readonly onReorder?: (id: string, toIndex: number) => void;
  readonly onContextMenu?: (menu: TabMenuState | undefined) => void;
  readonly onRename?: (id: string) => void;
  readonly onRenameCommit?: (id: string, title: string) => void;
  readonly onRenameCancel?: (id: string) => void;
  readonly onCopyId?: (id: string) => void;
  readonly onReopen?: (id: string) => void;
  readonly onResize?: (width: number) => void;
  readonly onScroll?: (delta: 1 | -1) => void;
}

export interface TabVisibleRange {
  readonly start: number;
  readonly end: number;
  readonly hiddenLeft: number;
  readonly hiddenRight: number;
}

export function visibleTabRange(count: number, capacity: number, activeIndex: number): TabVisibleRange {
  if (capacity <= 0) return { start: 0, end: 0, hiddenLeft: 0, hiddenRight: count };
  if (count <= capacity) return { start: 0, end: count, hiddenLeft: 0, hiddenRight: 0 };
  const centered = activeIndex - Math.floor(capacity / 2);
  const start = Math.max(0, Math.min(centered, count - capacity));
  return { start, end: start + capacity, hiddenLeft: start, hiddenRight: count - start - capacity };
}

function detailFor(tab: TabInfo): string {
  const parts = [tab.project, tab.branch].filter((part): part is string => part !== undefined && part.length > 0);
  return parts.join(" · ");
}

export function TabBar(props: TabBarProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const [hovered, setHovered] = createSignal<string | undefined>(undefined);
  const [dragId, setDragId] = createSignal<string | undefined>(undefined);
  const [dragOver, setDragOver] = createSignal<number | undefined>(undefined);
  const [dragged, setDragged] = createSignal(false);
  const [measured, setMeasured] = createSignal(0);
  const separatorDoubleClick = createDoubleClickTracker();
  const vertical = () => (props.orientation ?? "horizontal") === "vertical";
  const width = () => props.width ?? (measured() > 0 ? measured() : dimensions().width);
  const count = () => props.state.tabs.length;
  const activeIndex = () => props.state.tabs.findIndex((tab) => tab.id === props.state.activeId);
  // 忙碌标签的旋转指示：只在进行时推进，卸载即停。
  const [elapsed, setElapsed] = createSignal(0);
  const anyBusy = () => props.state.tabs.some((tab) => tab.busy === true);
  createEffect(() => {
    if (!anyBusy() || props.animations === false) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Date.now() - started), SPINNER_FRAME_MS);
    onCleanup(() => clearInterval(timer));
  });

  // 内联重命名：菜单把标签标记为 renaming 后，由标签栏接管按键编辑标题。
  const renamingTab = () => props.state.tabs.find((tab) => tab.renaming === true);
  const [renameDraft, setRenameDraft] = createSignal("");
  createEffect(() => {
    const tab = renamingTab();
    setRenameDraft(tab?.title ?? "");
  });
  useKeyboard((key) => {
    const tab = renamingTab();
    if (tab === undefined || key.eventType === "release") return;
    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      key.stopPropagation();
      props.onRenameCommit?.(tab.id, renameDraft());
      return;
    }
    if (key.name === "escape") {
      key.preventDefault();
      key.stopPropagation();
      props.onRenameCancel?.(tab.id);
      return;
    }
    if (key.name === "backspace") {
      key.preventDefault();
      key.stopPropagation();
      setRenameDraft((value) => value.slice(0, -1));
      return;
    }
    if (key.name.length === 1 && key.ctrl !== true && key.meta !== true) {
      key.preventDefault();
      key.stopPropagation();
      setRenameDraft((value) => value + key.name);
    }
  });

  const availableWidth = () => Math.max(1, vertical() ? width() : width() - 2);
  const tabWidth = createMemo(() => {
    if (vertical()) return Math.max(5, Math.min(72, width()));
    return horizontalTabWidth(availableWidth(), count());
  });
  const overflow = createMemo(() => tabOverflow(availableWidth(), tabWidth(), count()));
  const range = createMemo(() =>
    vertical()
      ? { start: 0, end: count(), hiddenLeft: 0, hiddenRight: 0 }
      : visibleTabRange(count(), overflow().capacity, Math.max(0, activeIndex())),
  );

  const activate = (id: string): void => {
    if (dragged()) {
      setDragged(false);
      return;
    }
    props.onActivate?.(id);
  };

  const beginDrag = (id: string, index: number): void => {
    setDragId(id);
    setDragOver(index);
    setDragged(false);
  };

  const moveDrag = (index: number): void => {
    if (dragId() === undefined) return;
    if (dragOver() !== index) {
      setDragOver(index);
      setDragged(true);
    }
  };

  const endDrag = (): void => {
    const id = dragId();
    const target = dragOver();
    if (id !== undefined && target !== undefined && dragged()) props.onReorder?.(id, target);
    setDragId(undefined);
    setDragOver(undefined);
  };

  const closeMarker = (tab: TabInfo) => (
    <box
      flexShrink={0}
      onMouseDown={(event) => {
        event.stopPropagation();
        if (event.button === 1) props.onClose?.(tab.id);
      }}
      onMouseUp={(event) => {
        event.stopPropagation();
        props.onClose?.(tab.id);
      }}
    >
      <text fg={theme.color("muted")}>×</text>
    </box>
  );

  return (
    <Show when={count() > 0}>
      <box
        flexDirection={vertical() ? "column" : "row"}
        width={vertical() ? tabWidth() : "100%"}
        height={vertical() ? undefined : 1}
        flexShrink={0}
        onSizeChange={function (this: { readonly width: number }) {
          setMeasured(this.width);
        }}
      >
        <Show when={!vertical() && range().hiddenLeft > 0}>
          <text fg={theme.color("muted")}>{`‹${String(range().hiddenLeft)}`}</text>
        </Show>
        <For each={props.state.tabs.slice(range().start, range().end)}>
          {(tab, index) => {
            const absolute = () => range().start + index();
            const active = () => props.state.activeId === tab.id;
            const indicator = () =>
              props.animations !== false && tab.busy === true && (props.indicatorStyle ?? "status") === "status"
                ? spinnerFrame(elapsed())
                : indicatorFor(tab, absolute(), props.indicatorStyle ?? "status");
            const compact = () => vertical() && tabWidth() < 12;
            const titleWidth = () => Math.max(1, tabWidth() - 2);
            const detail = () => detailFor(tab);
            return (
              <box
                flexDirection="column"
                width={vertical() ? tabWidth() : tabWidth()}
                height={vertical() ? (compact() || detail().length === 0 ? 1 : 2) : 1}
                flexShrink={0}
                backgroundColor={active() ? theme.color("selectedBg") : undefined}
                onMouseDown={(event) => {
                  if (event.button === 1) {
                    event.stopPropagation();
                    props.onClose?.(tab.id);
                    return;
                  }
                  if (event.button === 2) {
                    event.stopPropagation();
                    props.onContextMenu?.({ targetId: tab.id, source: "tab" });
                    return;
                  }
                  beginDrag(tab.id, absolute());
                }}
                onMouseMove={() => moveDrag(absolute())}
                onMouseUp={(event) => {
                  if (event.button === 0) activate(tab.id);
                  endDrag();
                }}
                onMouseOver={() => setHovered(tab.id)}
                onMouseOut={() => setHovered((current) => (current === tab.id ? undefined : current))}
                onMouseScroll={(event) => {
                  if (event.scroll?.direction === "up") props.onScroll?.(-1);
                  if (event.scroll?.direction === "down") props.onScroll?.(1);
                }}
              >
                <box flexDirection="row" height={1}>
                  <text fg={active() ? theme.color("accent") : theme.color("text")}>{indicator()}</text>
                  <Show
                    when={tab.renaming === true}
                    fallback={
                      <text fg={active() ? theme.color("accent") : theme.color("text")}>
                        {compact() ? "" : truncateToWidth(" " + tab.title, titleWidth())}
                      </text>
                    }
                  >
                    <text fg={theme.color("accent")}>{truncateToWidth(" " + renameDraft() + "▏", titleWidth())}</text>
                  </Show>
                  <Show when={!compact() && (active() || hovered() === tab.id)}>{closeMarker(tab)}</Show>
                </box>
                <Show when={vertical() && !compact() && detail().length > 0}>
                  <text fg={theme.color("dim")}>{truncateToWidth(detail(), titleWidth())}</text>
                </Show>
              </box>
            );
          }}
        </For>
        <Show when={!vertical() && range().hiddenRight > 0}>
          <text fg={theme.color("muted")}>{`${String(range().hiddenRight)}›`}</text>
        </Show>
        <box
          flexShrink={0}
          onMouseUp={(event) => {
            if (event.button === 2) props.onContextMenu?.({ source: "new" });
            else props.onNew?.();
          }}
          onMouseOver={() => setHovered("__new__")}
          onMouseOut={() => setHovered((current) => (current === "__new__" ? undefined : current))}
        >
          <text fg={hovered() === "__new__" ? theme.color("accent") : theme.color("muted")}> +</text>
        </box>
        <Show when={vertical()}>
          <box
            flexShrink={0}
            height={1}
            onMouseUp={() => props.onSearch?.()}
          >
            <text fg={theme.color("muted")}> ⌕ 搜索会话</text>
          </box>
          <box
            width={1}
            flexGrow={1}
            onMouseDown={() => {
              if (separatorDoubleClick.click()) props.onResize?.(42);
            }}
            onMouseMove={(event) => {
              if (event.isDragging === true) props.onResize?.(event.x);
            }}
          >
            <text fg={theme.color("borderMuted")}>│</text>
          </box>
        </Show>
      </box>
    </Show>
  );
}

export interface TabContextMenuProps {
  readonly menu: TabMenuState;
  readonly target?: TabInfo;
  readonly recent: readonly ClosedTab[];
  readonly onNew?: () => void;
  readonly onRename?: (id: string) => void;
  readonly onCopyId?: (id: string) => void;
  readonly onClose?: (id: string) => void;
  readonly onReopen?: (id: string) => void;
  readonly onDismiss?: () => void;
}

export function TabContextMenu(props: TabContextMenuProps) {
  const theme = useTheme();
  const tab = () => props.target;
  const isTabMenu = (): boolean => props.menu.source === "tab" && tab() !== undefined;
  // 菜单项是唯一来源：渲染、鼠标与键盘都从这里取。
  const items = (): readonly { readonly label: string; readonly run: () => void }[] => {
    if (isTabMenu()) {
      return [
        { label: "新建标签", run: () => props.onNew?.() },
        { label: "重命名", run: () => props.onRename?.(tab()?.id ?? "") },
        { label: "复制会话标识", run: () => props.onCopyId?.(tab()?.id ?? "") },
        { label: "关闭", run: () => props.onClose?.(tab()?.id ?? "") },
      ];
    }
    return props.recent.slice(0, 8).map((entry) => ({ label: entry.tab.title, run: () => props.onReopen?.(entry.tab.id) }));
  };
  const [cursor, setCursor] = createSignal(0);
  useKeyboard((key) => {
    if (key.eventType === "release") return;
    const list = items();
    if (key.name === "escape") {
      key.preventDefault();
      key.stopPropagation();
      props.onDismiss?.();
      return;
    }
    if (key.name === "up" || key.name === "down") {
      key.preventDefault();
      key.stopPropagation();
      if (list.length === 0) return;
      const delta = key.name === "down" ? 1 : -1;
      setCursor((value) => ((value + delta) % list.length + list.length) % list.length);
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      key.stopPropagation();
      list[Math.min(cursor(), Math.max(0, list.length - 1))]?.run();
    }
  });
  return (
    <>
      <box
        position="absolute"
        left={0}
        top={0}
        width="100%"
        height="100%"
        onMouseDown={() => props.onDismiss?.()}
      />
      <box
        flexDirection="column"
        borderStyle="single"
        borderColor={theme.color("border")}
        width={28}
        onMouseDown={(event) => {
          event.stopPropagation();
          props.onDismiss?.();
        }}
      >
        <Show when={!isTabMenu()}>
          <>
            <text fg={theme.color("mdHeading")}>最近关闭</text>
            <Show when={props.recent.length > 0} fallback={<text fg={theme.color("muted")}>  无记录</text>}>
              <text fg={theme.color("muted")}> </text>
            </Show>
          </>
        </Show>
        <For each={items()}>
          {(entry, index) => (
            <box
              height={1}
              onMouseDown={(event) => event.stopPropagation()}
              onMouseUp={() => entry.run()}
              onMouseOver={() => setCursor(index())}
            >
              <text fg={index() === cursor() ? theme.color("accent") : theme.color("text")}>{`  ${entry.label}`}</text>
            </box>
          )}
        </For>
      </box>
    </>
  );
}
