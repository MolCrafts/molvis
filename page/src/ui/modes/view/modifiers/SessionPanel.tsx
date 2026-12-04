import {
  Button,
  Input,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  LinkDismissRegular,
  LinkRegular,
  SpinnerIosRegular,
} from "@fluentui/react-icons";
import type { Session } from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";
import type React from "react";
import { useEffect, useState } from "react";

import {
  type BackendStatus,
  type BackendTarget,
  useBackendConnection,
} from "@/hooks/useBackendConnection";

const useStyles = makeStyles({
  text: { color: tokens.colorNeutralForeground2 },
  text2: { color: tokens.colorStatusSuccessForeground1 },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  icon: { height: "12px", width: "12px" },
  icon2: {
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    padding: tokens.spacingHorizontalS,
  },
  input: {
    height: "24px",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  truncated: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  row3: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    paddingTop: tokens.spacingVerticalXS,
  },
  button: { flex: "1" },
});

function StatusBadge({ status }: { status: Exclude<BackendStatus, "error"> }) {
  const styles = useStyles();

  const STATUS_COPY: Record<
    typeof status,
    { label: string; className: string }
  > = {
    idle: { label: "Not connected", className: styles.text },
    connecting: { label: "Connecting…", className: styles.text },
    connected: {
      label: "Connected",
      className: styles.text2,
    },
  };

  const { label, className } = STATUS_COPY[status];
  const Icon =
    status === "connecting"
      ? SpinnerIosRegular
      : status === "connected"
        ? LinkRegular
        : LinkDismissRegular;
  return (
    <div className={mergeClasses(styles.row, className)} aria-live="polite">
      <Icon
        className={mergeClasses(
          styles.icon,
          status === "connecting" ? styles.icon2 : undefined,
        )}
      />
      <span>{label}</span>
    </div>
  );
}

/**
 * Parse a pasted URL of the form ``ws://host:port/ws?token=…&session=…``
 * into a {@link BackendTarget}. Token and session are pulled out of the query
 * string so the browser's hello frame sends them in the right shape; the
 * socket URL keeps the query (harmless) so copy/paste stays idempotent.
 */
function parseConnectionUrl(raw: string): BackendTarget | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed)
    return { error: "Paste the ws:// URL from your Python script." };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: "Not a valid URL." };
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    return { error: "URL must use ws:// or wss://" };
  }
  return {
    wsUrl: trimmed,
    token: parsed.searchParams.get("token") ?? undefined,
    session: parsed.searchParams.get("session") ?? undefined,
  };
}

interface SessionPanelProps {
  /** The row this panel belongs to. Absent while nothing is connected. */
  modifier?: Session;
}

/**
 * Properties panel for the controller {@link Session} row.
 *
 * This used to be a section in the settings dialog. It moved because settings
 * are preferences and this is a live resource with a status — it grew a
 * connection state badge, which is the tell. It now sits where every other
 * live thing sits: as a row in the pipeline list.
 *
 * The connection lifecycle still belongs to `useBackendConnection`, not to
 * this component or to the `Session` entry: a Jupyter page is connected from
 * URL parameters before any of this renders.
 */
export const SessionPanel: React.FC<SessionPanelProps> = () => {
  const styles = useStyles();

  const conn = useBackendConnection();
  const [urlText, setUrlText] = useState<string>(() => conn.wsUrl ?? "");
  const [parseError, setParseError] = useState<string | null>(null);

  useEffect(() => {
    setUrlText(conn.wsUrl ?? "");
  }, [conn.wsUrl]);

  const onConnect = () => {
    const parsed = parseConnectionUrl(urlText);
    if ("error" in parsed) {
      setParseError(parsed.error);
      return;
    }
    setParseError(null);
    conn.connect(parsed);
  };

  const shownError = parseError ?? conn.error;

  return (
    <div className={styles.content}>
      {!parseError && conn.status !== "error" && (
        <StatusBadge status={conn.status} />
      )}

      <Input
        appearance="underline"
        id="session-url"
        className={styles.input}
        placeholder="ws://…/ws?token=…&session=…"
        aria-label="Controller WebSocket URL"
        value={urlText}
        onChange={(e) => {
          setUrlText(e.target.value);
          if (parseError) setParseError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") onConnect();
        }}
      />

      {conn.session ? <p className={styles.truncated}>{conn.session}</p> : null}

      {shownError && (
        <ErrorBar
          sentence="Could not connect to the controller."
          detail={shownError}
        />
      )}

      <div className={styles.row3}>
        <Button
          className={styles.button}
          onClick={onConnect}
          disabled={urlText.trim().length === 0 || conn.status === "connecting"}
          appearance="primary"
          size="small"
        >
          {conn.status === "connected" ? "Reconnect" : "Connect"}
        </Button>
        <Button
          onClick={() => {
            setUrlText("");
            conn.disconnect();
          }}
          disabled={conn.status === "idle"}
          appearance="secondary"
          size="small"
        >
          Disconnect
        </Button>
      </div>
    </div>
  );
};
