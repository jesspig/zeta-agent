import { ConnectDialog } from "./connect-dialog";
import { ModelPicker } from "./model-picker";
import { SelectDialog, SettingsSelector, ThemeSelector, type SelectOption } from "./selectors/selectors";
import type { RuntimeModelOption } from "../runtime-types";

export type SelectorKind = "model" | "theme" | "settings" | "connect" | "stash" | "queue";

export const SELECTOR_TITLES: Readonly<Record<SelectorKind, string>> = {
  model: "选择模型",
  theme: "主题",
  settings: "设置",
  connect: "连接 API",
  stash: "暂存草稿",
  queue: "排队提示词",
};

/** 按 kind 构建候选列表：模型优先用带元数据的列表，其次用纯 id 列表，两者皆无时由界面层给连接引导项。 */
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
  /** 纯 id 模型列表（无元数据时供通用选择列表回退）。 */
  readonly modelIds?: readonly string[];
  /** stash/queue 类动态列表的候选（由宿主按当前快照计算）。 */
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

/** 选择器浮层：按 kind 分发到连接框、模型选择器或通用选择列表，壳形态由各组件的 DialogShell 提供。 */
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
    props.kind === "stash" || props.kind === "queue"
      ? (props.customOptions ?? [])
      : built.length > 0
        ? built
        : [{ value: "default", label: "默认" }];
  const shared = { options, onSelect: props.onSelectOption, onCancel: props.onCancel };
  if (props.kind === "theme") return <ThemeSelector {...shared} title={props.titles.theme} />;
  if (props.kind === "stash") return <SelectDialog {...shared} title={props.titles.stash} />;
  if (props.kind === "queue") return <SelectDialog {...shared} title={props.titles.queue} />;
  return <SettingsSelector {...shared} title={props.titles.settings} />;
}
