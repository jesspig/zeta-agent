import {
  type ApprovalChannel,
  type ApprovalReply,
  type ApprovalRequest,
  type ApprovalState,
} from "@zeta-agent/agent";
import { useKeyboard } from "@opentui/solid";
import { createSignal, Show, type Accessor } from "solid-js";
import { useTheme } from "./theme-context";

export type { ApprovalChannel, ApprovalRequest, ApprovalReply, ApprovalState };

/** TUI 侧审批通道：请求进入 UI，用户决定后以同一 requestId/replyId 回给 broker。 */
export interface ApprovalUiChannel {
  readonly channel: ApprovalChannel;
  readonly pending: Accessor<ApprovalRequest | undefined>;
  respond(state: ApprovalState): void;
}

export function createApprovalUiChannel(): ApprovalUiChannel {
  const [pending, setPending] = createSignal<ApprovalRequest | undefined>(undefined);
  let resolveReply: ((state: ApprovalState) => void) | undefined;
  let replySeq = 0;

  const channel: ApprovalChannel = {
    request(request, signal) {
      return new Promise<ApprovalReply>((resolve, reject) => {
        setPending(request);
        resolveReply = (state) => {
          resolveReply = undefined;
          setPending(undefined);
          resolve({
            requestId: request.requestId,
            replyId: `approval-reply-${++replySeq}`,
            state,
          });
        };
        signal?.addEventListener("abort", () => {
          if (resolveReply === undefined) return;
          resolveReply = undefined;
          setPending(undefined);
          reject(new Error("APPROVAL_CANCELLED"));
        }, { once: true });
      });
    },
  };

  return {
    channel,
    pending,
    respond(state) {
      resolveReply?.(state);
    },
  };
}

/** 与 headless/RPC 共用 control-plane 的唯一 broker 工厂，避免另建审批路径。 */
export { createSharedApproval } from "@zeta-agent/agent";

/**
 * 权限条（停靠区替换形态）：待审批时整条替换编辑器，Y 允许一次、N 拒绝；
 * 键盘事件由本组件在挂载期间独占处理，处理完毕后编辑器恢复（含草稿）。
 */
export function ApprovalOverlay(props: { readonly channel: ApprovalUiChannel }) {
  const theme = useTheme();
  useKeyboard((key) => {
    if (key.eventType === "release" || props.channel.pending() === undefined) return;
    if (key.name === "y") {
      key.preventDefault();
      key.stopPropagation();
      props.channel.respond("allowed-once");
      return;
    }
    if (key.name === "n") {
      key.preventDefault();
      key.stopPropagation();
      props.channel.respond("rejected");
    }
  });
  return (
    <Show when={props.channel.pending()}>
      {(request: () => ApprovalRequest) => (
        <box
          flexDirection="column"
          border={true}
          borderColor={theme.color("borderAccent")}
          backgroundColor={theme.color("bgAction")}
          paddingLeft={1}
          paddingRight={1}
        >
          <text fg={theme.color("text")}>{`需要确认：工具 ${request().tool}`}</text>
          <text fg={theme.color("muted")}>{request().reason ?? "此操作需要你的确认"}</text>
          <text fg={theme.color("muted")}>[Y] 允许一次  [N] 拒绝</text>
        </box>
      )}
    </Show>
  );
}
