/** 对象守卫：排除 null 与数组，供 JSON 边界统一收窄。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
