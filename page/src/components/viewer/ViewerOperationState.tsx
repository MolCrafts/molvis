import {
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Spinner,
} from "@fluentui/react-components";
import { ErrorBar } from "@/components/ErrorBar";
export type ViewerOperationPhase =
  | "loading"
  | "empty"
  | "error"
  | "disabled"
  | "running"
  | "success";

export interface ViewerOperationStateProps {
  phase: ViewerOperationPhase;
  message: string;
  detail?: string;
}

export function ViewerOperationState({
  phase,
  message,
  detail,
}: ViewerOperationStateProps) {
  if (phase === "error")
    return (
      <ErrorBar
        message={message.endsWith(".") ? message : `${message}.`}
        detail={detail}
      />
    );
  const busy = phase === "loading" || phase === "running";
  return (
    <MessageBar
      intent={phase === "success" ? "success" : "info"}
      role="status"
      icon={busy ? <Spinner size="tiny" /> : undefined}
    >
      <MessageBarBody>
        <MessageBarTitle>{message}</MessageBarTitle>
        {detail}
      </MessageBarBody>
    </MessageBar>
  );
}
