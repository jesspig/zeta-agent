import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import {
  evaluatePluginSource,
  translateIsolatedContributions,
  type InvocationGate,
  type IsolatedPlugin,
} from "@zeta-agent/agent-framework";
import { compatDigest, wrapCompatSource } from "./isolated-compat";
import {
  createHmrController,
  defineComponent,
  type BuildArtifact,
  type Context,
  type ContextFiber,
  type FileSignature,
  type HmrController,
  type HmrResult,
  type HmrState,
  type HmrUnit,
  type SkipReason,
  type UnitInstance,
} from "@zeta-agent/framework";

export interface HotReloadUnit extends HmrUnit {
  readonly config?: unknown;
  readonly critical?: boolean;
}

export interface PluginHotReloaderOptions<THandle = unknown> {
  readonly ctx: Context;
  readonly root?: string;
  readonly parent?: ContextFiber;
  readonly units?: readonly HotReloadUnit[];
  readonly readFile?: (path: string) => string | Uint8Array | undefined;
  readonly build?: (unit: HmrUnit, version: number, digest: string) => BuildArtifact | Promise<BuildArtifact>;
  readonly trustReview?: (artifact: BuildArtifact) => boolean;
  readonly invocationGate?: InvocationGate;
  readonly evaluate?: (artifact: BuildArtifact) => UnitInstance | Promise<UnitInstance>;
  readonly classify?: (unit: HmrUnit, changed: readonly string[]) => SkipReason | undefined;
  readonly critical?: readonly string[];
  readonly shadowApply?: (unit: HmrUnit, instance: UnitInstance) => void | Promise<void>;
  readonly compensate?: (unit: HmrUnit, previous: HmrState | undefined) => void | Promise<void>;
  readonly effect?: (unit: HotReloadUnit, value: unknown) => (() => void) | void;
  readonly onApply?: (unit: HotReloadUnit, instance: UnitInstance) => void;
  readonly applyPlugin?: (
    unit: HotReloadUnit,
    instance: UnitInstance,
    previous: THandle | undefined
  ) => THandle | undefined | Promise<THandle | undefined>;
  readonly revertPlugin?: (unit: HotReloadUnit, applied: THandle) => void | Promise<void>;
  readonly discardPlugin?: (handle: THandle) => void | Promise<void>;
  readonly auto?: boolean;
  readonly debounceMs?: number;
}

export interface PluginHotReloader<THandle = unknown> {
  readonly controller: HmrController;
  readonly compensationLog: readonly { readonly id: string; readonly generation: number }[];
  install(units: readonly HotReloadUnit[]): Promise<readonly string[]>;
  markDirty(files: readonly string[]): void;
  markDirtySigned(signatures: readonly FileSignature[]): void;
  flush(): Promise<HmrResult>;
  ready(): Promise<void>;
  failed(): readonly string[];
  revisionOf(id: string): number;
  fiberOf(id: string): ContextFiber | undefined;
  valueOf(id: string): unknown;
  close(): Promise<void>;
}

interface InstalledHandle<THandle> {
  readonly unit: HotReloadUnit;
  readonly fiber: ContextFiber;
  readonly slot: { current: unknown };
  plugin?: THandle;
  pending?: {
    readonly handle: THandle | undefined;
    readonly previous: THandle | undefined;
    revert: boolean;
  };
}

const SOURCE_EXTENSIONS = /\.(ts|tsx|js|mjs|cjs)$/;

export function discoverHotReloadUnits(dirs: readonly string[]): readonly HotReloadUnit[] {
  const found = new Map<string, HotReloadUnit>();
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !SOURCE_EXTENSIONS.test(entry.name)) continue;
      if (/\.(spec|test)\./.test(entry.name) || entry.name.endsWith(".test-d.ts")) continue;
      const path = join(dir, entry.name);
      const id = relative(dir, path).split(sep).join("/");
      if (!found.has(id)) found.set(id, { id, entry: path });
    }
  }
  return [...found.values()].sort((left, right) => left.id.localeCompare(right.id));
}

