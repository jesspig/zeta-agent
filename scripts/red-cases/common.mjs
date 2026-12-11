
export const TIMEOUT_MS = 15000;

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

