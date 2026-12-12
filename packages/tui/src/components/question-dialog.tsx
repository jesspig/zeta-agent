/**
 * 提问与表单对话框：字段页、确认页、选项、多选、自定义输入与校验反馈。
 *
 * 行为对照规格 F-01 至 F-10 与 2.2 至 2.5：
 * - Tab/Shift+Tab 提交当前输入并切换字段，校验失败不前进；
 * - 回车选择候选项或提交文本；空格切换多选；
 * - 转义在编辑自定义项时退出编辑并保留草稿，否则取消整个表单；
 * - 提交前校验全部可见字段，只发送已回答的可见字段；
 * - 卸载时保存草稿，再次打开同一表单恢复，取用后销毁。
 */
import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/solid";
import { useTheme } from "../theme-context";
import { DialogShell } from "./dialog-shell";
import {
  answeredPayload,
  answerText,
  controlCancelAction,
  isSingleFieldAutoSubmit,
  pageLabels,
  progressLabel,
  validateAnswer,
  validateForm,
  visibleFields,
  type AnswerMap,
  type AnswerValue,
  type QuestionField,
  type QuestionForm,
  type QuestionOption,
} from "./question-model";

export interface QuestionDraftStore {
  save(id: string, answers: AnswerMap): void;
  take(id: string): AnswerMap | undefined;
}

export function createQuestionDraftStore(): QuestionDraftStore {
  const drafts = new Map<string, AnswerMap>();
  return {
    save(id, answers) {
      drafts.set(id, answers);
    },
    take(id) {
      const value = drafts.get(id);
      drafts.delete(id);
      return value;
    },
  };
}

export const questionDrafts = createQuestionDraftStore();

export interface QuestionDialogProps {
  readonly form: QuestionForm;
  readonly onSubmit: (answers: Record<string, AnswerValue>) => void;
  readonly onCancel: () => void;
  readonly initialAnswers?: AnswerMap;
  readonly drafts?: QuestionDraftStore;
  readonly width?: number;
}

function fieldOptions(field: QuestionField): readonly QuestionOption[] {
  if (field.type === "boolean") {
    return [
      { value: "true", label: "是" },
      { value: "false", label: "否" },
    ];
  }
  if (field.options !== undefined) return field.options;
  return [];
}

function isOptionField(field: QuestionField): boolean {
  return field.type === "boolean" || field.type === "select" || field.type === "multiselect";
}

