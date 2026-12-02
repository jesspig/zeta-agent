// Context facade 入口：保持原有导出路径与行为，实现按职责拆分到相邻模块。
export {
  CONTEXT_DISPOSED,
  VERSION_MISMATCH,
  defineComponent,
  defineKey,
} from "./context-keys";
export {
  contribute,
  defineRegistry,
  resolveRegistry,
} from "./context-registry";
export {
  createCompatAccessor,
  createContext,
  createView,
  notify,
  on,
  use,
} from "./context-runtime";
export type {
  ComponentSpec,
  Context,
  ContextFiber,
  KeyOptions,
  Registry,
  RegistryOptions,
} from "./context-types";
