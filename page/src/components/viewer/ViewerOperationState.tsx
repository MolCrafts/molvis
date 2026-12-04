import {
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Spinner,
} from "@fluentui/react-components";
import { ErrorBar } from "@molcrafts/ui/react-error";
import type { ViewerOperationFeedback } from "@/hooks/useViewerOperation";

type ViewerOperationStateProps =
  | ViewerOperationFeedback
  | {
      phase: "loading" | "empty" | "disabled";
      message: string;
      detail?: string;
    };

export function ViewerOperationState(feedback: ViewerOperationStateProps) {
  const { phase, message, detail } = feedback;
  if (phase === "error")
    return (
      <ErrorBar
        sentence={message.endsWith(".") ? message : `${message}.`}
        explanation={feedback.explanation}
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