export function QuestionDialog(props: QuestionDialogProps) {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const store = props.drafts ?? questionDrafts;
  const restored = store.take(props.form.id);
  const [answers, setAnswers] = createSignal<Record<string, AnswerValue>>({
    ...(props.initialAnswers ?? {}),
    ...(restored ?? {}),
  });
  const [page, setPage] = createSignal(0);
  const [cursors, setCursors] = createSignal<Record<string, number>>({});
  const [errors, setErrors] = createSignal<Record<string, string>>({});
  const [confirmedExternal, setConfirmedExternal] = createSignal<ReadonlySet<string>>(new Set());
  const [openedExternal, setOpenedExternal] = createSignal<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = createSignal<string | undefined>(undefined);

  const fields = createMemo(() => visibleFields(props.form, answers()));
  const pages = createMemo(() => pageLabels(props.form, answers()));
  const currentField = (): QuestionField | undefined => fields()[page()];
  const isSubmitPage = (): boolean => page() >= fields().length;
  const multiField = (): boolean => fields().length > 1;

  const setAnswer = (id: string, value: AnswerValue): void => {
    setAnswers((previous) => ({ ...previous, [id]: value }));
  };

  const clearError = (id: string): void => {
    setErrors((previous) => {
      if (previous[id] === undefined) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
  };

  const cursorOf = (field: QuestionField): number => {
    const count = fieldOptions(field).length;
    return Math.min(cursors()[field.id] ?? 0, Math.max(0, count - 1));
  };

  const moveOption = (delta: number): void => {
    const field = currentField();
    if (field === undefined || !isOptionField(field)) return;
    const count = fieldOptions(field).length;
    if (count === 0) return;
    setCursors((previous) => ({
      ...previous,
      [field.id]: ((cursorOf(field) + delta) % count + count) % count,
    }));
  };

  const submitAll = (): void => {
    const found = validateForm(props.form, answers(), confirmedExternal());
    const first = Object.entries(found)[0];
    if (first !== undefined) {
      setErrors(found);
      const index = fields().findIndex((field) => field.id === first[0]);
      if (index >= 0) setPage(index);
      return;
    }
    setErrors({});
    props.onSubmit(answeredPayload(props.form, answers()));
  };

  const fieldError = (field: QuestionField): string | undefined => {
    if (field.type === "external") {
      return confirmedExternal().has(field.id) ? undefined : "需要先确认外部动作";
    }
    return validateAnswer(field, answers()[field.id]);
  };

  const advance = (): void => {
    const field = currentField();
    if (field !== undefined && !isSubmitPage()) {
      const error = fieldError(field);
      if (error !== undefined) {
        setErrors((previous) => ({ ...previous, [field.id]: error }));
        return;
      }
      clearError(field.id);
    }
    if (isSingleFieldAutoSubmit(props.form, answers())) {
      submitAll();
      return;
    }
    const next = page() + 1;
    if (next >= pages().length) {
      submitAll();
      return;
    }
    setPage(next);
  };

  const toggleOption = (field: QuestionField, option: QuestionOption): void => {
    const current = answers()[field.id];
    const list = Array.isArray(current) ? current : [];
    setAnswer(
      field.id,
      list.includes(option.value)
        ? list.filter((value) => value !== option.value)
        : [...list, option.value],
    );
    clearError(field.id);
  };

  const chooseOption = (): void => {
    const field = currentField();
    if (field === undefined) return;
    const option = fieldOptions(field)[cursorOf(field)];
    if (option === undefined) return;
    if (field.type === "multiselect") {
      toggleOption(field, option);
      return;
    }
    if (option.custom === true) {
      setEditing(field.id);
      setAnswer(field.id, "");
      return;
    }
    if (field.type === "boolean") {
      setAnswer(field.id, option.value === "true");
    } else {
      setAnswer(field.id, option.value);
    }
    clearError(field.id);
    advance();
  };

  const confirmExternal = (field: QuestionField): void => {
    if (!openedExternal().has(field.id)) {
      setOpenedExternal((previous) => new Set(previous).add(field.id));
      return;
    }
    setConfirmedExternal((previous) => new Set(previous).add(field.id));
    clearError(field.id);
    const next = page() + 1;
    if (next >= pages().length) submitAll();
    else setPage(next);
  };

  const appendText = (text: string): void => {
    const field = currentField();
    if (field === undefined || isSubmitPage()) return;
    if (field.type !== "text" && field.type !== "number" && field.type !== "integer") {
      if (field.type !== "select" || editing() !== field.id) return;
    }
    const current = answers()[field.id];
    const base = typeof current === "string" ? current : "";
    setAnswer(field.id, base + text);
    clearError(field.id);
  };

  const backspace = (): void => {
    const field = currentField();
    if (field === undefined) return;
    const current = answers()[field.id];
    if (typeof current !== "string" || current.length === 0) return;
    setAnswer(field.id, current.slice(0, -1));
    clearError(field.id);
  };

  const switchPage = (delta: 1 | -1): void => {
    const field = currentField();
    if (field !== undefined) {
      const error = fieldError(field);
      if (error !== undefined) {
        setErrors((previous) => ({ ...previous, [field.id]: error }));
        return;
      }
    }
    const total = pages().length;
    setPage((value) => ((value + delta) % total + total) % total);
  };

  useKeyboard((key) => {
    if (key.eventType === "release") return;
    if (key.name === "tab") {
      key.preventDefault();
      key.stopPropagation();
      switchPage(key.shift === true ? -1 : 1);
      return;
    }
    if (key.name === "escape") {
      key.preventDefault();
      key.stopPropagation();
      if (editing() !== undefined) {
        setEditing(undefined);
        return;
      }
      props.onCancel();
      return;
    }
    if (key.ctrl === true && key.name === "c") {
      key.preventDefault();
      key.stopPropagation();
      const field = currentField();
      const current = field === undefined ? undefined : answers()[field.id];
      const text = typeof current === "string" ? current : "";
      if (controlCancelAction(text) === "clear") {
        setAnswer(field!.id, "");
      } else {
        props.onCancel();
      }
      return;
    }
    if (key.name === "up" || key.name === "down") {
      key.preventDefault();
      key.stopPropagation();
      moveOption(key.name === "down" ? 1 : -1);
      return;
    }
    if ((key.name === "j" || key.name === "k") && currentField() !== undefined && isOptionField(currentField()!)) {
      key.preventDefault();
      key.stopPropagation();
      moveOption(key.name === "j" ? 1 : -1);
      return;
    }
    if (key.name === "space") {
      const field = currentField();
      if (field !== undefined && field.type === "multiselect") {
        key.preventDefault();
        key.stopPropagation();
        const option = fieldOptions(field)[cursorOf(field)];
        if (option !== undefined) toggleOption(field, option);
      }
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      key.stopPropagation();
      if (isSubmitPage()) {
        submitAll();
        return;
      }
      const field = currentField();
      if (field === undefined) return;
      if (field.type === "external") {
        confirmExternal(field);
        return;
      }
      if (isOptionField(field) && editing() !== field.id) {
        chooseOption();
        return;
      }
      advance();
      return;
    }
    if (key.name === "backspace") {
      key.preventDefault();
      key.stopPropagation();
      backspace();
      return;
    }
    if (key.name.length === 1 && key.ctrl !== true && key.meta !== true) {
      key.preventDefault();
      key.stopPropagation();
      appendText(key.name);
    }
  });

  const decoder = new TextDecoder();
  usePaste((event) => {
    const text = decoder.decode(event.bytes).replace(/\r\n/g, "\n");
    if (text.length === 0) return;
    const field = currentField();
    if (field === undefined || isSubmitPage()) return;
    if (field.type !== "text" && field.type !== "number" && field.type !== "integer") return;
    event.preventDefault();
    appendText(text);
  });

  onCleanup(() => store.save(props.form.id, answers()));

  const optionMarker = (field: QuestionField, option: QuestionOption, index: number): string => {
    const active = index === cursorOf(field);
    if (field.type === "multiselect") {
      const list = answers()[field.id];
      const selected = Array.isArray(list) && list.includes(option.value);
      return `${active ? ">" : " "} [${selected ? "x" : " "}] ${option.label}`;
    }
    const current = answers()[field.id];
    const selected = field.type === "boolean" ? String(current === true) === option.value : current === option.value;
    return `${active ? ">" : " "} (${selected ? "●" : " "}) ${option.label}`;
  };

  const errorLine = (): string | undefined => {
    const field = currentField();
    if (field !== undefined && errors()[field.id] !== undefined) return errors()[field.id];
    return Object.values(errors())[0];
  };

  const renderField = (field: QuestionField) => (
    <box flexDirection="column">
      <text fg={theme.color("mdHeading")}>
        {`${field.label}${field.required === true ? " *" : ""}`}
      </text>
      <Show when={isOptionField(field)}>
        <For each={fieldOptions(field)}>
          {(option, index) => (
            <text
              fg={index() === cursorOf(field) ? theme.color("accent") : theme.color("text")}
              onMouseOver={() =>
                setCursors((previous) => ({ ...previous, [field.id]: index() }))
              }
              onMouseUp={() => {
                setCursors((previous) => ({ ...previous, [field.id]: index() }));
                chooseOption();
              }}
            >
              {optionMarker(field, option, index())}
            </text>
          )}
        </For>
      </Show>
      <Show when={field.type === "text" || field.type === "number" || field.type === "integer"}>
        <text fg={theme.color("accent")}>
          {`> ${String(answers()[field.id] ?? "")}${editing() === field.id ? "▌" : "▌"}`}
        </text>
        <text fg={theme.color("dim")}>{field.placeholder ?? (field.type === "text" ? "输入内容，回车确认" : "输入数字，回车确认")}</text>
      </Show>
      <Show when={field.type === "select" && editing() === field.id}>
        <text fg={theme.color("accent")}>{"> 自定义："}{String(answers()[field.id] ?? "")}▌</text>
      </Show>
      <Show when={field.type === "external"}>
        <text fg={theme.color("mdLink")}>{field.externalLink ?? "外部链接"}</text>
        <text fg={theme.color("muted")}>
          {confirmedExternal().has(field.id)
            ? "已确认"
            : openedExternal().has(field.id)
              ? "再次回车确认"
              : "回车打开链接"}
        </text>
      </Show>
    </box>
  );

  const renderSubmitPage = () => (
    <box flexDirection="column">
      <text fg={theme.color("mdHeading")}>确认提交</text>
      <For each={fields()}>
        {(field) => {
          const error = () => errors()[field.id];
          const value = () => answers()[field.id];
          return (
            <text fg={error() !== undefined ? theme.color("error") : theme.color("text")}>
              {`${field.label}：${error() ?? answerText(value())}`}
            </text>
          );
        }}
      </For>
    </box>
  );

  const narrow = (): boolean => dimensions().width < 60;

  return (
    <DialogShell
      title={props.form.title}
      width={props.width ?? (narrow() ? dimensions().width - 2 : 60)}
      padding={2}
      footer={[
        { id: "next", label: "下一项", key: "Tab" },
        { id: "back", label: "上一项", key: "Shift+Tab" },
        { id: "confirm", label: "确认", key: "Enter", group: "primary" as const },
        { id: "cancel", label: "取消", key: "Esc", group: "primary" as const },
      ]}
    >
      <Show when={multiField()}>
        <Show
          when={!narrow()}
          fallback={
            <text fg={theme.color("muted")}>
              {`${progressLabel(props.form, answers(), page()).position}  ${progressLabel(props.form, answers(), page()).completed}`}
            </text>
          }
        >
          <box flexDirection="row" gap={2}>
            <For each={pages()}>
              {(label, index) => (
                <text fg={index() === page() ? theme.color("accent") : theme.color("muted")}>
                  {`${index() === page() ? "[" : " "}${label}${index() === page() ? "]" : " "}`}
                </text>
              )}
            </For>
          </box>
        </Show>
      </Show>
      <box height={1} />
      <Show when={isSubmitPage() && multiField()} fallback={currentField() !== undefined ? renderField(currentField()!) : <text />}>
        {renderSubmitPage()}
      </Show>
      <Show when={errorLine() !== undefined}>
        <text fg={theme.color("error")}>{errorLine()}</text>
      </Show>
    </DialogShell>
  );
}
