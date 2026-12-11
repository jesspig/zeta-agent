import { createProviderBroker } from "../providers/broker";
import type { AgentContext } from "./context";
import type { AgentStreamFn } from "./types.stream";

export function setupProviders(ctx: AgentContext): void {
  ctx.providerBroker = ctx.options.providerBroker ?? (ctx.baseStreamFn !== undefined ? createProviderBroker() : undefined);
  ctx.brokerRegistrations = [];
  if (ctx.providerBroker !== undefined && ctx.baseStreamFn !== undefined) {
    ctx.brokerRegistrations.push(
      ctx.providerBroker.register(ctx.BASE_PROVIDER, ctx.baseStreamFn, { terminalPolicy: "passthrough" })
    );
  }
  ctx.activeStreamFn = (): AgentStreamFn | undefined => {
    const pluginFn = ctx.pluginManager.chain(ctx.options.streamFn === undefined ? "streamFn" : "streamFn")
      .snapshot().at(-1)?.fn as
      | ((request: import("./types.stream").AgentStreamRequest, signal?: AbortSignal) => unknown)
      | undefined;
    const asStreamFn: AgentStreamFn | undefined = pluginFn === undefined
      ? undefined
      : (request) => pluginFn(request, request.signal) as AsyncIterable<import("./types.stream").AgentStreamChunk>;
    if (pluginFn !== ctx.pluginProviderFn) {
      ctx.pluginProviderRegistration?.();
      ctx.pluginProviderRegistration = undefined;
      ctx.pluginProviderFn = pluginFn;
      if (asStreamFn !== undefined && ctx.providerBroker !== undefined) {
        ctx.pluginProviderRegistration = ctx.providerBroker.register(ctx.PLUGIN_PROVIDER, asStreamFn, { terminalPolicy: "passthrough" });
      }
    }
    if (ctx.providerBroker === undefined) return asStreamFn ?? ctx.baseStreamFn;
    return (request) => ctx.providerBroker!.stream({
      ...request,
      ...(request.provider === undefined && request.model === undefined
        ? { provider: asStreamFn !== undefined ? ctx.PLUGIN_PROVIDER : ctx.BASE_PROVIDER }
        : {}),
    });
  };
}
