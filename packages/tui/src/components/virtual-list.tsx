import { For, createMemo, type JSX } from "solid-js";
import { createVariableLayout, visibleRange } from "../virtual";

interface VirtualListProps<T> {
  readonly items: readonly T[];
  readonly estimateHeight: (item: T, index: number) => number;
  readonly viewportHeight: number;
  readonly scrollTop?: number;
  readonly overscan?: number;
  readonly enabled?: boolean;
  /** 挂载窗口下界（含）；窗口外的条目即使可见也不渲染。 */
  readonly mountStart?: number;
  /** 挂载窗口上界（不含）。 */
  readonly mountEnd?: number;
  readonly onRenderItem?: (item: T, index: number) => void;
  readonly children: (item: T, index: number) => JSX.Element;
}

interface VisibleItem<T> {
  readonly item: T;
  readonly index: number;
}

export function VirtualList<T>(props: VirtualListProps<T>): JSX.Element {
  const layout = createMemo(() =>
    createVariableLayout(props.items.length, (index) => props.estimateHeight(props.items[index]!, index)),
  );
  const range = createMemo(() =>
    visibleRange(layout(), props.scrollTop ?? 0, props.viewportHeight, props.overscan ?? 0),
  );
  const enabled = (): boolean => props.enabled !== false;
  const mountStart = (): number => Math.max(0, props.mountStart ?? 0);
  const mountEnd = (): number => Math.min(props.items.length, props.mountEnd ?? props.items.length);
  const rendered = createMemo<readonly VisibleItem<T>[]>(() => {
    if (!enabled()) return props.items.map((item, index) => ({ item, index }));
    const { start, end } = range();
    const out: VisibleItem<T>[] = [];
    for (let index = Math.max(start, mountStart()); index < Math.min(end, mountEnd()); index += 1) {
      const item = props.items[index];
      if (item !== undefined) out.push({ item, index });
    }
    return out;
  });
  return (
    <box flexDirection="column" height={enabled() && layout().totalHeight > props.viewportHeight ? props.viewportHeight : undefined}>
      <For each={rendered()}>
        {(entry) => {
          props.onRenderItem?.(entry.item, entry.index);
          return <box flexDirection="column">{props.children(entry.item, entry.index)}</box>;
        }}
      </For>
    </box>
  );
}

export function estimateTextHeight(text: string, width: number, min = 1, max = 30): number {
  const usable = Math.max(1, width);
  const lines = text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / usable)), 0);
  return Math.max(min, Math.min(max, Math.ceil(lines)));
}
