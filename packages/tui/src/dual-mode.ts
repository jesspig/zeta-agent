export type ScreenMode = "alternate-screen" | "main-screen" | "split-footer";

interface DualModeConfig {
  readonly screenMode: ScreenMode;
  readonly preservesScrollback: boolean;
}

export function resolveDualMode(mode: "regular" | "fullscreen" | undefined): DualModeConfig {
  if (mode === "regular") {
    return { screenMode: "main-screen", preservesScrollback: true };
  }
  if (mode === "fullscreen") {
    return { screenMode: "alternate-screen", preservesScrollback: false };
  }
  return { screenMode: "alternate-screen", preservesScrollback: false };
}
