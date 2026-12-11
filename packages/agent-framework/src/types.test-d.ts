import type { AgentEvent } from "./runtime/agent";
import type {
  AfterHook,
  AgentPluginApi,
  AgentTool,
  BeforeHook,
  Capabilities,
  ContextTransform,
  Converter,
  CoreContextLike,
  EffectMeta,
  EventBus,
  FinishTurn,
  PrepareNextTurn,
  PrepareRequest,
  QueueSource,
  RedactRule,
  StreamFn,
} from "./types";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Expect<T extends true> = T;
type NotAssignable<From, To> = [From] extends [To] ? false : true;

declare const api: AgentPluginApi;

const tool: AgentTool<never> = { name: "read", execute: () => "ok" };
const registerToolDisposer: () => void = api.registerTool(tool);
type _RegisterToolRequiresName = Expect<Equal<NotAssignable<{ execute: () => string }, Parameters<AgentPluginApi["registerTool"]>[0]>, true>>;

const onEventDisposer: () => void = api.onEvent((event: AgentEvent, signal) => {
  const eventType: string = event.type;
  void eventType;
  void signal;
});
type _OnEventHandlerRejectsString = Expect<Equal<NotAssignable<(event: string) => void, Parameters<AgentPluginApi["onEvent"]>[0]>, true>>;

const converter: Converter = () => undefined;
const addConverterDisposer: () => void = api.addConverter(converter);
type _ConverterReturnRejectsString = Expect<Equal<NotAssignable<() => string, Converter>, true>>;

const contextTransform: ContextTransform = (context) => context;
const addContextTransformDisposer: () => void = api.addContextTransform(contextTransform);
type _ContextTransformRequiresUnknown = Expect<Equal<NotAssignable<(context: string) => string, ContextTransform>, true>>;

const beforeHook: BeforeHook = (_event) => {};
const addBeforeToolCallDisposer: () => void = api.addBeforeToolCall(beforeHook);
type _BeforeHookRejectsNumber = Expect<Equal<NotAssignable<(event: number) => void, BeforeHook>, true>>;

const afterHook: AfterHook = (_event) => {};
const addAfterToolCallDisposer: () => void = api.addAfterToolCall(afterHook);
type _AfterHookRejectsNumber = Expect<Equal<NotAssignable<(event: number) => void, AfterHook>, true>>;

const finishTurn: FinishTurn = (_event) => {};
const addTurnBoundaryDisposer: () => void = api.addTurnBoundary(finishTurn);
type _FinishTurnRejectsBoolean = Expect<Equal<NotAssignable<(event: boolean) => void, FinishTurn>, true>>;

const prepareRequest: PrepareRequest = (request) => request;
const addPrepareRequestDisposer: () => void = api.addPrepareRequest(prepareRequest);
type _PrepareRequestRequiresUnknown = Expect<Equal<NotAssignable<(request: string) => string, PrepareRequest>, true>>;

const prepareNextTurn: PrepareNextTurn = (context) => context;
const addPrepareNextTurnDisposer: () => void = api.addPrepareNextTurn(prepareNextTurn);
type _PrepareNextTurnRequiresUnknown = Expect<Equal<NotAssignable<(context: string) => string, PrepareNextTurn>, true>>;

const steeringSource: QueueSource = { name: "steer", next: () => ({ role: "user", content: "x" }) };
const provideSteeringDisposer: () => void = api.provideSteering(steeringSource);
type _QueueSourceRequiresName = Expect<Equal<NotAssignable<{ next: () => undefined }, QueueSource>, true>>;

const followUpSource: QueueSource = { name: "followUp", next: () => ({ role: "user", content: "y" }) };
const provideFollowUpDisposer: () => void = api.provideFollowUp(followUpSource);
type _QueueSourceRequiresNext = Expect<Equal<NotAssignable<{ name: "followUp" }, QueueSource>, true>>;

const streamFn: StreamFn = async function* () {
  yield "chunk";
};
const provideStreamFnDisposer: () => void = api.provideStreamFn(streamFn);
type _StreamFnRequiresIterable = Expect<Equal<NotAssignable<() => string, StreamFn>, true>>;

api.declareToolLoadout([tool]);
type _DeclareToolLoadoutReturnsVoid = Expect<Equal<NotAssignable<ReturnType<AgentPluginApi["declareToolLoadout"]>, () => void>, true>>;

const context: CoreContextLike | undefined = api.useContext();
type _UseContextMayBeUndefined = Expect<Equal<NotAssignable<ReturnType<AgentPluginApi["useContext"]>, CoreContextLike>, true>>;

const events: EventBus = api.events;
type MutableAgentPluginApi = { -readonly [K in keyof AgentPluginApi]: AgentPluginApi[K] };
type _EventsIsReadonly = Expect<Equal<Equal<AgentPluginApi, MutableAgentPluginApi>, false>>;

const capabilities: Capabilities = api.capabilities();
const active: boolean = capabilities.isolation === "active";
type _CapabilitiesReturnsCapabilities = Expect<Equal<ReturnType<AgentPluginApi["capabilities"]>, Capabilities>>;
type _CapabilitiesRejectsBoolean = Expect<Equal<NotAssignable<ReturnType<AgentPluginApi["capabilities"]>, boolean>, true>>;

const stopEffect: () => void = api.onEffect((meta: EffectMeta) => {
  const label: string = meta.label;
  void label;
});
type _OnEffectHandlerRejectsString = Expect<Equal<NotAssignable<(meta: string) => void, Parameters<AgentPluginApi["onEffect"]>[0]>, true>>;

const redactRule: RedactRule = { match: /secret/g, replace: "[REDACTED]" };
const stopRedactor: () => void = api.addRedactor(redactRule);
type _RedactRuleMatchRejectsNumber = Expect<Equal<NotAssignable<{ match: 42; replace: string }, RedactRule>, true>>;

export type { active, stopEffect, stopRedactor, capabilities };
