import type { Disposer } from "@zeta-agent/framework";
import { createTrackedDisposer } from "../disposer";
import { DEFAULT_PLUGIN_REALM } from "./registry";
import type { PluginContribution } from "./types";

type ByKind<K extends PluginContribution["kind"]> = Extract<PluginContribution, { kind: K }>;

export interface ContributionContext {
  readonly realm: symbol;
  readonly order: number;
  readonly priority?: number;
  readonly dependsOn?: readonly string[];
  readonly owner?: string;
  readonly generation: number;
  readonly replaceable: boolean;
  readonly required: boolean;
  readonly source: string | undefined;
  readonly digest?: string | undefined;
  readonly capabilities?: readonly string[] | undefined;
  readonly trusted: boolean;
}

export interface ContributionExecutors {
  tool(item: ByKind<"tool">, ctx: ContributionContext): Disposer;
  hook(item: ByKind<"hook">, ctx: ContributionContext): Disposer;
  section(item: ByKind<"section">, ctx: ContributionContext): Disposer;
  wrap(item: ByKind<"wrap">, ctx: ContributionContext): Disposer;
  task(item: ByKind<"task">, ctx: ContributionContext): Disposer;
  service(item: ByKind<"service">, ctx: ContributionContext): Disposer;
}

export interface AppliedContribution {
  readonly item: PluginContribution;
  readonly ctx: ContributionContext;
  readonly dispose: Disposer;
}

export interface ContributionHost {
  apply(item: PluginContribution, meta?: Partial<ContributionContext>): Disposer;
  applyAll(items: readonly PluginContribution[], meta?: Partial<ContributionContext>): readonly Disposer[];
  readonly applied: readonly AppliedContribution[];
  readonly generation: number;
  disposeAll(): void;
}

export interface ContributionHostOptions {
  readonly defaultRealm?: symbol;
  readonly generation?: () => number;
}

export function createContributionHost(
  executors: ContributionExecutors,
  options: ContributionHostOptions = {}
): ContributionHost {
  const defaultRealm = options.defaultRealm ?? DEFAULT_PLUGIN_REALM;
  const nextGeneration = options.generation ?? (() => 0);
  let applied: AppliedContribution[] = [];

  function apply(item: PluginContribution, meta: Partial<ContributionContext> = {}): Disposer {
    const ctx: ContributionContext = {
      realm: meta.realm ?? defaultRealm,
      order: meta.order ?? 100,
      ...(meta.priority === undefined ? {} : { priority: meta.priority }),
      ...(meta.dependsOn === undefined ? {} : { dependsOn: meta.dependsOn }),
      ...(meta.owner === undefined ? {} : { owner: meta.owner }),
      generation: meta.generation ?? nextGeneration(),
      replaceable: meta.replaceable ?? true,
      required: meta.required ?? false,
      source: meta.source,
      ...(meta.digest === undefined ? {} : { digest: meta.digest }),
      ...(meta.capabilities === undefined ? {} : { capabilities: meta.capabilities }),
      trusted: meta.trusted ?? false,
    };
    let dispose: Disposer;
    switch (item.kind) {
      case "tool":
        dispose = executors.tool(item, ctx);
        break;
      case "hook":
        dispose = executors.hook(item, ctx);
        break;
      case "section":
        dispose = executors.section(item, ctx);
        break;
      case "wrap":
        dispose = executors.wrap(item, ctx);
        break;
      case "task":
        dispose = executors.task(item, ctx);
        break;
      case "service":
        dispose = executors.service(item, ctx);
        break;
    }
    const record: AppliedContribution = { item, ctx, dispose };
    applied.push(record);
    return createTrackedDisposer(applied, record, dispose);
  }

  return {
    apply,
    applyAll(items, meta) {
      return items.map((item) => apply(item, meta));
    },
    get applied() {
      return [...applied];
    },
    get generation() {
      return nextGeneration();
    },
    disposeAll() {
      for (const record of [...applied].reverse()) record.dispose();
      applied = [];
    },
  };
}
