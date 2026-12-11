import { describe, expect, test } from "bun:test";
import {
  answerText,
  answeredPayload,
  controlCancelAction,
  isSingleFieldAutoSubmit,
  pageLabels,
  progressLabel,
  validateAnswer,
  validateForm,
  visibleFields,
  type QuestionField,
  type QuestionForm,
} from "./question-model";

const base: QuestionField = { id: "f", label: "字段", type: "text" };

describe("表单校验", () => {
  test("必填与空值", () => {
    expect(validateAnswer({ ...base, required: true }, undefined)).toBe("需要回答");
    expect(validateAnswer({ ...base, required: true }, "   ")).toBe("需要回答");
    expect(validateAnswer(base, undefined)).toBeUndefined();
  });

  test("数字与整数", () => {
    expect(validateAnswer({ ...base, type: "number" }, "abc")).toBe("需要数字");
    expect(validateAnswer({ ...base, type: "integer" }, "1.5")).toBe("需要整数");
    expect(validateAnswer({ ...base, type: "integer" }, "2")).toBeUndefined();
    expect(validateAnswer({ ...base, type: "number", min: 1, max: 3 }, "4")).toBe("数值不得大于 3");
    expect(validateAnswer({ ...base, type: "number", min: 1, max: 3 }, "0")).toBe("数值不得小于 1");
  });

  test("长度、模式与格式", () => {
    expect(validateAnswer({ ...base, minLength: 3 }, "ab")).toBe("至少 3 个字符");
    expect(validateAnswer({ ...base, maxLength: 2 }, "abc")).toBe("最多 2 个字符");
    expect(validateAnswer({ ...base, pattern: "^[a-z]+$" }, "AB")).toContain("需匹配模式");
    expect(validateAnswer({ ...base, email: true }, "a@b")).toBe("需要邮件地址");
    expect(validateAnswer({ ...base, email: true }, "dev@example.com")).toBeUndefined();
    expect(validateAnswer({ ...base, url: true }, "not a url")).toBe("需要网址");
    expect(validateAnswer({ ...base, url: true }, "https://example.com")).toBeUndefined();
    expect(validateAnswer({ ...base, date: true }, "2026-02-30")).toBe("日期格式应为 年-月-日");
    expect(validateAnswer({ ...base, date: true }, "2026-02-28")).toBeUndefined();
    expect(validateAnswer({ ...base, datetime: true }, "不是时间")).toBe("日期时间格式无效");
  });

  test("选项与多选数量", () => {
    const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
    expect(validateAnswer({ ...base, type: "select", options }, "z")).toBe("请选择可用项");
    expect(validateAnswer({ ...base, type: "select", options, allowCustom: true }, "z")).toBeUndefined();
    expect(validateAnswer({ ...base, type: "multiselect", minSelected: 2 }, ["a"])).toBe("至少选择 2 项");
    expect(validateAnswer({ ...base, type: "multiselect", maxSelected: 1 }, ["a", "b"])).toBe("最多选择 1 项");
  });

  test("外部动作未确认时阻止提交", () => {
    const field: QuestionField = { ...base, type: "external", required: true };
    expect(validateAnswer(field, undefined)).toBe("需要回答");
    expect(validateAnswer(field, true)).toBeUndefined();
    const form: QuestionForm = { id: "form", title: "表单", fields: [field] };
    expect(validateForm(form, { f: true }).f).toBe("需要先确认外部动作");
    expect(validateForm(form, { f: true }, new Set(["f"])).f).toBeUndefined();
  });

  test("隐藏字段不参与校验与提交", () => {
    const form: QuestionForm = {
      id: "form",
      title: "表单",
      fields: [
        { id: "mode", label: "模式", type: "select", options: [{ value: "on", label: "开" }] },
        {
          id: "extra",
          label: "附加",
          type: "text",
          required: true,
          visibleWhen: (answers) => answers.mode === "on",
        },
      ],
    };
    expect(visibleFields(form, {}).map((field) => field.id)).toEqual(["mode"]);
    expect(validateForm(form, {})).toEqual({});
    expect(validateForm(form, { mode: "on" })).toMatchObject({ extra: "需要回答" });
    expect(answeredPayload(form, { mode: "on", extra: "x" })).toEqual({ mode: "on", extra: "x" });
    expect(answeredPayload(form, { mode: "on" })).toEqual({ mode: "on" });
  });

  test("控制键取消优先级：有文本先清空", () => {
    expect(controlCancelAction("abc")).toBe("clear");
    expect(controlCancelAction("")).toBe("cancel");
  });

  test("单字段自动提交、页标签与进度", () => {
    const form: QuestionForm = {
      id: "form",
      title: "表单",
      fields: [
        { id: "a", label: "甲", type: "boolean" },
        { id: "b", label: "乙", type: "text" },
      ],
    };
    expect(isSingleFieldAutoSubmit({ ...form, fields: [{ id: "a", label: "甲", type: "boolean" }] }, {})).toBe(true);
    expect(isSingleFieldAutoSubmit(form, {})).toBe(false);
    expect(pageLabels(form, {})).toEqual(["甲", "乙", "提交"]);
    expect(progressLabel(form, { a: true }, 0)).toEqual({ position: "第 1 个，共 3 个", completed: "已完成 1/2" });
    expect(answerText(undefined)).toBe("未回答");
    expect(answerText(["a", "b"])).toBe("a, b");
    expect(answerText(false)).toBe("否");
  });
});
