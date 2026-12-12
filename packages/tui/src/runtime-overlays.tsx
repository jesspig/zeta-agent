import { Show } from "solid-js";
import { CommandPaletteView, type Command } from "./command-palette";
import { ConfirmOverlay } from "./components/overlay";
import { TabContextMenu, type TabContextMenuProps } from "./components/tab-bar";
import { WhichKey, type WhichKeyProps } from "./components/hint-bar";
import { SelectorOverlay, SELECTOR_TITLES, type SelectorKind } from "./components/selector-overlay";
import { HelpOverlay } from "./components/help-overlay";
import type { NavigationController } from "./navigation-controller";
import type { RuntimeModelOption } from "./runtime-types";
import type { SelectOption } from "./components/selectors/selectors";

/** 运行时覆盖层：选择器、确认框、帮助、标签菜单、待定序列提示与命令面板。 */
interface RuntimeOverlaysProps {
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
  return (
    <>
      <Show when={props.state.selector !== undefined}>
        {() => {
          const kind = props.state.selector as SelectorKind;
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
        }}
      </Show>
      <Show when={props.state.confirm}>
        <ConfirmOverlay message="确定退出？" onConfirm={props.actions.confirmExit} onCancel={props.actions.cancelConfirm} />
      </Show>
      <Show when={props.state.help}>
        <HelpOverlay sections={props.navigation.helpSections()} editorKeys={props.editorKeys} onClose={props.actions.closeHelp} />
      </Show>
      <Show when={props.navigation.tabMenuProps()}>
        {(menu: () => TabContextMenuProps) => <TabContextMenu {...menu()} />}
      </Show>
      <Show when={props.navigation.whichKeyProps()}>
        {(pending: () => WhichKeyProps) => <WhichKey {...pending()} />}
      </Show>
      <Show when={props.state.palette}>
        <CommandPaletteView
          commands={props.navigation.paletteCommands(props.paletteCommands)}
          onRun={(command: Command) => props.actions.runPalette(command)}
          onCancel={props.actions.cancelPalette}
        />
      </Show>
    </>
  );
}
