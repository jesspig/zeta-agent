/**
 * 选择器选项动作：从选择器种类与选项值决定运行时副作用。
 */
import { createDraftController, type DraftSnapshot } from "./draft-store";
import type { NavigationController } from "./navigation-controller";
import type { SelectorKind } from "./components/selector-overlay";
import type { TuiThemeName } from "./runtime-types";

interface SelectorActionDeps {
  readonly kind: SelectorKind;
  readonly value: string;
  readonly drafts: ReturnType<typeof createDraftController>;
  readonly navigation: NavigationController;
  readonly editorText: () => string;
  readonly draftKey: () => string;
  readonly restoreDraft: (snapshot: DraftSnapshot) => void;
  readonly theme: { setActive(name: TuiThemeName): void };
  readonly setThemeName: (name: TuiThemeName) => void;
  readonly setActiveModel: (model: string) => void;
  readonly setPickedModel: (model: string) => void;
  readonly onModelChange?: (model: string) => void;
  readonly connect: () => void;
}

export function runSelectorOption(deps: SelectorActionDeps): void {
  if (deps.kind === "stash" || deps.kind === "queue") {
    deps.drafts.handleDialogSelect(deps.kind, deps.value);
    return;
  }
  if (deps.kind === "sessions") {
    deps.navigation.tabBarProps().onActivate?.(deps.value);
    return;
  }
  if (deps.kind === "skills") {
    // 选择器打开时编辑器已卸载：把技能提及写进待恢复草稿，由重挂载时应用。
    const snapshot = deps.drafts.store.load(deps.draftKey());
    const current = snapshot?.text ?? deps.editorText();
    const next = (current.length === 0 || current.endsWith(" ") ? current : current + " ") + "@" + deps.value + " ";
    deps.restoreDraft({ text: next, attachments: snapshot?.attachments ?? [] });
    return;
  }
  if (deps.value === "__connect__") {
    deps.connect();
    return;
  }
  if (deps.kind === "theme") {
    const next = deps.value as TuiThemeName;
    deps.setThemeName(next);
    deps.theme.setActive(next);
    return;
  }
  if (deps.kind === "model") {
    deps.setActiveModel(deps.value);
    deps.setPickedModel(deps.value);
    deps.onModelChange?.(deps.value);
  }
}