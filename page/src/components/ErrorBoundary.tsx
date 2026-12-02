import { createLogger } from "@molcrafts/molvis-stage";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { ErrorBar } from "@/components/ErrorBar";

const log = createLogger("molvis-react");

interface Props {
  children?: ReactNode;
  /** Shown in the fallback and in the console tag. */
  name?: string;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    const where = this.props.name ?? "UI";
    // Native console first — a themed logger is not a substitute for DevTools.
    console.error(`[molvis-react] ${where}`, error, errorInfo.componentStack);
    log.error("Uncaught React error", error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <ErrorBar
          message={`Could not display ${this.props.name ?? "the workbench"}.`}
          detail={this.state.error?.message}
        />
      );
    }

    return this.props.children;
  }
}
