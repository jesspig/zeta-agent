import { displayWidth, truncateToWidth } from "../display-width";

/** 占位池：显式轮换池优先，次之单占位，最后系统缺省文案。 */
export function placeholderPoolOf(
  placeholders: readonly string[] | undefined,
  placeholder: string | undefined,
): readonly string[] {
  return placeholders !== undefined && placeholders.length > 0
    ? placeholders
    : [placeholder ?? "输入消息，/ 查看命令"];
}

export function currentPlaceholderText(
  shell: boolean,
  pool: readonly string[],
  index: number,
): string {
  if (shell) return "Shell 命令，Esc 退出";
  return pool[index % pool.length] ?? pool[0]!;
}

export function metaRowVisible(
  height: number,
  label: string | undefined,
  queuedCount: number,
  attachmentCount: number,
): boolean {
  return (
    height >= 14 &&
    ((label !== undefined && label.length > 0) || queuedCount > 0 || attachmentCount > 0)
  );
}

export function metaRightLabel(
  queuedCount: number,
  attachmentCount: number,
  status: string | undefined,
): string {
  if (queuedCount > 0) return `排队 ${queuedCount}`;
  if (attachmentCount > 0) return `附件 ${attachmentCount}`;
  return (status ?? "idle") !== "idle" ? "Esc 中止" : "";
}

/**
 * 输入框底边线：元信息直接嵌进底边框（左标签 + 横线填充 + 右侧计数/提示），
 * 与输入框融为一体；窄宽时优先保留左侧标签并截断。
 */
export function composeBorderMetaLine(label: string, right: string, width: number): string {
  const total = Math.max(10, width);
  const left = label.length > 0 ? `─ ${label}` : "─";
  const rightPart = right.length > 0 ? ` ${right} ─` : "─";
  const fill = total - displayWidth(left) - displayWidth(rightPart);
  if (fill < 1) return truncateToWidth(left, total, "");
  return `${left}${"─".repeat(fill)}${rightPart}`;
}
