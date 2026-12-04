import { createLogger } from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";
import { Component, type ErrorInfo, type ReactNode } from "react";

const log = createLogger("molvis-react");

interface Props {
  children?: ReactNode;
  /** Shown in the fallback and in the console tag. */
  name?: string;
}

interface State {
  diagnostic: string | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    diagnostic: null,
  };

  public static getDerivedStateFromError(error: unknown): State {
    return {
      diagnostic:
        error instanceof Error ? error.message || error.name : String(error),
    };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    const where = this.props.name ?? "UI";
    // Native console first — a themed logger is not a substitute for DevTools.
    console.error(`[molvis-react] ${where}`, error, errorInfo.componentStack);
    log.error("Uncaught React error", error, errorInfo);
  }

  public render() {
    if (this.state.diagnostic !== null) {
      return (
        <ErrorBar
          sentence={`Could not display ${this.props.name ?? "the workbench"}.`}
          detail={this.state.diagnostic}
        />
      );
    }

    return this.props.children;
  }
}