export async function buildWithBun(
  unit: HmrUnit,
  version: number,
  digest: string
): Promise<BuildArtifact> {
  const built = await Bun.build({
    entrypoints: [unit.entry],
    format: "cjs",
    target: "bun",
  });
  if (!built.success) {
    throw new Error(`BUILD_FAILED: ${built.logs.map((log) => String(log)).join("; ")}`);
  }
  const output = built.outputs[0];
  if (output === undefined) throw new Error("BUILD_FAILED: no output");
  const code = await output.text();
  return {
    id: `hmr:${unit.id}:${digest}:${version}`,
    digest,
    version,
    code,
  };
}

export interface IsolatedUnitInstance extends UnitInstance {
  readonly plugin: IsolatedPlugin;
}

export async function evaluateWithBun(
  artifact: BuildArtifact,
  options: { trusted?: boolean; invocationGate?: InvocationGate } = {}
): Promise<IsolatedUnitInstance> {
  if (artifact.code === undefined) throw new Error("EVALUATE_FAILED: artifact has no code");
  const source = wrapCompatSource(artifact.code, artifact.id);
  const digest = compatDigest(source);
  const isolated = await evaluatePluginSource(
    {
      kind: "PluginSource",
      name: artifact.id,
      source,
      digest,
      trusted: options.trusted ?? false,
      origin: `hmr:${artifact.id}`,
    },
    {
      allowUntrustedEvaluation: false,
      ...(options.invocationGate === undefined ? {} : { invocationGate: options.invocationGate }),
    },
  );
  const service = isolated.contributions.find(
    (item) => item.kind === "service" && item.name === "default"
  ) as { value?: unknown } | undefined;
  const wrapped = service?.value as { default?: unknown } | undefined;
  const data =
    wrapped !== null && typeof wrapped === "object" && "default" in wrapped
      ? wrapped.default
      : undefined;
  return { artifact: artifact.id, value: data === undefined ? isolated : data, plugin: isolated };
}

export function isolatedPluginContribution(instance: IsolatedUnitInstance, fallbackName: string): {
  kind: "AgentPlugin";
  name: string;
  contributions: ReturnType<typeof translateIsolatedContributions>;
  install: () => () => void;
  source: string | undefined;
  digest: string;
  trusted: boolean | undefined;
} {
  return {
    kind: "AgentPlugin",
    name: instance.plugin.name ?? fallbackName,
    contributions: translateIsolatedContributions(instance.plugin),
    install: () => () => {},
    source: instance.plugin.source,
    digest: instance.plugin.digest,
    trusted: instance.plugin.trusted,
  };
}

function defaultReadFile(path: string): string | Uint8Array | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

