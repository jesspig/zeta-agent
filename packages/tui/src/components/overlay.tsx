import { useTheme } from "../theme-context";
import { DialogShell } from "./dialog-shell";

interface ConfirmOverlayProps {
  readonly message: string;
  readonly onConfirm: () => void;
  readonly onCancel?: () => void;
}

export function ConfirmOverlay(props: ConfirmOverlayProps) {
  const theme = useTheme();
  return (
    <DialogShell title="确认" kind="compact">
      <text>{props.message}</text>
      <text fg={theme.color("muted")}>[Enter] 确认  [Esc] 取消</text>
    </DialogShell>
  );
}
