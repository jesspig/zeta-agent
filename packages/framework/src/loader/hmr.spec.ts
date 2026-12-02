// hmr.spec.ts 入口：拆分的用例由相邻 cases 模块注册，本入口保持覆盖全部用例。
import "./hmr-graph.cases";
import "./hmr-transaction.cases";
import "./hmr-dynamic.cases";
import "./hmr-lifecycle.cases";
