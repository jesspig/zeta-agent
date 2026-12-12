/**
 * 提问与表单模型：字段类型、可见性、校验与提交载荷。
 *
 * 纯函数，不依赖渲染；对话框只消费这里的结果。
 * 校验消息与规格 2.3 的规则一一对应。
 */

export type AnswerValue = string | readonly string[] | boolean;
export type AnswerMap = Readonly<Record<string, AnswerValue>>;

export type QuestionFieldType =
  | "text"
  | "number"
  | "integer"
  | "boolean"
  | "multiselect"
  | "select"
  | "external";

export interface QuestionOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  /** 自定义项：选中后进入编辑。 */
  readonly custom?: boolean;
}

export interface QuestionField {
  readonly id: string;
  readonly label: string;
  readonly type: QuestionFieldType;
  readonly required?: boolean;
  readonly options?: readonly QuestionOption[];
  readonly minLength?: number;
  readonly maxLength?: number;
  /** 正则表达式源码。 */
  readonly pattern?: string;
  readonly email?: boolean;
  readonly url?: boolean;
  readonly date?: boolean;
  readonly datetime?: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly minSelected?: number;
  readonly maxSelected?: number;
  readonly allowCustom?: boolean;
  readonly visibleWhen?: (answers: AnswerMap) => boolean;
  readonly externalLink?: string;
  readonly placeholder?: string;
  /** 文本编辑框最大高度，规格上限 6 行。 */
  readonly maxLines?: number;
}

export interface QuestionForm {
  readonly id: string;
  readonly title: string;
  readonly fields: readonly QuestionField[];
}

export function isFieldVisible(field: QuestionField, answers: AnswerMap): boolean {
  return field.visibleWhen === undefined || field.visibleWhen(answers);
}

export function visibleFields(form: QuestionForm, answers: AnswerMap): readonly QuestionField[] {
  return form.fields.filter((field) => isFieldVisible(field, answers));
}

/** 控制键取消的优先级：编辑框有文本先清空，否则取消。 */
export function controlCancelAction(editorText: string): "clear" | "cancel" {
  return editorText.length > 0 ? "clear" : "cancel";
}

export function isEmptyAnswer(value: AnswerValue | undefined): boolean {
  if (value === undefined) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

export function answerText(value: AnswerValue | undefined): string {
  if (value === undefined) return "未回答";
  if (typeof value === "string") return value.length === 0 ? "未回答" : value;
  if (typeof value === "boolean") return value ? "是" : "否";
  return value.length === 0 ? "未回答" : value.join(", ");
}

function isValidDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** 单字段校验；通过返回 undefined。 */
export function validateAnswer(field: QuestionField, value: AnswerValue | undefined): string | undefined {
  const empty =
    value === undefined ||
    (typeof value === "string" && value.trim().length === 0) ||
    (Array.isArray(value) && value.length === 0);
  if (empty) return field.required === true ? "需要回答" : undefined;

  if (field.type === "boolean") return undefined;

  if (field.type === "multiselect") {
    const selected = Array.isArray(value) ? value : [];
    if (field.minSelected !== undefined && selected.length < field.minSelected) {
      return `至少选择 ${field.minSelected} 项`;
    }
    if (field.maxSelected !== undefined && selected.length > field.maxSelected) {
      return `最多选择 ${field.maxSelected} 项`;
    }
    return undefined;
  }

  const text =
    typeof value === "string" ? value : Array.isArray(value) ? value.join(",") : "";

  if (field.type === "number" || field.type === "integer") {
    const numeric = Number(text);
    if (text.trim().length === 0 || !Number.isFinite(numeric)) return field.type === "integer" ? "需要整数" : "需要数字";
    if (field.type === "integer" && !Number.isInteger(numeric)) return "需要整数";
    if (field.min !== undefined && numeric < field.min) return `数值不得小于 ${field.min}`;
    if (field.max !== undefined && numeric > field.max) return `数值不得大于 ${field.max}`;
    return undefined;
  }

  if (field.email === true && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return "需要邮件地址";
  if (field.url === true) {
    try {
      new URL(text);
    } catch {
      return "需要网址";
    }
  }
  if (field.date === true && !isValidDate(text)) return "日期格式应为 年-月-日";
  if (field.datetime === true && Number.isNaN(Date.parse(text))) return "日期时间格式无效";
  if (field.minLength !== undefined && text.length < field.minLength) return `至少 ${field.minLength} 个字符`;
  if (field.maxLength !== undefined && text.length > field.maxLength) return `最多 ${field.maxLength} 个字符`;
  if (field.pattern !== undefined) {
    try {
      if (!new RegExp(field.pattern).test(text)) return `需匹配模式 ${field.pattern}`;
    } catch {
      return `模式无效：${field.pattern}`;
    }
  }
  if (field.options !== undefined && field.allowCustom !== true) {
    if (!field.options.some((option) => option.value === text)) return "请选择可用项";
  }
  if (field.type === "external" && value !== true) return "需要先确认外部动作";
  return undefined;
}

/** 校验全部可见字段；返回字段 id 到错误消息的映射。 */
export function validateForm(
  form: QuestionForm,
  answers: AnswerMap,
  confirmedExternal: ReadonlySet<string> = new Set(),
): Readonly<Record<string, string>> {
  const errors: Record<string, string> = {};
  for (const field of visibleFields(form, answers)) {
    if (field.type === "external") {
      if (!confirmedExternal.has(field.id)) errors[field.id] = "需要先确认外部动作";
      continue;
    }
    const error = validateAnswer(field, answers[field.id]);
    if (error !== undefined) errors[field.id] = error;
  }
  return errors;
}

/** 提交载荷：只含可见且已回答的字段。 */
export function answeredPayload(form: QuestionForm, answers: AnswerMap): Record<string, AnswerValue> {
  const payload: Record<string, AnswerValue> = {};
  for (const field of visibleFields(form, answers)) {
    const value = answers[field.id];
    if (value === undefined || isEmptyAnswer(value)) continue;
    payload[field.id] = value;
  }
  return payload;
}

/** 单字段表单：唯一字段是布尔或带固定选项时，选择后立即提交。 */
export function isSingleFieldAutoSubmit(form: QuestionForm, answers: AnswerMap): boolean {
  const fields = visibleFields(form, answers);
  if (fields.length !== 1) return false;
  const field = fields[0]!;
  if (field.type === "boolean") return true;
  return field.type === "select" && field.options !== undefined && field.allowCustom !== true;
}

/** 字段页标签：多字段时字段数加一个提交页。 */
export function pageLabels(form: QuestionForm, answers: AnswerMap): readonly string[] {
  const fields = visibleFields(form, answers);
  if (fields.length <= 1) return fields.map((field) => field.label);
  return [...fields.map((field) => field.label), "提交"];
}

/** 窄屏提示：第 N 个，共 M 个；已完成计数。 */
export function progressLabel(
  form: QuestionForm,
  answers: AnswerMap,
  index: number,
): { readonly position: string; readonly completed: string } {
  const fields = visibleFields(form, answers);
  const total = fields.length + (fields.length > 1 ? 1 : 0);
  const done = fields.filter((field) => !isEmptyAnswer(answers[field.id])).length;
  return {
    position: `第 ${Math.min(index + 1, total)} 个，共 ${total} 个`,
    completed: `已完成 ${done}/${fields.length}`,
  };
}
