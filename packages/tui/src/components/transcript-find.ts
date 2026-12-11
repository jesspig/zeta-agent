import { createEffect, createMemo, createSignal, on, untrack } from "solid-js";
import type { KeyEvent } from "@opentui/core";
import {
  findCountLabel,
  findHighlightToken,
  findOccurrences,
  shouldResetFindHit,
  stepFindHit,
  type FindOccurrence,
} from "../find";
import { closeFind, findAt, type TranscriptScrollState } from "../transcript-scroll";
import type { VariableLayout } from "../virtual";
import type { TimelineDisplayEntry } from "../timeline";
import type { HighlightSpec } from "./transcript-entries";

interface TranscriptFindDeps {
  readonly entries: () => readonly TimelineDisplayEntry[];
  readonly layout: () => VariableLayout;
  readonly viewport: () => number;
  readonly applyScroll: (transition: (state: TranscriptScrollState) => TranscriptScrollState) => void;
}

export interface TranscriptFind {
  isOpen(): boolean;
  query(): string;
  hitIndex(): number;
  matches(): readonly FindOccurrence[];
  current(): FindOccurrence | undefined;
  countLabel(): string;
  open(): void;
  close(): void;
  toggle(): void;
  jump(delta: number): void;
  handleKey(key: KeyEvent): boolean;
  highlightFor(index: number): HighlightSpec | undefined;
}

/**
 * 查找控制器：查询输入、增量计数、当前项、循环步进与高亮。
 * 查找条占据输入区位置由调用方布局；开关键不写入其它控件。
 */
export function createTranscriptFind(deps: TranscriptFindDeps): TranscriptFind {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [hitIndex, setHitIndex] = createSignal(0);
  const matches = createMemo(() => findOccurrences(deps.entries(), query()));
  const current = createMemo(() => {
    const list = matches();
    if (list.length === 0) return undefined;
    return list[Math.min(Math.max(hitIndex(), 0), list.length - 1)];
  });

  const jump = (delta: number): void => {
    const list = untrack(matches);
    if (list.length === 0) return;
    const next = stepFindHit(untrack(hitIndex), delta, list.length);
    setHitIndex(next);
    const occurrence = list[next];
    if (occurrence !== undefined) {
      deps.applyScroll((state) => findAt(state, untrack(deps.layout), untrack(deps.viewport), occurrence.entryIndex));
    }
  };

  createEffect(on(query, (next, previous) => {
    if (previous !== undefined && !shouldResetFindHit(previous, next)) return;
    setHitIndex(0);
    const first = untrack(matches)[0];
    if (first !== undefined) {
      deps.applyScroll((state) => findAt(state, untrack(deps.layout), untrack(deps.viewport), first.entryIndex));
    }
  }));

  const openFind = (): void => {
    setOpen(true);
  };

  const close = (): void => {
    setOpen(false);
    setQuery("");
    setHitIndex(0);
    deps.applyScroll((state) => closeFind(state, untrack(deps.layout), untrack(deps.viewport)));
  };

  const consume = (key: KeyEvent): void => {
    key.preventDefault();
    key.stopPropagation();
  };

  const handleKey = (key: KeyEvent): boolean => {
    if (key.eventType === "release") return false;
    if (open()) {
      if (key.name === "escape" || (key.ctrl && key.name === "f")) {
        consume(key);
        close();
        return true;
      }
      if (key.name === "return" || key.name === "enter") {
        consume(key);
        jump(key.shift ? -1 : 1);
        return true;
      }
      if (key.name === "up" || key.name === "down") {
        consume(key);
        jump(key.name === "up" ? -1 : 1);
        return true;
      }
      if (key.name === "backspace") {
        consume(key);
        setQuery((value) => value.slice(0, -1));
        return true;
      }
      const typed = key.sequence !== undefined && key.sequence.length === 1 ? key.sequence : key.name;
      if (typed.length === 1 && !key.ctrl && !key.meta) {
        consume(key);
        setQuery((value) => value + typed);
        return true;
      }
      return false;
    }
    if ((key.ctrl || key.super) && key.name === "f") {
      consume(key);
      openFind();
      return true;
    }
    return false;
  };

  const highlightFor = (index: number): HighlightSpec | undefined => {
    if (!open()) return undefined;
    const needle = query();
    if (needle.trim().length === 0) return undefined;
    if (!matches().some((occurrence) => occurrence.entryIndex === index)) return undefined;
    const isCurrent = current()?.entryIndex === index;
    return { query: needle, current: isCurrent, token: findHighlightToken(isCurrent) };
  };

  return {
    isOpen: open,
    query,
    hitIndex,
    matches,
    current,
    countLabel: () => findCountLabel(query(), hitIndex(), matches().length),
    open: openFind,
    close,
    toggle: () => (open() ? close() : openFind()),
    jump,
    handleKey,
    highlightFor,
  };
}
