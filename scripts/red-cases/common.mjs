/** RED 反例套件的公共返回结构；不参与 bun test 发现。 */

// 真实 PTY 场景在本机约需 5s；5s 全局上限会把可执行的 RED-17 误判为 BROKEN。
export const TIMEOUT_MS = 15000;

/** 稳定锚点：文件#符号。禁止行号范围，避免代码移动后台账失真。 */
export function anchor(file, symbol) {
  if (typeof file !== "string" || !/^[^\s#]+\.(ts|tsx|mjs|js)$/.test(file)) {
    throw new Error(`ANCHOR_FILE_INVALID: ${String(file)}`);
  }
  if (typeof symbol !== "string" || !/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(symbol)) {
    throw new Error(`ANCHOR_SYMBOL_INVALID: ${String(symbol)}`);
  }
  return `${file.replaceAll("\\", "/")}#${symbol}`;
}

export function red(actual, reason, evidence) {
  return { green: false, actual, reason, evidence };
}

export function green(actual, evidence) {
  return { green: true, actual, reason: "", evidence };
}

export function text(value) {
  return typeof value === "string" ? value : String(value);
}

export function snippet(messages) {
  return messages.map((message) => text(message?.content)).join("\n");
}
