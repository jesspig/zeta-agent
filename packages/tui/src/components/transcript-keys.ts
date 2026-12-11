import type { KeyEvent } from "@opentui/core";
import { untrack } from "solid-js";
import {
  scrollHalfPage,
  scrollLines,
  scrollPage,
  scrollToLast,
  topIndex,
  type TranscriptScrollState,
} from "../transcript-scroll";
import type { VariableLayout } from "../virtual";
import type { TimelineDisplayEntry } from "../timeline";
import type { TranscriptFind } from "./transcript-find";

const LINE_SCROLL = 1;

interface TranscriptKeyDeps {
  readonly find: TranscriptFind;
  readonly isModalOpen: () => boolean;
  readonly scroll: () => TranscriptScrollState;
  readonly layout: () => VariableLayout;
  readonly viewport: () => number;
  readonly displayEntries: () => readonly TimelineDisplayEntry[];
  readonly applyScroll: (transition: (state: TranscriptScrollState) => TranscriptScrollState) => void;
  readonly goFirstMessage: () => void;
  readonly goLastUserMessage: () => void;
  readonly goNextMessage: () => void;
  readonly goPreviousMessage: () => void;
  readonly goNextUserMessage: () => void;
  readonly goPreviousUserMessage: () => void;
  readonly toggleGroup: (id: string) => void;
  readonly cycleDetail: () => void;
  readonly toggleGrouping: () => void;
  readonly toggleTools: () => void;
  readonly toggleThinking: () => void;
}

/**
 * 转录键盘处理器：查找优先，其次滚动、跳转、导航与展开、详细度。
 * 鼠标与键盘共用同一组状态迁移函数。
 */
export function createTranscriptKeyHandler(deps: TranscriptKeyDeps): (key: KeyEvent) => void {
  return (key) => {
    if (key.eventType === "release") return;
    if (deps.isModalOpen()) return;
    if (deps.find.handleKey(key)) return;

    const consume = (): void => {
      key.preventDefault();
      key.stopPropagation();
    };
    const name = key.name;
    const pageUp = name === "pageup" || name === "kp_pageup" || name === "kppageup";
    const pageDown = name === "pagedown" || name === "kp_pagedown" || name === "kppagedown";
    if (pageUp) {
      consume();
      deps.applyScroll((state) => scrollPage(state, untrack(deps.layout), untrack(deps.viewport), -1));
      return;
    }
    if (pageDown) {
      consume();
      deps.applyScroll((state) => scrollPage(state, untrack(deps.layout), untrack(deps.viewport), 1));
      return;
    }
    if (key.ctrl && key.meta && name === "y") {
      consume();
      deps.applyScroll((state) => scrollLines(state, untrack(deps.layout), untrack(deps.viewport), -LINE_SCROLL));
      return;
    }
    if (key.ctrl && key.meta && name === "e") {
      consume();
      deps.applyScroll((state) => scrollLines(state, untrack(deps.layout), untrack(deps.viewport), LINE_SCROLL));
      return;
    }
    if (key.ctrl && key.meta && name === "u") {
      consume();
      deps.applyScroll((state) => scrollHalfPage(state, untrack(deps.layout), untrack(deps.viewport), -1));
      return;
    }
    if (key.ctrl && key.meta && name === "d") {
      consume();
      deps.applyScroll((state) => scrollHalfPage(state, untrack(deps.layout), untrack(deps.viewport), 1));
      return;
    }
    if ((key.ctrl && name === "g") || name === "home" || name === "kp_home") {
      consume();
      deps.goFirstMessage();
      return;
    }
    if (name === "end" && key.meta) {
      consume();
      deps.goLastUserMessage();
      return;
    }
    if ((key.ctrl && key.meta && name === "g") || name === "end" || name === "kp_end") {
      consume();
      deps.applyScroll((state) => scrollToLast(state, untrack(deps.layout), untrack(deps.viewport)));
      return;
    }
    if (key.ctrl && key.meta && name === "n") {
      consume();
      if (key.shift) deps.goNextUserMessage();
      else deps.goNextMessage();
      return;
    }
    if (key.ctrl && key.meta && name === "p") {
      consume();
      if (key.shift) deps.goPreviousUserMessage();
      else deps.goPreviousMessage();
      return;
    }
    if (key.ctrl && key.meta && name === "x") {
      consume();
      const index = topIndex(untrack(deps.scroll), untrack(deps.layout));
      const entry = untrack(deps.displayEntries)[index];
      if (entry !== undefined) deps.toggleGroup(entry.id);
      return;
    }
    if (key.ctrl && key.meta && name === "v") {
      consume();
      deps.cycleDetail();
      return;
    }
    if (key.ctrl && key.meta && name === "h") {
      consume();
      deps.toggleGrouping();
      return;
    }
    if (key.ctrl && name === "o") {
      consume();
      deps.toggleTools();
      return;
    }
    if (key.ctrl && name === "t") {
      consume();
      deps.toggleThinking();
    }
  };
}
