import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { ZetaApp } from "./runtime"
import { createSignal, type EventSource } from "./signal"

type Setup = Awaited<ReturnType<typeof testRender>>
type Step =
  | { readonly type: "type"; readonly text: string }
  | { readonly type: "keys"; readonly keys: string[] }
  | { readonly type: "frame"; readonly contains?: string; readonly notContains?: string }
  | { readonly type: "resize"; readonly width: number; readonly height: number }
  | { readonly type: "expect"; readonly run: () => void }

async function runSteps(setup: Setup, steps: readonly Step[]): Promise<void> {
  for (const step of steps) {
    if (step.type === "type") setup.mockInput.typeText(step.text)
    else if (step.type === "keys") {
      for (const key of step.keys) {
        if (key === "enter") setup.mockInput.pressEnter()
        else if (key === "escape") setup.mockInput.pressEscape()
        else if (key === "ctrl-c") setup.mockInput.pressCtrlC()
        else if (key === "ctrl-f") await setup.mockInput.pressKeys(["\x06"], 30)
        else if (key === "ctrl-p") setup.mockInput.pressKey("p" as never, { ctrl: true } as never)
        else if (key === "alt-enter") setup.mockInput.pressEnter({ meta: true })
        else if (key === "ctrl-g") setup.mockInput.pressKey("g" as never, { ctrl: true } as never)
        else if (key === "ctrl-x") await setup.mockInput.pressKeys(["\x18"], 30)
        else if (key === "tab") setup.mockInput.pressTab()
        else if (key === "down" || key === "up" || key === "left" || key === "right") setup.mockInput.pressArrow(key)
        else await setup.mockInput.pressKeys([key], 30)
      }
    }
    else if (step.type === "resize") { setup.resize(step.width, step.height); await setup.renderOnce() }
    else if (step.type === "expect") step.run()
    else {
      await setup.waitForFrame(
        (frame) =>
          (step.contains === undefined || frame.includes(step.contains)) &&
          (step.notContains === undefined || !frame.includes(step.notContains)),
        { maxPasses: 200 },
      )
    }
  }
}

function source(): { source: EventSource; emit: (event: unknown) => void } {
  const signal = createSignal<unknown>(null)
  return {
    source: {
      subscribe(listener) {
        return signal.subscribe((event) => {
          if (event !== null) listener(event as never)
        })
      },
    },
    emit: (event) => signal.set(event),
  }
}

