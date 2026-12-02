// 对象宿主入口：保持原有导出路径与行为，实现按职责拆分到相邻模块。
export { createHost } from "./host-operations";
export type {
  Host,
  HostOptions,
  LoadedFacet,
  LoadReport,
  ReloadOptions,
  ReloadReport,
} from "./host-types";
