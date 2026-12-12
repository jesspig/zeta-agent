import { ConnectDialog } from "./connect-dialog";
import { ModelPicker } from "./model-picker";
import { SelectDialog, SettingsSelector, ThemeSelector, type SelectOption } from "./selectors/selectors";
import type { RuntimeModelOption } from "../runtime-types";

export type SelectorKind = "model" | "theme" | "settings" | "connect" | "stash" | "queue" | "sessions" | "skills";

export const SELECTOR_TITLES: Readonly<Record<SelectorKind, string>> = {
  model: "选择模型",
  theme: "主题",
  settings: "设置",
  connect: "连接 API",
  stash: "暂存草稿",
  queue: "排队提示词",
  sessions: "会话列表",
  skills: "技能",
};

function buildSelectorOptions(
  kind: SelectorKind,
  modelList: readonly RuntimeModelOption[] | undefined,
  modelIds: readonly string[] | undefined,
): readonly SelectOption[] {
  if (kind === "stash" || kind === "queue") return [];
  if (kind === "theme") {
    return [
      { value: "system", label: "system" },
      { value: "dark", label: "dark" },
      { value: "light", label: "light" },
    ];
  }
  if (kind === "settings") {
    return [
      { value: "editor", label: "编辑器" },
      { value: "keymap", label: "快捷键" },
    ];
  }
  if (kind === "connect") return [];
  if (modelList !== undefined && modelList.length > 0) {
    return modelList.map((option) => ({
      value: option.value,
      label: option.label ?? option.value,
      ...(option.description !== undefined ? { description: option.description } : {}),
    }));
  }
  return (modelIds ?? []).map((id) => ({ value: id, label: id }));
}

interface SelectorOverlayProps {
  readonly kind: SelectorKind;
  readonly titles: Readonly<Record<SelectorKind, string>>;
  readonly modelIds?: readonly string[];
  readonly customOptions?: readonly SelectOption[];
  readonly modelOptions: readonly RuntimeModelOption[];
  readonly currentModel: string | undefined;
  readonly effort: string | undefined;
  readonly connection: { readonly url?: string; readonly key?: string } | undefined;
  readonly onSelectOption: (option: SelectOption) => void;
  readonly onSelectModel: (value: string) => void;
  readonly onEffort: (next: string) => void;
  readonly onConnectSubmit: (url: string, key: string) => void;
  readonly onOpenConnect: () => void;
  readonly onCancel: () => void;
}

export function SelectorOverlay(props: SelectorOverlayProps) {
  if (props.kind === "connect") {
    return (
      <ConnectDialog
        initialUrl={props.connection?.url}
        initialKey={props.connection?.key}
        onSubmit={props.onConnectSubmit}
        onCancel={props.onCancel}
      />
    );
  }
  if (props.kind === "model") {
    if (props.modelOptions.length === 0) {
      return (
        <SelectDialog
          title="选择模型"
          options={[{ value: "__connect__", label: "未配置 API — 请用 /connect 连接" }]}
          onSelect={() => props.onOpenConnect()}
          onCancel={props.onCancel}
        />
      );
    }
    return (
      <ModelPicker
        models={props.modelOptions}
        current={props.currentModel}
        effort={props.effort}
        onSelect={props.onSelectModel}
        onEffort={props.onEffort}
        onCancel={props.onCancel}
      />
    );
  }
  const built = buildSelectorOptions(props.kind, props.modelOptions, props.modelIds);
  const options =
    props.kind === "stash" || props.kind === "queue" || props.kind === "sessions" || props.kind === "skills"
      ? (props.customOptions ?? [])
      : built.length > 0
        ? built
        : [{ value: "default", label: "默认" }];
  const shared = { options, onSelect: props.onSelectOption, onCancel: props.onCancel };
  if (props.kind === "theme") return <ThemeSelector {...shared} title={props.titles.theme} />;
  if (props.kind === "stash") return <SelectDialog {...shared} title={props.titles.stash} />;
  if (props.kind === "queue") return <SelectDialog {...shared} title={props.titles.queue} />;
  if (props.kind === "sessions") return <SelectDialog {...shared} title={props.titles.sessions} />;
  if (props.kind === "skills") return <SelectDialog {...shared} title={props.titles.skills} />;
  return <SettingsSelector {...shared} title={props.titles.settings} />;
}
