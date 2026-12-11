import { createContext, createSignal, onCleanup, useContext, type Accessor, type ParentProps } from "solid-js";
import {
  createThemeRegistry,
  type ColorToken,
  type ThemeName,
  type ThemeRegistry,
} from "./theme";
import { createDebouncedThemeReloader, type TerminalPaletteInput } from "./theme-generator";

interface ThemeView {
  readonly color: (token: ColorToken) => string;
  readonly name: Accessor<string>;
  readonly setActive: (name: string) => void;
  readonly applyTerminalPalette: (input: TerminalPaletteInput) => void;
}

const ThemeContext = createContext<ThemeView>();

interface ThemeProviderProps extends ParentProps {
  readonly initial?: ThemeName;
}

export function ThemeProvider(props: ThemeProviderProps) {
  const registry = createThemeRegistry();
  const [name, setName] = createSignal<string>(props.initial ?? "dark");
  registry.setActive(props.initial ?? "dark");
  const off = registry.subscribe(() => setName(registry.active()));
  const reloader = createDebouncedThemeReloader(() => registry.setSystemPalette(pendingPalette ?? DEFAULT_PALETTE));
  let pendingPalette: TerminalPaletteInput | undefined;
  onCleanup(() => {
    off();
    reloader.dispose();
  });
  const view: ThemeView = {
    color: (token) => {
      name();
      return registry.activeTheme().color(token);
    },
    name,
    setActive: (next) => registry.setActive(next),
    applyTerminalPalette: (input) => {
      pendingPalette = input;
      reloader.notify();
    },
  };
  return <ThemeContext.Provider value={view}>{props.children}</ThemeContext.Provider>;
}

const DEFAULT_PALETTE: TerminalPaletteInput = {
  foreground: "#c9d1d9",
  background: "#0d1117",
  ansi: [],
};

export function useTheme(): ThemeView {
  const view = useContext(ThemeContext);
  if (view !== undefined) return view;
  const fallback = createThemeRegistry();
  return {
    color: (token) => fallback.theme("dark").color(token),
    name: () => "dark",
    setActive: () => {},
    applyTerminalPalette: () => {},
  };
}

export type { ThemeRegistry };
