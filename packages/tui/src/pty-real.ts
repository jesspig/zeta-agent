import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";


const ALTERNATE_ENTER = "\x1b[?1049h";
const ALTERNATE_EXIT = "\x1b[?1049l";
const BRACKETED_PASTE_ON = "\x1b[?2004h";
const MOUSE_TRACKING_ON = "\x1b[?1000h";
const EXIT_KEY = "\x04";

const WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

type PtyScenario = "normal" | "resize" | "abnormal";

const PTY_SCENARIOS: readonly PtyScenario[] = Object.freeze([
  "normal",
  "resize",
  "abnormal",
]);

export interface PtyScenarioResult {
  readonly scenario: PtyScenario;
  readonly exitCode: number | null;
  readonly raw: string;
  readonly platform: string;
  readonly enteredAlternate: boolean;
  readonly restoredAlternate: boolean;
  readonly rawModeMarkers: boolean;
  readonly resizeSequence: boolean;
  readonly abnormalFixture: boolean;
  readonly postExitResizeSequence: boolean;
}

interface PtyScenarioOptions {
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

interface TerminalLike {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

interface SpawnLike {
  readonly exited: Promise<number | null>;
  readonly terminal?: TerminalLike;
  kill(): void;
}

type SpawnFn = (
  cmd: string[],
  options: {
    readonly cwd: string;
    readonly env: Record<string, string | undefined>;
    readonly terminal: {
      readonly cols: number;
      readonly rows: number;
      data(terminal: TerminalLike, data: Uint8Array): void;
    };
  },
) => SpawnLike;

function commandsFor(scenario: PtyScenario): string[] {
  if (scenario === "abnormal") {
    return [
      process.execPath,
      "--preload",
      "@opentui/solid/preload",
      "packages/tui/src/__fixtures__/abnormal-exit-app.tsx",
    ];
  }
  return [process.execPath, "apps/zeta-cli/src/index.ts"];
}

export async function runPtyScenario(
  scenario: PtyScenario,
  options: PtyScenarioOptions = {},
): Promise<PtyScenarioResult> {
  if (!PTY_SCENARIOS.includes(scenario)) throw new Error(`UNKNOWN_PTY_SCENARIO: ${scenario}`);
  const cwd = options.cwd ?? WORKSPACE_ROOT;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const spawn = (Bun as unknown as { spawn: SpawnFn }).spawn;
  let raw = "";
  let proc: SpawnLike | undefined;
  let entered = false;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  let resizeWaitTimer: ReturnType<typeof setInterval> | undefined;
  let rawLengthAtExit: number | undefined;
  const killTimer = setTimeout(() => {
    try {
      proc?.kill();
    } catch {
    }
  }, timeoutMs);

  try {
    proc = spawn(commandsFor(scenario), {
      cwd,
      env: {
        ...process.env,
        ZETA_BASE_URL: "",
        ZETA_API_KEY: "",
        ZETA_MODEL: "",
        ...options.env,
      },
      terminal: {
        cols: 100,
        rows: 30,
        data(_terminal, data) {
          raw += Buffer.from(data).toString("utf8");
          if (scenario === "abnormal" || entered || !raw.includes(ALTERNATE_ENTER)) return;
          entered = true;
          const sendExit = (): void => {
            try {
              proc?.terminal?.write(EXIT_KEY);
            } catch {
            }
          };
          if (scenario === "resize") {
            proc?.terminal?.resize(120, 40);
            resizeWaitTimer = setInterval(() => {
              if (!raw.includes("\x1b[8;40;120t")) return;
              if (resizeWaitTimer !== undefined) clearInterval(resizeWaitTimer);
              if (exitTimer !== undefined) clearTimeout(exitTimer);
              setTimeout(() => {
                rawLengthAtExit = raw.length;
                try {
                  proc?.terminal?.resize(140, 50);
                } catch {
                }
              }, 120);
              sendExit();
            }, 10);
            exitTimer = setTimeout(() => {
              if (resizeWaitTimer !== undefined) clearInterval(resizeWaitTimer);
              sendExit();
            }, 2000);
          } else {
            exitTimer = setTimeout(sendExit, 80);
          }
        },
      },
    });
    const exitCode = await proc.exited;
    const postExitTail = rawLengthAtExit === undefined ? "" : raw.slice(rawLengthAtExit);
    return {
      scenario,
      exitCode,
      raw,
      platform: process.platform,
      enteredAlternate: raw.includes(ALTERNATE_ENTER),
      restoredAlternate: raw.includes(ALTERNATE_EXIT),
      rawModeMarkers: raw.includes(BRACKETED_PASTE_ON) && raw.includes(MOUSE_TRACKING_ON),
      resizeSequence: raw.includes("\x1b[8;40;120t"),
      abnormalFixture: raw.includes("ABNORMAL_FIXTURE") || exitCode === 1,
      postExitResizeSequence: postExitTail.includes("\x1b[8;"),
    };
  } finally {
    if (exitTimer !== undefined) clearTimeout(exitTimer);
    if (resizeWaitTimer !== undefined) clearInterval(resizeWaitTimer);
    clearTimeout(killTimer);
    try {
      proc?.terminal?.close();
    } catch {
    }
  }
}

export function checkPtyResult(result: PtyScenarioResult): string[] {
  const failures: string[] = [];
  const expectedCode = result.scenario === "abnormal" ? 1 : 0;
  if (result.exitCode !== expectedCode) {
    failures.push(`exitCode=${result.exitCode}，期望 ${expectedCode}`);
  }
  if (!result.enteredAlternate) failures.push("未观测到真实备用屏进入序列");
  if (!result.restoredAlternate) failures.push("未观测到真实备用屏退出/复位序列");
  if (!result.rawModeMarkers) failures.push("未观测到 raw 模式启用标记（bracketed paste / mouse tracking）");
  if (result.scenario === "resize" && !result.resizeSequence) failures.push("未观测到 resize window-change 上报");
  if (result.scenario === "resize" && result.postExitResizeSequence) {
    failures.push("T-18 残留：exit 后二次 resize 仍写入 window-change 序列（SIGWINCH 监听未随 destroy 退订）");
  }
  if (result.scenario === "abnormal" && !result.abnormalFixture) failures.push("异常夹具未走异常退出路径");
  return failures;
}

export async function runAllPtyScenarios(
  options: PtyScenarioOptions = {},
): Promise<Array<PtyScenarioResult & { readonly failures: string[] }>> {
  const results: Array<PtyScenarioResult & { readonly failures: string[] }> = [];
  for (const scenario of PTY_SCENARIOS) {
    const result = await runPtyScenario(scenario, options);
    results.push({ ...result, failures: checkPtyResult(result) });
  }
  return results;
}
