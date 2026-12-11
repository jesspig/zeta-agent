import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ThemeProvider } from "../theme-context";
import { createQuestionDraftStore, QuestionDialog } from "./question-dialog";
import type { AnswerValue, QuestionForm } from "./question-model";

function renderForm(
  form: QuestionForm,
  onSubmit: (answers: Record<string, AnswerValue>) => void,
  onCancel: () => void = () => {},
  drafts = createQuestionDraftStore(),
) {
  return testRender(
    () => (
      <ThemeProvider initial="dark">
        <QuestionDialog form={form} onSubmit={onSubmit} onCancel={onCancel} drafts={drafts} />
      </ThemeProvider>
    ),
    { width: 80, height: 24 },
  );
}

test("文本字段：输入后回车提交单字段表单", async () => {
  const submitted: Record<string, AnswerValue>[] = [];
  const setup = await renderForm(
    { id: "text-1", title: "文本表单", fields: [{ id: "name", label: "名称", type: "text", required: true }] },
    (answers) => submitted.push(answers),
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("名称"));
    setup.mockInput.typeText("hello");
    await setup.waitForFrame((frame) => frame.includes("hello"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => submitted.length === 1);
    expect(submitted[0]).toEqual({ name: "hello" });
  } finally {
    setup.renderer.destroy();
  }
});

test("固定选项单字段：选择后立即提交", async () => {
  const submitted: Record<string, AnswerValue>[] = [];
  const setup = await renderForm(
    {
      id: "select-1",
      title: "选项表单",
      fields: [
        {
          id: "pick",
          label: "选择",
          type: "select",
          options: [
            { value: "a", label: "选项甲" },
            { value: "b", label: "选项乙" },
          ],
        },
      ],
    },
    (answers) => submitted.push(answers),
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("> ( ● ) 选项甲") || frame.includes("选项甲"));
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => submitted.length === 1);
    expect(submitted[0]).toEqual({ pick: "b" });
  } finally {
    setup.renderer.destroy();
  }
});

test("必填校验失败留在原字段并显示错误", async () => {
  const submitted: Record<string, AnswerValue>[] = [];
  const setup = await renderForm(
    { id: "required-1", title: "必填", fields: [{ id: "name", label: "名称", type: "text", required: true }] },
    (answers) => submitted.push(answers),
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("名称"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("需要回答"));
    expect(submitted).toEqual([]);
  } finally {
    setup.renderer.destroy();
  }
});

test("多选：空格切换，Tab 到提交页后回车提交", async () => {
  const submitted: Record<string, AnswerValue>[] = [];
  const setup = await renderForm(
    {
      id: "multi-1",
      title: "多选表单",
      fields: [
        {
          id: "tags",
          label: "标签",
          type: "multiselect",
          options: [
            { value: "a", label: "标签甲" },
            { value: "b", label: "标签乙" },
          ],
        },
        { id: "note", label: "备注", type: "text" },
      ],
    },
    (answers) => submitted.push(answers),
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("标签甲"));
    setup.mockInput.pressKey(" " as never);
    await setup.waitForFrame((frame) => frame.includes("[x] 标签甲"));
    setup.mockInput.pressTab();
    await setup.waitForFrame((frame) => frame.includes("备注"));
    setup.mockInput.pressTab();
    await setup.waitForFrame((frame) => frame.includes("确认提交"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => submitted.length === 1);
    expect(submitted[0]).toEqual({ tags: ["a"] });
  } finally {
    setup.renderer.destroy();
  }
});

test("Tab 前进前校验：无效时不进入下一字段", async () => {
  const setup = await renderForm(
    {
      id: "tab-1",
      title: "Tab 校验",
      fields: [
        { id: "first", label: "第一字段", type: "text", required: true },
        { id: "second", label: "第二字段", type: "text" },
      ],
    },
    () => {},
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("第一字段"));
    setup.mockInput.pressTab();
    await setup.waitForFrame((frame) => frame.includes("需要回答"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("[第一字段]");
    expect(frame).not.toContain("[第二字段]");
    setup.mockInput.typeText("ok");
    setup.mockInput.pressTab();
    await setup.waitForFrame((frame) => frame.includes("第二字段"));
  } finally {
    setup.renderer.destroy();
  }
});

test("条件字段隐藏时不显示", async () => {
  const setup = await renderForm(
    {
      id: "visible-1",
      title: "条件字段",
      fields: [
        { id: "mode", label: "开关", type: "boolean" },
        {
          id: "extra",
          label: "附加字段",
          type: "text",
          visibleWhen: (answers) => answers.mode === true,
        },
      ],
    },
    () => {},
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("开关"));
    expect(setup.captureCharFrame()).not.toContain("附加字段");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("附加字段"));
  } finally {
    setup.renderer.destroy();
  }
});

test("外部确认字段：未确认阻止提交，两次回车确认", async () => {
  const submitted: Record<string, AnswerValue>[] = [];
  const setup = await renderForm(
    {
      id: "external-1",
      title: "外部动作",
      fields: [{ id: "link", label: "打开链接", type: "external", externalLink: "https://example.com", required: true }],
    },
    (answers) => submitted.push(answers),
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("打开链接"));
    setup.mockInput.pressTab();
    await setup.waitForFrame((frame) => frame.includes("需要先确认外部动作"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("再次回车确认"));
    setup.mockInput.pressEnter();
    await setup.waitForFrame(() => submitted.length === 1);
    expect(submitted[0]).toEqual({});
  } finally {
    setup.renderer.destroy();
  }
});

test("转义取消表单", async () => {
  let cancelled = 0;
  const setup = await renderForm(
    { id: "cancel-1", title: "取消", fields: [{ id: "name", label: "名称", type: "text" }] },
    () => {},
    () => { cancelled += 1; },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("名称"));
    await setup.mockInput.pressKeys(["\x1b"], 30);
    await setup.waitForFrame(() => cancelled === 1);
    expect(cancelled).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("卸载保存草稿，再次打开同一表单恢复", async () => {
  const drafts = createQuestionDraftStore();
  const form: QuestionForm = {
    id: "draft-1",
    title: "草稿",
    fields: [{ id: "name", label: "名称", type: "text" }],
  };
  const first = await renderForm(form, () => {}, () => {}, drafts);
  await first.waitForFrame((frame) => frame.includes("名称"));
  first.mockInput.typeText("草稿内容");
  await first.waitForFrame((frame) => frame.includes("草稿内容"));
  first.renderer.destroy();

  const second = await renderForm(form, () => {}, () => {}, drafts);
  try {
    await second.waitForFrame((frame) => frame.includes("草稿内容"));
    expect(second.captureCharFrame()).toContain("草稿内容");
  } finally {
    second.renderer.destroy();
  }
});