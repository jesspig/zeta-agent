import { Show, createEffect, type JSX } from "solid-js";
import { CommandPaletteView, type Command } from "./command-palette";
import { ConfirmOverlay } from "./components/overlay";
import { TabContextMenu, type TabContextMenuProps } from "./components/tab-bar";
import { WhichKey, type WhichKeyProps } from "./components/hint-bar";
import { SelectorOverlay, SELECTOR_TITLES, type SelectorKind } from "./components/selector-overlay";
import { HelpOverlay } from "./components/help-overlay";
import { InfoDialog, type InfoLine } from "./components/info-dialog";
import { DialogStackProvider, type DialogEntry, type DialogStack } from "./components/dialog-stack";
import {
  MigrationOverlay,
  ReconnectOverlay,
  StartupLoadingOverlay,
  ThemeErrorOverlay,
  UpdateDialogOverlay,
  UpdateNotificationOverlay,
  VersionHighlightOverlay,
} from "./components/overlay-views";
import type { OverlayEntry, OverlayKind, OverlayRouter } from "./overlay-routing";
import type { NavigationController } from "./navigation-controller";
import type { RuntimeModelOption } from "./runtime-types";
import type { SelectOption } from "./components/selectors/selectors";

/** 运行时覆盖层：选择器、确认框、帮助、标签菜单、待定序列提示、命令面板与非对话框覆盖层。 */
interface RuntimeOverlaysProps {
  readonly stack: DialogStack;
  readonly navigation: NavigationController;
  readonly overlays: OverlayRouter;
  readonly state: {
    readonly selector?: SelectorKind;
    readonly confirm: boolean;
    readonly help: boolean;
    readonly palette: boolean;
    readonly model?: string;
    readonly effort?: string;
    readonly info?: { readonly title: string; readonly lines: readonly InfoLine[] };
  };
  readonly app: {
    readonly models?: readonly string[];
    readonly modelList?: readonly RuntimeModelOption[];
    readonly connection?: { readonly url?: string; readonly key?: string };
    readonly reasoningEffort?: string;
  };
  readonly editorKeys: readonly string[];
  readonly paletteCommands: readonly Command[];
  readonly customOptions: (kind: SelectorKind) => readonly SelectOption[] | undefined;
  readonly actions: {
    readonly selectOption: (option: SelectOption) => void;
    readonly selectModel: (value: string) => void;
    readonly effort: (value: string) => void;
    readonly connectSubmit: (url: string, key: string) => void;
    readonly openConnect: () => void;
    readonly cancelSelector: () => void;
    readonly confirmExit: () => void;
    readonly cancelConfirm: () => void;
    readonly closeHelp: () => void;
    readonly runPalette: (command: Command) => void;
    readonly cancelPalette: () => void;
    readonly closeInfo: () => void;
  };
}

/**
 * 非对话框覆盖层：启动加载、重连、迁移、主题错误与更新通知。
 * 它们可同时存在、互不夺焦，也不进入对话框栈。
 */
const NOTICE_ORDER: readonly OverlayKind[] = ["migration", "theme-error", "update-notification"];
const NOTICE_SLOT = 4;

function OverlayNoticeLayer(props: { readonly overlays: OverlayRouter }): JSX.Element {
  // 通知同时存在时自上而下依次排列，避免相互遮挡。
  const noticeTop = (kind: OverlayKind): number => {
    let offset = 1;
    for (const other of NOTICE_ORDER) {
      if (other === kind) return offset;
      if (props.overlays.has(other)) offset += NOTICE_SLOT;
    }
    return offset;
  };
  const markSeen = (version: string | undefined): void => {
    if (version !== undefined) props.overlays.markVersionSeen(version);
  };
  return (
    <>
      <Show when={props.overlays.find("reconnect")}>
        {(entry: () => OverlayEntry) => <ReconnectOverlay message={entry().payload.message} />}
      </Show>
      <Show when={props.overlays.find("migration")}>
        {(entry: () => OverlayEntry) => (
          <MigrationOverlay
            label={entry().payload.label}
            completed={entry().payload.completed}
            total={entry().payload.total}
            top={noticeTop("migration")}
          />
        )}
      </Show>
      <Show when={props.overlays.find("theme-error")}>
        {(entry: () => OverlayEntry) => (
          <ThemeErrorOverlay
            themeName={entry().payload.themeName ?? "未知主题"}
            message={entry().payload.message ?? "无法加载主题"}
            onDismiss={() => props.overlays.exitKind("theme-error")}
            top={noticeTop("theme-error")}
          />
        )}
      </Show>
      <Show when={props.overlays.find("update-notification")}>
        {(entry: () => OverlayEntry) => (
          <UpdateNotificationOverlay
            version={entry().payload.version ?? ""}
            top={noticeTop("update-notification")}
            onView={() => {
              markSeen(entry().payload.version);
              props.overlays.exitKind("update-notification");
              props.overlays.enter("update-dialog", {
                payload: {
                  ...(entry().payload.version === undefined ? {} : { version: entry().payload.version }),
                  status: "available",
                },
              });
            }}
            onDismiss={() => {
              markSeen(entry().payload.version);
              props.overlays.exitKind("update-notification");
            }}
          />
        )}
      </Show>
      <Show when={props.overlays.find("startup-loading")}>
        {(entry: () => OverlayEntry) => <StartupLoadingOverlay label={entry().payload.label} />}
      </Show>
    </>
  );
}

