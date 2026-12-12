import { Show, createEffect } from "solid-js";
import { CommandPaletteView, type Command } from "./command-palette";
import { ConfirmOverlay } from "./components/overlay";
import { TabContextMenu, type TabContextMenuProps } from "./components/tab-bar";
import { WhichKey, type WhichKeyProps } from "./components/hint-bar";
import { SelectorOverlay, SELECTOR_TITLES, type SelectorKind } from "./components/selector-overlay";
import { HelpOverlay } from "./components/help-overlay";
import { DialogStackProvider, type DialogEntry, type DialogStack } from "./components/dialog-stack";
import type { NavigationController } from "./navigation-controller";
import type { RuntimeModelOption } from "./runtime-types";
import type { SelectOption } from "./components/selectors/selectors";

/** 运行时覆盖层：选择器、确认框、帮助、标签菜单、待定序列提示与命令面板。 */
interface RuntimeOverlaysProps {
  readonly stack: DialogStack;
  readonly navigation: NavigationController;
  readonly state: {
    readonly selector?: SelectorKind;
    readonly confirm: boolean;
    readonly help: boolean;
    readonly palette: boolean;
    readonly model?: string;
    readonly effort?: string;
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
  };
}

export function RuntimeOverlays(props: RuntimeOverlaysProps) {
  const stack = props.stack;
  const dialogId = (): string | undefined => {
    if (props.state.selector !== undefined) return "selector:" + props.state.selector;
    if (props.state.confirm) return "confirm";
    if (props.state.help) return "help";
    if (props.state.palette) return "palette";
    return undefined;
  };
  const closeSource = (id: string): void => {
    if (id.startsWith("selector:")) props.actions.cancelSelector();
    else if (id === "confirm") props.actions.cancelConfirm();
    else if (id === "help") props.actions.closeHelp();
    else props.actions.cancelPalette();
  };
  const renderDialog = (id: string) => {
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
    </DialogStackProvider>
  );
}
