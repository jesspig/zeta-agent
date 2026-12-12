import { createNavigationController, type NavigationController } from "./navigation-controller";
import type { SelectorKind } from "./components/selector-overlay";
import type { SubmitMode } from "./components/editor";

/** 运行时导航控制器的装配输入：只传宿主能力，映射细节留在本模块。 */
interface RuntimeNavigationInput {
  readonly dimensions: () => { readonly width: number; readonly height: number };
  readonly isHome: () => boolean;
  readonly sessionEpoch: () => number;
  readonly cwd: () => string | undefined;
  readonly connectionOpen: () => boolean;
  readonly exitEnabled: () => boolean;
  readonly submit: (text: string, mode?: SubmitMode) => boolean | void | Promise<boolean | void>;
  readonly setSelectorOpen: (kind: SelectorKind | undefined) => void;
  readonly setHelpOpen: (open: boolean) => void;
  readonly setRoute: (route: "home" | "session") => void;
  readonly togglePalette: () => void;
  readonly onExit: () => void;
}

export function createRuntimeNavigation(input: RuntimeNavigationInput): NavigationController {
  return createNavigationController({
    width: () => input.dimensions().width,
    height: () => input.dimensions().height,
    isHome: input.isHome,
    sessionKey: () => `session-${input.sessionEpoch()}`,
    sessionTitle: () => `会话 ${input.sessionEpoch() + 1}`,
    cwd: input.cwd,
    connectionOpen: input.connectionOpen,
    exitEnabled: input.exitEnabled,
    onExit: input.onExit,
    onNewSession: () => { void input.submit("/new"); },
    onOpenModel: () => input.setSelectorOpen("model"),
    onOpenTheme: () => input.setSelectorOpen("theme"),
    onOpenHelp: () => input.setHelpOpen(true),
    onOpenPalette: input.togglePalette,
    onHome: () => input.setRoute("home"),
    onSession: () => input.setRoute("session"),
    copyText: (text) => { process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`); },
  });
}