export function RuntimeOverlays(props: RuntimeOverlaysProps) {
  const stack = props.stack;
  const dialogId = (): string | undefined => {
    if (props.state.selector !== undefined) return "selector:" + props.state.selector;
    if (props.state.confirm) return "confirm";
    if (props.state.help) return "help";
    if (props.state.palette) return "palette";
    if (props.state.info !== undefined) return "info";
    const modal = props.overlays.topModal();
    return modal === undefined ? undefined : "overlay:" + modal.kind;
  };
  // 关闭回调只清理仍属于该来源的状态：被新覆盖层替换时不回写，避免关掉新覆盖层。
  const closeSource = (id: string): void => {
    if (id.startsWith("selector:")) {
      if (props.state.selector === id.slice("selector:".length)) props.actions.cancelSelector();
    } else if (id === "confirm") {
      if (props.state.confirm) props.actions.cancelConfirm();
    } else if (id === "help") {
      if (props.state.help) props.actions.closeHelp();
    } else if (id === "palette") {
      if (props.state.palette) props.actions.cancelPalette();
    } else if (id === "info") {
      if (props.state.info !== undefined) props.actions.closeInfo();
    } else if (id.startsWith("overlay:")) {
      props.overlays.exitKind(id.slice("overlay:".length) as OverlayKind);
    }
  };
  const renderDialog = (id: string) => {
    if (id.startsWith("overlay:")) {
      const kind = id.slice("overlay:".length) as OverlayKind;
      const entry = props.overlays.find(kind);
      if (kind === "version-highlight") {
        return (
          <VersionHighlightOverlay
            version={entry?.payload.version ?? ""}
            highlights={entry?.payload.highlights}
            onClose={() => props.overlays.exitKind(kind)}
          />
        );
      }
      return (
        <UpdateDialogOverlay
          status={entry?.payload.status ?? "checking"}
          version={entry?.payload.version}
          error={entry?.payload.message}
          onClose={() => props.overlays.exitKind(kind)}
        />
      );
    }
    if (id.startsWith("selector:")) {
      const kind = id.slice("selector:".length) as SelectorKind;
      return (
        <SelectorOverlay
          kind={kind}
          titles={SELECTOR_TITLES}
          modelIds={props.app.models}
          customOptions={props.customOptions(kind)}
          modelOptions={props.app.modelList ?? []}
          currentModel={props.state.model}
          effort={props.app.reasoningEffort ?? props.state.effort}
          connection={props.app.connection}
          onSelectOption={props.actions.selectOption}
          onSelectModel={props.actions.selectModel}
          onEffort={props.actions.effort}
          onConnectSubmit={props.actions.connectSubmit}
          onOpenConnect={props.actions.openConnect}
          onCancel={props.actions.cancelSelector}
        />
      );
    }
    if (id === "confirm") {
      return <ConfirmOverlay message="确定退出？" onConfirm={props.actions.confirmExit} onCancel={props.actions.cancelConfirm} />;
    }
    if (id === "help") {
      return <HelpOverlay sections={props.navigation.helpSections()} editorKeys={props.editorKeys} onClose={props.actions.closeHelp} />;
    }
    const info = props.state.info;
    if (id === "info" && info !== undefined) {
      return <InfoDialog title={info.title} lines={info.lines} onClose={props.actions.closeInfo} />;
    }
    return (
      <CommandPaletteView
        commands={props.navigation.paletteCommands(props.paletteCommands)}
        onRun={(command: Command) => props.actions.runPalette(command)}
        onCancel={props.actions.cancelPalette}
      />
    );
  };
  createEffect(() => {
    const id = dialogId();
    if (id === undefined) {
      if (stack.isOpen()) stack.closeAll();
      return;
    }
    if (stack.top()?.id === id) return;
    stack.open({ id, source: "runtime", render: () => renderDialog(id), onClose: () => closeSource(id) });
  });
  return (
    <DialogStackProvider stack={stack}>
      <Show when={stack.top()} keyed>
        {(entry: DialogEntry) => entry.render()}
      </Show>
      <Show when={props.navigation.tabMenuProps()}>
        {(menu: () => TabContextMenuProps) => <TabContextMenu {...menu()} />}
      </Show>
      <Show when={props.navigation.whichKeyProps()}>
        {(pending: () => WhichKeyProps) => <WhichKey {...pending()} />}
      </Show>
      <OverlayNoticeLayer overlays={props.overlays} />
    </DialogStackProvider>
  );
}
