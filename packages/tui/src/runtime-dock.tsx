/**
 * 运行时停靠区：编辑器或权限提示、页脚提示与 HUD 插槽。
 *
 * 只负责视图；所有状态与回调由 runtime-app 通过 props 提供。
 */
import { Show, untrack } from "solid-js";
import { ApprovalOverlay } from "./approval-ui";
import { FooterBridge } from "./components/footer-bridge";
import { FooterHints } from "./components/hint-bar";
import { HomeFooterRow } from "./runtime-ui";
import type { ZetaAppProps } from "./runtime-ui";
import { ZetaEditor } from "./components/editor";
import { toastFromError } from "./toast";
import type { EditorHandle, FollowUpQueue, SubmitMode } from "./components/editor";
import type { SelectorKind } from "./components/selector-overlay";
import type { SlashCommand } from "./slash";
import type { FocusController } from "./keymap-focus";
import type { ToastController } from "./toast";
import type { DraftSnapshot, createDraftController } from "./draft-store";
import type { ReactiveSlotHost } from "./slots-reactive";
import type { ZetaNativeSlots } from "./slots-native";

interface RuntimeDockProps {
  readonly app: ZetaAppProps;
  readonly BoundSlot: ReactiveSlotHost<ZetaNativeSlots>["BoundSlot"];
  readonly isHome: () => boolean;
  readonly approvalPending: () => boolean;
  readonly selectorOpen: () => SelectorKind | undefined;
  readonly paletteOpen: () => boolean;
  readonly overlayOpen: () => boolean;
  readonly helpOpen: () => boolean;
  readonly infoView: () => "status" | "debug" | "usage" | undefined;
  readonly dialogOpen: () => boolean;
  readonly findOpen: () => boolean;
  readonly terminalFocused: () => boolean;
  readonly onInterrupt: () => void;
  readonly onCompletionStateChange: (open: boolean) => void;
  readonly dimensions: () => { readonly width: number; readonly height: number };
  readonly catalog: () => readonly SlashCommand[];
  readonly sharedFollowUps: FollowUpQueue;
  readonly notify: (text: string) => void;
  readonly drafts: ReturnType<typeof createDraftController>;
  readonly status: () => "idle" | "streaming" | "tool";
  readonly modelLabel: () => string | undefined;
  readonly effort: () => string | undefined;
  readonly managedInput: FocusController;
  readonly effectiveModel: () => string | undefined;
  readonly setEditorText: (text: string) => void;
  readonly submit: (text: string, mode?: SubmitMode) => Promise<boolean>;
  readonly setRoute: (route: "home" | "session") => void;
  readonly toasts: ToastController;
  readonly setEditorHandle: (handle: EditorHandle) => void;
  readonly bumpEditorMount: () => void;
  readonly pendingRestore: () => DraftSnapshot | undefined;
  readonly clearPendingRestore: () => void;
  readonly draftKey: () => string;
  readonly footerHints: () => readonly ReturnType<import("./navigation-controller").NavigationController["footerHints"]>[number][];
  readonly onAttachmentDegraded: (count: number) => void;
}

