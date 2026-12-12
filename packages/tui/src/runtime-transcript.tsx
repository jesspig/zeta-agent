/**
 * 转录区视图：消息帧或首页英雄区，外加工具与消息插槽。
 */
import { Show } from "solid-js";
import { Transcript } from "./components/transcript";
import { HomeHero, ZetaFrame, messageLine } from "./runtime-ui";
import type { ZetaAppProps } from "./runtime-ui";
import type { TranscriptActionsHandle } from "./transcript-commands";
import type { EventSource } from "./signal";
import type { RuntimeMessage } from "./runtime-types";
import type { EditorHandle } from "./components/editor-state";
import type { ReactiveSlotHost } from "./slots-reactive";
import type { ZetaNativeSlots } from "./slots-native";

interface RuntimeTranscriptProps {
  readonly BoundSlot: ReactiveSlotHost<ZetaNativeSlots>["BoundSlot"];
  readonly app: ZetaAppProps;
  readonly isHome: () => boolean;
  readonly lines: () => readonly RuntimeMessage[];
  readonly resetKey: () => number;
  readonly editorHandle: () => EditorHandle | undefined;
  readonly setTranscriptActions: (handle: TranscriptActionsHandle | undefined) => void;
  readonly setFindOpen: (open: boolean) => void;
  readonly setTranscriptOverlayOpen: (open: boolean) => void;
}

export function RuntimeTranscript(props: RuntimeTranscriptProps) {
  const app = props.app;
  const { BoundSlot, isHome, lines, resetKey, editorHandle, setTranscriptActions, setFindOpen, setTranscriptOverlayOpen } = props;
  const homeNotices = (): readonly string[] =>
    lines()
      .filter((message) => message.role === "notice")
      .map((message) => String(message.content));
  return (
    <box flexDirection="column" flexGrow={1}>
      { }
      <BoundSlot name="tool" mode="replace">
        <text> </text>
      </BoundSlot>
      <BoundSlot name="message" mode="replace">
        <Show when={!isHome()} fallback={<HomeHero title={app.title} notices={homeNotices()} />}>
        <Show
          when={app.source}
          fallback={<ZetaFrame title={app.title} lines={lines().map(messageLine)} />}
        >
          {(sourceAccessor: () => EventSource) => (
            <Transcript
              source={sourceAccessor()}
              cwd={app.cwd}
              resources={app.resources}
              onReady={(handle) => setTranscriptActions(handle)}
              onFindStateChange={setFindOpen}
              onOverlayStateChange={setTranscriptOverlayOpen}
              onRestorePrompt={(text) => editorHandle()?.setValue(text)}
              resetKey={resetKey()}
              notices={lines()
                .filter((message) => message.role === "notice" && message.homePhase !== true)
                .map((message, index) => ({
                  kind: "notice" as const,
                  id: `n${index}-${String(message.content)}`,
                  tone: "muted" as const,
                  text: String(message.content),
                  atIndex: message.atEntryIndex,
                }))}
            />
          )}
        </Show>
        </Show>
      </BoundSlot>
    </box>
  );
}