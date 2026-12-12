/**
 * 运行时本地斜杠命令宿主：把词表动作映射到运行时状态、选择器与转录动作。
 *
 * 依赖按「数据 / 动作 / 设置器」分组，runtime-app 只负责接线。
 */
import { dispatchTranscriptAction, type TranscriptActionsHandle } from "./transcript-commands";
import { createDraftController } from "./draft-store";
import type { LocalSlashHost } from "./runtime-local-commands";
import type { NavigationController } from "./navigation-controller";
import type { SelectorKind } from "./components/selector-overlay";
import type { ZetaAppProps } from "./runtime-ui";
import type { RuntimeMessage, TuiThemeName } from "./runtime-types";

interface RuntimeLocalHostOptions {
  readonly props: ZetaAppProps;
  readonly notify: (text: string) => void;
  readonly drafts: ReturnType<typeof createDraftController>;
  readonly navigation: NavigationController;
  readonly theme: { setActive(name: TuiThemeName): void };
  readonly transcriptActions: () => TranscriptActionsHandle | undefined;
  readonly set: {
    readonly lines: (next: readonly RuntimeMessage[]) => void;
    readonly resetKey: (updater: (value: number) => number) => void;
    readonly sessionEpoch: (updater: (value: number) => number) => void;
    readonly themeName: (name: TuiThemeName) => void;
    readonly selector: (kind: SelectorKind | undefined) => void;
    readonly info: (view: "status" | "debug" | "usage" | undefined) => void;
    readonly help: (open: boolean) => void;
    readonly activeModel: (model: string) => void;
    readonly pickedModel: (model: string) => void;
  };
}

export function createRuntimeLocalHost(options: RuntimeLocalHostOptions): LocalSlashHost {
  const { props, set } = options;
  return {
    notify: options.notify,
    openHelp: () => set.help(true),
    clearSession: () => {
      set.lines([]);
      set.resetKey((value) => value + 1);
    },
    newSession: () => {
      set.lines([]);
      set.resetKey((value) => value + 1);
      set.sessionEpoch((value) => value + 1);
      if (props.onNewSession !== undefined) void props.onNewSession();
      options.notify("✓ New session started");
    },
    exit: () => props.onExit(),
    setTheme: (name) => {
      set.themeName(name);
      options.theme.setActive(name);
    },
    openThemeSelector: () => set.selector("theme"),
    openModelSelector: () => set.selector("model"),
    renameSession: (title) => {
      const trimmed = title.trim();
      // 空标题由标签存储自动生成（B-09），不在这里提前拒绝。
      if (!options.navigation.renameTab(trimmed)) { options.notify("没有可重命名的会话"); return; }
      options.notify(trimmed.length === 0 ? "已自动生成标题" : `已重命名：${trimmed}`);
    },
    setModel: (model) => {
      set.activeModel(model);
      set.pickedModel(model);
      props.onModelChange?.(model);
    },
    knownModels: () => {
      const known = (props.modelList ?? []).map((option) => option.value);
      return known.length > 0 ? known : (props.models ?? []);
    },
    openSettings: () => set.selector("settings"),
    openConnect: () => set.selector("connect"),
    openStatus: () => set.info("status"),
    openDebug: () => set.info("debug"),
    openSessions: () => set.selector("sessions"),
    openUsage: () => set.info("usage"),
    openSkills: () => {
      if ((props.resources?.skills ?? []).length === 0) return false;
      set.selector("skills");
      return true;
    },
    stashCurrent: () => options.drafts.stashCurrent(),
    popStash: () => options.drafts.popStash(),
    openStashList: () => options.drafts.openStashList(),
    openQueue: () => options.drafts.openQueue(),
    dropFirstQueued: () => options.drafts.dropFirstQueued(),
    runTranscript: (action, unavailable) => {
      if (dispatchTranscriptAction(action, options.transcriptActions())) return true;
      options.notify(unavailable);
      return true;
    },
    openTerminal: () => options.navigation.runPaletteCommand({ id: "panel.terminal", title: "打开终端" }),
  };
}
