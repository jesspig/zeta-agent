# 框架组件：loader、HMR、store 与注册表

> **文档定位**：框架组件：loader、HMR、store 与注册表。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **设计依据**：公开论文与规格；契约汇总见 [事实登记](../architecture/fact-registry.md)。

## 目录

- [8 组件加载器与 HMR](#8-组件加载器与-hmr)
- [9 对象运行时与跨进程边界（可选子路径）](#9-对象运行时与跨进程边界可选子路径)
- [10 注册表与 contribution](#10-注册表与-contribution)

## 8 组件加载器与 HMR

### 8.1 Entry（论文定义 81）

> **Entry 字段契约**：`id` 为稳定对账键；`name` 为模块说明符；`config` 为绑定进 `apply` 的载荷（group 的 `config` 即子 entry 列表，id 用 `:` 分层）；`isolate` 是按服务的 `Dict<true|string>`；`disabled` 支持 `JsExpr`。

```ts
export interface Entry {
  readonly id: string;                            // 对账键，稳定；group 子项用 ':' 分层
  readonly name: string;                          // 模块说明符
  readonly config?: unknown;                      // 绑定进 apply 的载荷；group 的 config 即子 entry 列表
  readonly isolate?: Record<string, true | string>; // 按服务名：true=局部 realm，string=全局 realm label
  readonly intercept?: Record<string, unknown>;   // 按服务的拦截元数据
  readonly inject?: Inject;                       // 依赖声明（数组或对象）
  readonly disabled?: boolean | { __jsExpr: string }; // administratively off / JS 表达式
  readonly group?: boolean | null;                // true=group，config 为子 entry 列表
  readonly volatile?: boolean;                    // volatile 变更走 reflect.notify 不 remount
}
```

entry ↔ fiber 双向绑定：字段变化 → 调整 fiber；组件自行改配置/禁用自己 → 回写 entry（loader 监听判别 7 种情形，排除 loader 主动移除/父卸载/tree 销毁）。

> **配置派生契约**：entry 由**有序配置层派生**：`profile bundles → profile patch → home patch → --patch overlay`，作用于**空 entry 列表**。patch 引擎按 `id` **整块替换 config（非深合并）**或 `insert` 新行；`name` 不一致则跳过并告警；保留 `EntryOwner` 来源归因以支持 `--dump-config`。row 顺序不承载加载语义（激活由 service 可用性驱动）。`volatile?: boolean`：volatile 变更走 `reflect.notify` 直接更新运行中的 fiber（不 remount），material 才走完整生命周期。preset 的 `config.plugins` 也是 entry list，同一 patch 机制递归应用。CLI 提供 `--profile` / `--dump-config`。

### 8.2 逐字段最小对账

| 字段变化 | 动作 |
| --- | --- |
| `id` / `name` | 重建 fiber（retire → 等去活 → remove → insert） |
| `isolate` | realm 重分配（见下，按服务名字典） |
| `intercept` | 就地更新（读时 consult，不 reload） |
| `config` | group 内按 id keyed diff；其余交给组件 diff，仅材料变化 reload |
| `disabled` | true → unload；false → 重新 insert |

`group: true` 的 entry 把 `config` 作为子 entry 列表，按 `id` 做 keyed diff + `Promise.all`，递归复用同一 dispatch；include 加载外部 JSON/YAML 并嫁接子树——都是普通组件，用 `ctx.use` 实现，不进内核。系统用 `EntryTree.sep=':'` 做分层 id，冲突时 file wins + 逐条上报（include journal 三方 reconcile）。

### 8.3 realm 重分配与 delimiters

一个 realm symbol 可能被多个 fiber 共享，只有其中一个是 provider；系统用 **delimiter** 只搬走"属于本 entry"的绑定：每个键一个符号 `δk`，写在 context 上并被后代继承；entry 与 provider 的 `δk` 相同当且仅当两者在同一 isolate 作用域派生。重分配时：

1. 对变化的键 `k`，在 entry context 写新 `δk`（fresh tag）；
2. 记录 diff `(s1, s2, d1, d2)`：旧 realm、新 realm、entry tag、provider tag；
3. reload entry fiber；
4. 仅当 `d1 === d2` 且 `s1` 有绑定而 `s2` 没有时，把绑定从 `s1` 搬到 `s2`；
5. 用自定义 `affected` 测试（realm ∈ {s1,s2} 且 delimiter 分离）通知依赖方。

### 8.4 HMR 三阶段

HMR 由 loader 组件提供，权威实现位于 `framework/src/loader/hmr.ts`，策略为 `closure-digest-connected-unit`。系统采用三阶段模型，插件机械在运行时与开发期使用同一套机制：

**阶段 1：发现与构建（运行时核心能力，非开发期工具）**
- 只列目录、读 `package.json`（不解析源码），字段 `zeta.plugins`（glob + `!` 排除）。
- 每个 facet kind（如 `agent`、`tui`、`server`）一个文件，默认导出 component/facet。
- 用 esbuild 把组件打成**单文件 wrapper**（CommonJS/ESM），host 包与外部依赖保持 external；失败作为返回值 `BuiltFacet {kind:"failed", errors}`，不抛异常。
- 产物带 `digest`（输入文件哈希）；digest 相同则复用已求值对象，插件对象不重启。文件签名（路径 + 内容 digest）在事务前登记、flush 时核对。

**阶段 2：分类与过期检测**
- 每次事务重建 import graph；stashed（内容已变文件）与 externals（不可热替换）作种子，取不动点：import 了 accepted 模块 → accepted；所有 import 都 declined → declined；循环未决 → declined（算法 8）。
- 对每个 entry 求依赖树（declined 为边界），与 accepted 相交即为 stale（算法 9）；按共享驱逐模块划分连通单元。

**阶段 3：按 unit 部分提交的重载**
- 在任何 build/evaluate 前用 `snapshotAndBackup` 捕获旧状态引用，**按 unit 备份，不动 fiber**；
- 新模块 import + 校验 exports 成功 → `ctx.registry.replace(component, replacement)` 原地替换、复用 fiber（保留 parent/config、`_revision++`）；
- 按连通单元分组：`HmrResult { settled, reused, aborted, skipped, retried, detail }`。失败/跳过的单元（`SkipReason`：`host-module` | `native-addon` | `ambiguous-import` | `ambiguous-export` | `signature-mismatch`）按 unit 部分恢复快照，其他单元正常提交；
- apply 失败的 fiber 留 `FAILED` 并保留未交付变更根，下次文件变更时重试（resume 语义）；事务用单队列 + AsyncLocalStorage 防嵌套，`ready()` 为本 controller 的 readiness barrier。

**运行时取舍**：系统使用"构建产物独立 URL + digest + 文件签名"的自研路径，backup 语义按 unit 部分恢复，不依赖运行时内部 API。进程内重载只换组件；跨进程/滚动发布由 §9 的可选对象运行时承接。


## 9 对象运行时与跨进程边界（可选子路径）

对象运行时通过 `@zeta-agent/framework/objects` 作为**可选子路径**提供，不作为内核依赖。

**对象运行时契约**：系统提供 contract / document / store（内存 + SQLite/WAL + group commit + outbox + recover）/ link（memory、IPC worker_threads、WS loopback）/ delta / host / facet / Reference / admission / jobs / derive / rollout；默认 realm 不装配，IPC 基于进程内 worker_threads。下表给出对应的公开契约：

| 概念 | 系统 API | 契约取舍 |
| --- | --- | --- |
| local/remote contract + version + fingerprint | `defineContract({name, version, params, members, accepts})` | 保留版本与按字符串版本的 `accepts` 映射 |
| host / facet / `serve/get/reload` | `createHost`、`defineFacet`、`host.load/get/reload` | 复用 §7 fiber 状态机 |
| reference（live、release 保持存活） | `Reference<T>` + `release()` | 引用计数 |
| document + `Tx` + watch | `defineDocument` + `tx.draft/put/...` | JSON 文档与事务 |
| store（提交队列、group commit、outbox） | `openStore` + `defineTable` | 内存后端；SQLite 后端可选 |
| delta tracker（精确 op 批、顺序应用） | `track/prepare/adopt/applyImmutable` | 进程内精确 op 批与顺序应用 |
| link（memory/ipc/ws）+ codec | `Link` + `memoryLinkPair` | IPC/WS 作为可选子路径 |
| registry contribution + compose | 见 §10 | 内核必需 |
| jobs / derive / native watch | 对象运行时提供 | 通过 link 抽象扩展 |

**关键决策**：**不是 CRDT**——单一权威 + 有序副本 + 精确 delta 批。冲突通过"权威接受/拒绝 + 版本指纹 + 声明依赖 park"处理。§7 的 fiber 生命周期覆用到对象重载：换插件代码时，对象要么 restarted / retried / ended / parked，旧调用跑旧代码、新调用等新代码。

跨进程扩展通过 `host.route(hostKind)` + `rollout` 机制接入；内核接口已通过 link 抽象留出位置。


## 10 注册表与 contribution

插件间**只通过契约与注册表交流**。

```ts
export function defineRegistry<C, V>(name: string, opts: { version: number; compose: (table: Table<C,V>, report) => V }): Registry<C,V>;

interface FacetHost {
  serve<C>(key: CoeffectKey<C>, provider: Provider<C>): void; // 唯一 provider
  references<C>(key: CoeffectKey<C>): Watchable<View<C>>;     // 只读活引用
}
interface FacetSelf {
  contribute<C>(registry: Registry<C, unknown>, value: Contribution<C>): void;
}
```

规则：

- 每个注册表只有一个 provider，由 `host.serve` 声明；贡献方 `self.contribute` 每注册表至多一个贡献。
- `compose(table, report)` 必须**纯同步、总有回退值**；表按插件名排序（与加载顺序无关）；冲突用 `report` 上报。
- 贡献可以是普通值或 watchable；watchable 变化时重新 compose。
- 使用点必须防御性捕获贡献代码异常，否则一个坏插件拖垮宿主。
- 版本通过 `accepts[version].value` 映射；版本不匹配 → fiber `FAILED { waiting }`，不喂错数据。

**与 fiber 的关系**：注册表本身就是一种 coeffect key（`@zeta-agent/registry:<name>`），provider 是一个 fiber，contribution 是 `ctx.set`；所以注册表机制**没有第二套生命周期**——完全落在 §4/§7。这正是"万物皆插件"的闭环。


## UML 视图

### 图 1：配置分层与加载组件（组件图）

```mermaid
flowchart LR
    subgraph CFG["配置源"]
        B["bundle patch (base)"]
        PP["profile patch"]
        HP["home patch"]
        OP["--patch overlay"]
    end
    subgraph COMP["loader 组件内部"]
        AP["applyPatches<br/>按 id 整块替换 / insert"]
        OWN["EntryOwner 来源归因"]
        REC["reconciliation 逐字段对账"]
    end
    subgraph RT["运行时组件"]
        HMR["hmr: 单队列 + readiness"]
        FIB["cordis: fiber 状态机"]
        ST["store: document / tx / watch"]
    end
    B --> AP
    PP --> AP
    HP --> AP
    OP --> AP
    AP --> OWN --> REC --> FIB
    HMR --> AP
    FIB --> ST
```

### 图 2：Entry 与 Fiber 的对象关系（对象图）

```mermaid
classDiagram
    class Entry {
      +id: string
      +name: string
      +isolate: Record~string, true|string~
      +intercept: Record~string, unknown~
      +config: unknown
      +group: boolean
      +disabled: boolean|JsExpr
    }
    class Fiber {
      +uid: FiberId
      +state: LifecycleState
      +target: View
      +committed: View
    }
    class View {
      +Map~CoeffectKey, Impl~
    }
    class Impl {
      +uid: FiberId
      +value: unknown
      +check(): boolean
      +dependents: Set~FiberId~
      +isolate: symbol
    }
    class StoreSlot {
      +realm: symbol
      +value: unknown
    }
    Entry "1" --> "1" Fiber : reconcile
    Fiber --> View : target / committed
    Fiber --> StoreSlot : provides (realm)
```

### 图 3：HMR 事务式重载（时序图）

```mermaid
sequenceDiagram
    participant W as watcher
    participant Q as runExclusive 队列（防嵌套）
    participant L as loader
    participant C as caches（ESM/CJS）
    participant R as registry
    participant F as fiber（复用）
    W->>Q: 标记 dirty（stashed/retained）
    Q->>Q: 等待 appReady + debounce 100ms
    Q->>L: _analyze 分类 accepted/declined + 连通单元
    L->>C: backup = evict(evicted)（只改缓存）
    alt 导入/exports 校验失败
        C->>C: backup.restore(该单元模块)
        L-->>Q: skipped/aborted（其他单元照常提交）
    else 成功
        L->>R: registry.replace(component, replacement)
        R->>F: 原地替换（保留 parent/config，_revision++）
        F->>F: await 本单元 fibers
        alt apply 失败
            F->>F: 留 FAILED（下次变更重试，不回滚）
        else 成功
            F-->>Q: settled
        end
    end
```

## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 事实来源 | [事实登记与交叉验证矩阵](../architecture/fact-registry.md) |