export function createPluginHotReloader<THandle = unknown>(
  options: PluginHotReloaderOptions<THandle>
): PluginHotReloader<THandle> {
  const handles = new Map<string, InstalledHandle<THandle>>();
  const compensationLog: Array<{ id: string; generation: number }> = [];
  let closed = false;
  const root =
    options.root ??
    (options.units?.[0] === undefined ? process.cwd() : dirname(options.units[0].entry));
  const livePlugins: IsolatedPlugin[] = [];
  const baseEvaluate =
    options.evaluate ??
    ((artifact: BuildArtifact) =>
      evaluateWithBun(artifact, {
        trusted: options.trustReview?.(artifact) ?? false,
        ...(options.invocationGate === undefined ? {} : { invocationGate: options.invocationGate }),
      }));
  const controller = createHmrController({
    root,
    units: options.units ?? [],
    readFile: options.readFile ?? defaultReadFile,
    build: options.build ?? buildWithBun,
    evaluate: async (artifact: BuildArtifact) => {
      const instance = await baseEvaluate(artifact);
      const plugin = (instance as { plugin?: IsolatedPlugin }).plugin;
      if (plugin !== undefined && typeof plugin.terminate === "function") {
        livePlugins.push(plugin);
      }
      return instance;
    },
    classify: options.classify,
    critical: options.critical,
    ...(options.shadowApply === undefined ? {} : { shadowApply: options.shadowApply }),
    compensate: (unit, previous) => {
      const handle = handles.get(unit.id);
      if (handle !== undefined) {
        if (handle.pending !== undefined) handle.pending.revert = true;
        if (previous !== undefined) handle.slot.current = previous.instance.value;
        void handle.fiber.update();
      }
      compensationLog.push({ id: unit.id, generation: previous?.revision ?? 0 });
      options.compensate?.(unit as HotReloadUnit, previous);
    },
    apply: async (unit, instance) => {
      const handle = handles.get(unit.id);
      if (handle === undefined) throw new Error(`HMR_UNIT_NOT_INSTALLED: ${unit.id}`);
      let applied: THandle | undefined;
      if (options.applyPlugin !== undefined) {
        applied = await options.applyPlugin(unit, instance, handle.plugin);
        if (applied !== undefined) {
          handle.pending = { handle: applied, previous: handle.plugin, revert: false };
        }
      }
      handle.slot.current = instance.value;
      options.onApply?.(unit as HotReloadUnit, instance);
      await handle.fiber.update();
    },
    auto: options.auto,
    debounceMs: options.debounceMs,
  });

  async function finalizePending(result: HmrResult): Promise<void> {
    const settled = new Set(result.settled);
    for (const handle of handles.values()) {
      const pending = handle.pending;
      if (pending === undefined) continue;
      handle.pending = undefined;
      if (pending.handle === undefined) continue;
      if (!pending.revert && settled.has(handle.unit.id)) {
        handle.plugin = pending.handle;
        continue;
      }
      handle.plugin = pending.previous;
      if (options.revertPlugin !== undefined && pending.previous !== undefined) {
        await options.revertPlugin(handle.unit, pending.handle);
      } else if (options.discardPlugin !== undefined) {
        await options.discardPlugin(pending.handle);
      }
    }
  }

  return {
    controller,
    get compensationLog() {
      return [...compensationLog];
    },
    async install(units) {
      const ids: string[] = [];
      const initialEntries: string[] = [];
      for (const unit of units) {
        if (handles.has(unit.id)) {
          ids.push(unit.id);
          continue;
        }
        const slot: { current: unknown } = { current: undefined };
        const component = defineComponent({
          name: `hmr:${unit.id}`,
          apply: () => {
            const dispose = slot.current === undefined ? undefined : options.effect?.(unit, slot.current);
            return dispose ?? (() => {});
          },
        });
        const fiber = options.ctx.use(component, unit.config);
        handles.set(unit.id, { unit, fiber, slot });
        ids.push(unit.id);
        if (controller.stateOf(unit.id) === undefined) initialEntries.push(unit.entry);
      }
      if (initialEntries.length > 0) {
        controller.markDirty(initialEntries);
        await finalizePending(await controller.flush());
      }
      await Promise.all(ids.map((id) => handles.get(id)!.fiber.ready));
      return ids;
    },
    markDirty: (files) => controller.markDirty(files),
    markDirtySigned: (signatures) => controller.markDirtySigned(signatures),
    async flush() {
      const result = await controller.flush();
      await finalizePending(result);
      return result;
    },
    ready: () => controller.ready(),
    failed: () => controller.failed(),
    revisionOf: (id) => controller.revisionOf(id),
    fiberOf: (id) => handles.get(id)?.fiber,
    valueOf: (id) => handles.get(id)?.slot.current ?? controller.stateOf(id)?.instance.value,
    async close() {
      if (closed) return;
      closed = true;
      await controller.ready();
      controller.close();
      for (const handle of handles.values()) handle.fiber.remove();
      handles.clear();
      await Promise.allSettled(livePlugins.splice(0).map((plugin) => plugin.terminate()));
    },
  };
}
