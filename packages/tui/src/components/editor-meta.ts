import { truncateWithGap } from "./footer";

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

export function composeMetaLine(label: string | undefined, right: string, width: number): string {
  return truncateWithGap(label ?? "", right, width);
}
