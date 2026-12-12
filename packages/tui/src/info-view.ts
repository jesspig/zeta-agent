/**
 * 信息视图内容：/status 与 /debug 的行数据，全部来自运行时真实状态。
 */
import type { InfoLine } from "./components/info-dialog";

interface InfoViewDeps {
  readonly view: "status" | "debug";
  readonly model?: string | undefined;
  readonly provider?: string | undefined;
  readonly cwd?: string | undefined;
  readonly connectionUrl?: string | undefined;
  readonly status: string;
  readonly route: string;
  readonly tabCount: number;
  readonly width: number;
  readonly height: number;
  readonly hasSource: boolean;
  readonly layers: number;
  readonly commands: number;
  readonly mode: string;
  readonly leader: string;
}

export function buildInfoLines(deps: InfoViewDeps): readonly InfoLine[] {
  const base: InfoLine[] = [
    { label: "模型：", value: deps.model ?? "未设置" },
    { label: "提供方：", value: deps.provider ?? "未设置" },
    { label: "工作目录：", value: deps.cwd ?? "未设置" },
    { label: "连接：", value: deps.connectionUrl ?? "未连接" },
    { label: "运行状态：", value: deps.status },
    { label: "路由：", value: deps.route },
    { label: "打开标签：", value: String(deps.tabCount) },
  ];
  if (deps.view === "status") return base;
  return [
    ...base,
    { label: "终端尺寸：", value: `${deps.width}×${deps.height}` },
    { label: "事件源：", value: deps.hasSource ? "已接入" : "未接入" },
    { label: "键位层：", value: String(deps.layers) },
    { label: "已注册命令：", value: String(deps.commands) },
    { label: "当前模式：", value: deps.mode },
    { label: "leader：", value: deps.leader },
  ];
}