const CASES: readonly {
  readonly id: string
  readonly ac: string
  readonly title: string
  readonly steps: (ctx: { submitted: string[]; emit: (event: unknown) => void }) => readonly Step[]
}[] = [
  {
    id: "AC-04-01", ac: "AC-04", title: "输入文本并回车提交给宿主",
    steps: ({ submitted }) => [
      { type: "type", text: "你好" },
      { type: "keys", keys: ["enter"] },
      { type: "expect", run: () => expect(submitted).toEqual(["你好"]) },
    ],
  },
  {
    id: "AC-03-01", ac: "AC-03", title: "/help 打开帮助，Esc 关闭",
    steps: () => [
      { type: "type", text: "/help" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "快捷键" },
      { type: "keys", keys: ["\x1b"] },
      { type: "frame", notContains: "快捷键" },
    ],
  },
  {
    id: "AC-03-02", ac: "AC-03", title: "/models 打开模型选择，Esc 关闭",
    steps: () => [
      { type: "type", text: "/models" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "模型" },
      { type: "keys", keys: ["\x1b"] },
      { type: "frame", notContains: "选择模型" },
    ],
  },
  {
    id: "AC-07-01", ac: "AC-07", title: "流式消息进入转录并保留最终内容",
    steps: ({ emit }) => [
      { type: "expect", run: () => emit({ type: "message_start", message: { role: "assistant", content: "流式" } }) },
      { type: "expect", run: () => emit({ type: "message_end", message: { role: "assistant", content: "流式消息完成" } }) },
      { type: "frame", contains: "流式消息完成" },
    ],
  },
  {
    id: "AC-03-03", ac: "AC-03", title: "/themes 打开主题选择，Esc 关闭",
    steps: () => [
      { type: "type", text: "/themes" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "主题" },
      { type: "keys", keys: ["escape"] },
      { type: "frame", notContains: "选择主题" },
    ],
  },
  {
    id: "AC-05-01", ac: "AC-05", title: "/settings 打开设置，Esc 关闭",
    steps: () => [
      { type: "type", text: "/settings" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "设置" },
      { type: "keys", keys: ["escape"] },
      { type: "frame", notContains: "设置项" },
    ],
  },
  {
    id: "AC-07-02", ac: "AC-07", title: "/find 打开并关闭查找栏",
    steps: ({ emit }) => [
      { type: "expect", run: () => emit({ type: "message_start", message: { role: "assistant", content: "会话" } }) },
      { type: "expect", run: () => emit({ type: "message_end", message: { role: "assistant", content: "会话已建立" } }) },
      { type: "frame", contains: "会话已建立" },
      { type: "type", text: "/find" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "查找:" },
      { type: "keys", keys: ["escape"] },
      { type: "frame", notContains: "查找:" },
    ],
  },
  {
    id: "AC-03-05", ac: "AC-03", title: "/rename 修改当前标签标题",
    steps: ({ emit }) => [
      { type: "expect", run: () => emit({ type: "message_start", message: { role: "assistant", content: "会话" } }) },
      { type: "expect", run: () => emit({ type: "message_end", message: { role: "assistant", content: "会话已建立" } }) },
      { type: "frame", contains: "会话已建立" },
      { type: "type", text: "/rename 重命名探针" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "重命名探针" },
    ],
  },
  {
    id: "AC-03-06", ac: "AC-03", title: "/status 打开服务状态并 Esc 关闭",
    steps: () => [
      { type: "type", text: "/status" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "服务状态" },
      { type: "keys", keys: ["\x1b"] },
      { type: "frame", notContains: "服务状态" },
    ],
  },
  {
    id: "AC-03-07", ac: "AC-03", title: "/debug 打开调试信息并回车关闭",
    steps: () => [
      { type: "type", text: "/debug" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "调试信息" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", notContains: "调试信息" },
    ],
  },
  {
    id: "AC-07-03", ac: "AC-07", title: "ctrl+f 打开查找并输入查询",
    steps: ({ emit }) => [
      { type: "expect", run: () => emit({ type: "message_start", message: { role: "assistant", content: "会话" } }) },
      { type: "expect", run: () => emit({ type: "message_end", message: { role: "assistant", content: "会话已建立" } }) },
      { type: "frame", contains: "会话已建立" },
      { type: "keys", keys: ["ctrl-f"] },
      { type: "frame", contains: "查找:" },
      { type: "type", text: "hello" },
      { type: "frame", contains: "查找: hello" },
      { type: "keys", keys: ["escape"] },
      { type: "frame", notContains: "查找:" },
    ],
  },
  {
    id: "AC-05-02", ac: "AC-05", title: "/connect 打开连接对话框，Esc 关闭",
    steps: () => [
      { type: "type", text: "/connect" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "连接 API" },
      { type: "keys", keys: ["\x1b"] },
      { type: "frame", notContains: "连接 API" },
    ],
  },
  {
    id: "AC-05-03", ac: "AC-05", title: "ctrl+p 打开命令面板，Esc 关闭",
    steps: () => [
      { type: "keys", keys: ["ctrl-p"] },
      { type: "frame", contains: "命令面板" },
      { type: "keys", keys: ["\x1b"] },
      { type: "frame", notContains: "命令面板" },
    ],
  },
  {
    id: "AC-05-04", ac: "AC-05", title: "ctrl+g 打开确认框，Esc 关闭",
    steps: () => [
      { type: "keys", keys: ["ctrl-g"] },
      { type: "frame", contains: "确定退出" },
      { type: "keys", keys: ["\x1b"] },
      { type: "frame", notContains: "确定退出" },
    ],
  },
  {
    id: "AC-04-02", ac: "AC-04", title: "暂存草稿后取回",
    steps: () => [
      { type: "type", text: "草稿abc" },
      { type: "frame", contains: "草稿abc" },
      { type: "keys", keys: ["ctrl-p"] },
      { type: "frame", contains: "命令面板" },
      { type: "type", text: "stash" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", notContains: "草稿abc" },
      { type: "type", text: "/stash-pop" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "草稿abc" },
    ],
  },
  {
    id: "AC-04-05", ac: "AC-04", title: "/stash-list 打开暂存列表并 Esc 关闭",
    steps: () => [
      { type: "type", text: "草稿abc" },
      { type: "frame", contains: "草稿abc" },
      { type: "keys", keys: ["ctrl-p"] },
      { type: "frame", contains: "命令面板" },
      { type: "type", text: "stash" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", notContains: "草稿abc" },
      { type: "type", text: "/stash-list" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "暂存草稿" },
      { type: "keys", keys: ["\x1b"] },
      { type: "frame", notContains: "暂存草稿" },
    ],
  },

  {
    id: "AC-03-10", ac: "AC-03", title: "/rename 空标题自动生成",
    steps: ({ emit }) => [
      { type: "expect", run: () => emit({ type: "message_start", message: { role: "assistant", content: "会话" } }) },
      { type: "expect", run: () => emit({ type: "message_end", message: { role: "assistant", content: "会话已建立" } }) },
      { type: "frame", contains: "会话已建立" },
      { type: "type", text: "/rename" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "已自动生成标题" },
    ],
  },
  {
    id: "AC-07-04", ac: "AC-07", title: "/timeline 打开会话时间线并 Esc 关闭",
    steps: ({ emit }) => [
      { type: "type", text: "开局" },
      { type: "keys", keys: ["enter"] },
      { type: "expect", run: () => emit({ type: "message_start", message: { role: "assistant", content: "会话" } }) },
      { type: "expect", run: () => emit({ type: "message_end", message: { role: "assistant", content: "会话已建立" } }) },
      { type: "frame", contains: "会话已建立" },
      { type: "type", text: "/timeline" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "会话时间线" },
      { type: "keys", keys: ["\x1b"] },
      { type: "frame", notContains: "会话时间线" },
    ],
  },
  {
    id: "AC-04-07", ac: "AC-04", title: "Alt+Enter 排队后 /queue 打开队列列表",
    steps: () => [
      { type: "type", text: "排队一问" },
      { type: "keys", keys: ["alt-enter"] },
      { type: "frame", notContains: "排队一问" },
      { type: "type", text: "/queue" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "排队提示词" },
      { type: "keys", keys: ["\x1b"] },
      { type: "frame", notContains: "排队提示词" },
    ],
  },
  {
    id: "AC-03-09", ac: "AC-03", title: "/skills 选择技能并插入提及",
    steps: () => [
      { type: "type", text: "/skills" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "技能" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "@alpha-skill" },
    ],
  },
  {
    id: "AC-03-08", ac: "AC-03", title: "/sessions 打开会话列表并 Esc 关闭",
    steps: ({ emit }) => [
      { type: "expect", run: () => emit({ type: "message_start", message: { role: "assistant", content: "会话" } }) },
      { type: "expect", run: () => emit({ type: "message_end", message: { role: "assistant", content: "会话已建立" } }) },
      { type: "frame", contains: "会话已建立" },
      { type: "type", text: "/sessions" },
      { type: "keys", keys: ["enter"] },
      { type: "frame", contains: "会话列表" },
      { type: "keys", keys: ["\x1b"] },
      { type: "frame", notContains: "会话列表" },
    ],
  },
  {
    id: "AC-04-03", ac: "AC-04", title: "leader 序列打开帮助时末键不落入草稿",
    steps: () => [
      { type: "type", text: "draft" },
      { type: "frame", contains: "draft" },
      { type: "keys", keys: ["ctrl-x", "h"] },
      { type: "frame", contains: "快捷键" },
      { type: "frame", notContains: "drafth" },
    ],
  },
  {
    id: "AC-21-01", ac: "AC-21", title: "窄屏与宽屏切换后内容仍可见",
    steps: () => [
      { type: "resize", width: 44, height: 20 },
      { type: "frame", contains: "zeta" },
      { type: "resize", width: 120, height: 40 },
      { type: "frame", contains: "zeta" },
    ],
  },
]

for (const item of CASES) {
  test(item.id + " " + item.title, async () => {
    const submitted: string[] = []
    const events = source()
    const setup = await testRender(
      () => (
        <ZetaApp
          title="zeta"
          messages={[]}
          source={events.source}
          resources={{ skills: ["alpha-skill", "beta-skill"] }}
          onPush={() => {}}
          onSubmit={(text) => { submitted.push(text) }}
          onExit={() => {}}
        />
      ),
      { width: 80, height: 24 },
    )
    try {
      await setup.renderOnce()
      await runSteps(setup, item.steps({ submitted, emit: events.emit }))
    } finally {
      setup.renderer.destroy()
    }
  })
}
