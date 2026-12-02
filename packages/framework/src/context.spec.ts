// context.spec.ts 入口：拆分的用例由相邻 cases 模块注册，本入口保持覆盖全部用例。
import "./context-facade.cases";
import "./context-realm.cases";
import "./context-contract.cases";
import "./context-registry.cases";
