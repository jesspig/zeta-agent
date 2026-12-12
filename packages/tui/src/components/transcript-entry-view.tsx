import type { JSX } from "solid-js";
import type { TimelineDisplayEntry } from "../timeline";
import {
  AssistantMessage,
  CompactionBlock,
  Notice,
  ToolBlock,
  ToolGroupBlock,
  TranscriptGroupBlock,
  UserMessage,
} from "./transcript-entries";
import type { TranscriptFind } from "./transcript-find";
import type { TranscriptActions } from "./transcript-actions";

interface EntryRendererDeps {
  readonly find: TranscriptFind;
  readonly actions: TranscriptActions;
  readonly toolsExpanded: () => boolean;
  readonly expandedTools: () => ReadonlySet<string>;
  readonly thinkingExpanded: () => boolean;
  readonly expandedThinking: () => ReadonlySet<string>;
  readonly isExpanded: (entry: TimelineDisplayEntry) => boolean;
  readonly toggleGroup: (id: string) => void;
  readonly toggleTool: (id: string) => void;
  readonly toggleThinking: (id: string) => void;
  readonly cwd?: string;
}

/** 条目渲染器：把显示条目映射到组件，并透传查找高亮与展开状态。 */
export function createEntryRenderer(deps: EntryRendererDeps): (entry: TimelineDisplayEntry, index: number) => JSX.Element {
  const render = (entry: TimelineDisplayEntry, index: number): JSX.Element => {
    const highlight = deps.find.highlightFor(index);
    if (entry.kind === "user") {
      return <UserMessage entry={entry} highlight={highlight} onActivate={() => deps.actions.setMenuIndex(index)} />;
    }
    if (entry.kind === "tool") {
      return (
        <ToolBlock
          entry={entry}
          expanded={deps.toolsExpanded() || deps.expandedTools().has(entry.id)}
          cwd={deps.cwd}
          onToggle={() => deps.toggleTool(entry.id)}
        />
      );
    }
    if (entry.kind === "tool-group") {
      return (
        <ToolGroupBlock
          group={entry}
          expanded={deps.isExpanded(entry)}
          toolsExpanded={deps.toolsExpanded()}
          cwd={deps.cwd}
          onToggle={() => deps.toggleGroup(entry.id)}
        />
      );
    }
    if (entry.kind === "group") {
      return (
        <TranscriptGroupBlock
          group={entry}
          expanded={deps.isExpanded(entry)}
          onToggle={() => deps.toggleGroup(entry.id)}
          renderChild={(child) => render(child, index)}
        />
      );
    }
    if (entry.kind === "notice") return <Notice entry={entry} />;
    if (entry.kind === "compaction") return <CompactionBlock entry={entry} />;
    return (
      <AssistantMessage
        entry={entry}
        thinkingExpanded={deps.thinkingExpanded() || deps.expandedThinking().has(entry.id)}
        onToggleThinking={() => deps.toggleThinking(entry.id)}
        highlight={highlight}
      />
    );
  };
  return render;
}
