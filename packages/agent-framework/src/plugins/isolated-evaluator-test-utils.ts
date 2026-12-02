import type { EvalChild, IsolatedPlugin } from "./isolated-evaluator";

const KEYS = [
  "__T13_TOPLEVEL",
  "__T13_PROCESS",
  "__T13_REQUIRE",
  "__T13_FETCH",
  "__T13_FILE",
  "__T13_ESCAPE",
  "__T13_HOSTPROC",
  "__T13_INSTALL_HOST",
  "__T13_HOOK_HOST",
];

function clearHostMarkers(): void {
  for (const key of KEYS) delete (globalThis as Record<string, unknown>)[key];
}

function handlerId(plugin: IsolatedPlugin, kind: string): string {
  const record = plugin.report.capabilities.find((item) => item.kind === kind && item.handlerId !== undefined);
  if (record?.handlerId === undefined) throw new Error(`missing handler for ${kind}`);
  return record.handlerId;
}

async function close(plugin: IsolatedPlugin | undefined): Promise<void> {
  if (plugin !== undefined && !plugin.closed) await plugin.terminate();
}

function completedEvalChild(digest: string): EvalChild {
  return {
    stdin: { write(_data: string) {}, end() {} },
    stdout: (async function* () {
      yield JSON.stringify({
        t: "result",
        ok: true,
        contributions: [],
        installRegistered: false,
        handlerIds: [],
        digest,
      }) + String.fromCharCode(10);
    })(),
    stderr: null,
    exited: Promise.resolve(0),
    kill() {},
  };
}

export { KEYS, clearHostMarkers, handlerId, close, completedEvalChild };
