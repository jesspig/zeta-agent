import type {
  AgentEvent,
  AgentPlugin,
  AgentPluginApi,
  PluginMetadata,
  PluginStatus,
} from "@zeta-agent/agent-framework";
import type { Disposer, ExtensionReview } from "@zeta-agent/framework";

export type {
  AgentPlugin,
  AgentPluginManager,
  HookChain,
  CompatExtensionApi,
  DurableExtensionSpec,
  PluginContribution,
  PluginTool,
} from "@zeta-agent/agent-framework";
export { defineCompatExtension, defineDurableExtension } from "@zeta-agent/agent-framework";

export interface WrapRegistrationOptions extends PluginMetadata {
  readonly handler?: (event: AgentEvent, signal?: AbortSignal) => void | Promise<void>;
}

export interface TaskRegistrationOptions extends PluginMetadata {
  readonly handler?: () => void | Promise<void>;
}

export interface ContributionSnapshot {
  readonly name: string;
  readonly text: string | undefined;
  readonly value: unknown;
  readonly order: number;
  readonly realm: symbol;
  readonly replaceable: boolean;
  readonly required: boolean;
  readonly generation: number;
}

export interface PluginInstallation {
  readonly plugin: AgentPlugin;
  readonly generation: number;
  readonly dispose: Disposer;
  readonly realm: symbol;
  readonly review: ExtensionReview;
  status: PluginStatus;
}

export interface PluginReviewRecord {
  readonly plugin: AgentPlugin;
  readonly review: ExtensionReview;
}

export interface PluginApiSurface extends AgentPluginApi {
  disposeAll(): void;
  trackDisposer(dispose: () => void): Disposer;
  declareEmissionTools(names: readonly string[]): Disposer;
  addSection(text: string, options?: PluginMetadata): Disposer;
  addWrap(name: string, options?: WrapRegistrationOptions): Disposer;
  addTask(name: string, options?: TaskRegistrationOptions): Disposer;
  addService(name: string, value?: unknown, options?: PluginMetadata): Disposer;
}

export interface HotPluginGeneration {
  readonly id: string;
  readonly generation: number;
  readonly plugin: AgentPlugin;
  readonly superseded: AgentPlugin | undefined;
  readonly status: "ACTIVE" | "RETIRING" | "DISPOSED";
  readonly inFlight: number;
  readonly disposeCount: number;
  dispose(): void;
}
