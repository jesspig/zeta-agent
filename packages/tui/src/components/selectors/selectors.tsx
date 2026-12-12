/**
 * 选择器族：统一列表对话框之上的轻量派生选择器。
 *
 * 每个选择器只声明标题与选项来源，交互（搜索、导航、动作、空态）
 * 全部来自 ListDialog，保证行为一致。
 */
import { ListDialog, type ListAction, type ListOption } from "./list-dialog";

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

export interface SelectDialogProps {
  readonly title: string;
  readonly options: readonly SelectOption[];
  readonly onSelect: (option: SelectOption) => void;
  readonly onCancel: () => void;
  readonly width?: number;
  readonly placeholder?: string;
  readonly current?: string;
  readonly emptyText?: string;
  readonly actions?: readonly ListAction[];
}

export function toListOptions(options: readonly SelectOption[]): readonly ListOption[] {
  return options.map((option) => ({
    value: option.value,
    title: option.label,
    ...(option.description !== undefined ? { description: option.description } : {}),
  }));
}

export function fromListOption(option: ListOption): SelectOption {
  return {
    value: option.value,
    label: option.title,
    ...(option.description !== undefined ? { description: option.description } : {}),
  };
}

export function SelectDialog(props: SelectDialogProps) {
  return (
    <ListDialog
      title={props.title}
      options={toListOptions(props.options)}
      onSelect={(option) => props.onSelect(fromListOption(option))}
      onCancel={props.onCancel}
      width={props.width}
      placeholder={props.placeholder}
      current={props.current}
      emptyText={props.emptyText}
      actions={props.actions}
    />
  );
}

export interface DerivedSelectorProps extends Omit<SelectDialogProps, "title"> {
  readonly title?: string;
}

function createDerived(title: string) {
  return (props: DerivedSelectorProps) => (
    <SelectDialog
      title={props.title ?? title}
      options={props.options}
      onSelect={props.onSelect}
      onCancel={props.onCancel}
      width={props.width}
      placeholder={props.placeholder}
      current={props.current}
      emptyText={props.emptyText}
      actions={props.actions}
    />
  );
}

export const ModelSelector = createDerived("选择模型");
export const SettingsSelector = createDerived("设置");
export const ThinkingSelector = createDerived("思考模式");
export const ScopedModelsSelector = createDerived("作用域模型");
export const TreeSelector = createDerived("选择节点");
export const SessionSelector = createDerived("会话");
export const ThemeSelector = createDerived("主题");
export const LoginDialog = createDerived("登录");
export const TrustSelector = createDerived("信任");
export const ExtensionSelector = createDerived("扩展");
export const ConfigSelector = createDerived("配置");