export function RuntimeDock(props: RuntimeDockProps) {
  const app = props.app;
  const {
    BoundSlot, isHome, approvalPending, selectorOpen, paletteOpen, overlayOpen, helpOpen,
    infoView, dialogOpen, findOpen, terminalFocused, dimensions, catalog, sharedFollowUps, notify, drafts,
    status, modelLabel, effort, managedInput, effectiveModel, setEditorText, submit, setRoute, toasts, onInterrupt,
    onCompletionStateChange,
    setEditorHandle, bumpEditorMount, pendingRestore, clearPendingRestore, draftKey,
    footerHints, onAttachmentDegraded,
  } = props;
  return (
  <box width="100%" alignItems={isHome() ? "center" : "stretch"}>
  
      <box width="100%" maxWidth={isHome() ? 75 : undefined} flexDirection="column">
  
      <BoundSlot name="editor" mode="replace">
  
        <Show when={!approvalPending()} fallback={app.approvalUi !== undefined ? <ApprovalOverlay channel={app.approvalUi} /> : <text> </text>}>
  
        <Show when={selectorOpen() === undefined && !paletteOpen() && !overlayOpen() && !helpOpen() && infoView() === undefined}>
  
              <ZetaEditor
  
                commands={catalog()}
  
                followUps={sharedFollowUps}
  
                fileSearch={app.fileSearch}
  
                mentionSources={{ skills: app.resources?.skills }}
  
                cwd={app.cwd}
  
                onNotify={notify}
  
                onExit={app.onExit}
  
                onInterrupt={onInterrupt}
  
                onOpenQueue={() => drafts.openQueue()}
  
                status={status()}
  
                placeholders={[
  
                  "输入消息，/ 查看命令",
  
                  "问问这个项目的技术栈",
  
                  "帮我修复一个小问题",
  
                ]}
  
                metaLabel={
  
                  [app.provider, modelLabel(), effort()]
  
                    .filter((part) => part !== undefined && part.length > 0)
  
                    .join(" · ") || undefined
  
                }
  
                suspended={dialogOpen() || findOpen() || terminalFocused()}
  
                managedInput={managedInput}
  
                onChange={setEditorText}
  
                onEscape={() => app.onAbort?.()}
  
                onSubmitWithMode={(text, mode) => submit(text, mode)}

                onCompletionStateChange={onCompletionStateChange}
  
                onSubmitParts={app.onSubmitParts}
  
                onAttachmentDegraded={onAttachmentDegraded}

  
                onShellCommand={app.onShellCommand}
  
                onShellResult={(command, result) => {
  
                  setRoute("session");
  
                  if (app.onShellResult !== undefined) app.onShellResult(command, result);
  
                  else notify(`${result.ok ? "✓" : "✗"} ${command}${result.output.length > 0 ? `\n${result.output}` : ""}`); }}
  
                onSubmitError={(error) => {
  
                  toasts.push(toastFromError(error));
  
                  app.onSubmitError?.(error);
  
                }}
  
                onHandle={(h) => {
  
                  setEditorHandle(h);
  
                  bumpEditorMount();
  
                  app.onEditorHandle?.(h);
  
                  queueMicrotask(() => {
  
                    const pending = untrack(() => pendingRestore());
  
                    if (pending !== undefined) {
  
                      clearPendingRestore();
  
                      h.setValue(pending.text);
  
                      h.restoreAttachments?.(pending.attachments);
  
                      return;
  
                    }
  
                    const snap = drafts.store.load(draftKey());
  
                    if (snap !== undefined && snap.text !== h.value()) {
  
                      h.setValue(snap.text);
  
                      h.restoreAttachments?.(snap.attachments);
  
                    }
  
                  });
  
                }}
  
              />
  
        </Show>
  
        </Show>
  
      </BoundSlot>
  
      <Show when={!isHome() && dimensions().width >= 80}>
  
        <FooterHints hints={footerHints()} width={dimensions().width} />
  
      </Show>
  
      <BoundSlot name="footer" mode="replace">
  
        <Show
  
          when={isHome()}
  
          fallback={
  
            <FooterBridge
  
              source={app.source}
  
              model={effectiveModel() ?? "zeta"}
  
              pwd={app.cwd}
  
              provider={app.provider}
  
              modelId={effectiveModel()}
  
              telemetry={app.telemetry}
  
            />
  
          }
  
        >
  
          <HomeFooterRow label={app.cwd ?? "本地会话"} version={app.title} />
  
        </Show>
  
      </BoundSlot>
  
      <BoundSlot name="hud" mode="replace">
  
        <text> </text>
  
      </BoundSlot>
  
      </box>
  
    </box>
  );
}