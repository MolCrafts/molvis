import type { BackendTarget } from "@/hooks/useBackendConnection";

/**
 * Parse a pasted URL of the form ``ws://host:port/ws?token=…&session=…``
 * into a {@link BackendTarget}. Token and session are pulled out of the query
 * string so the browser's hello frame sends them in the right shape, and the
 * socket URL is kept without them: it labels the Session row, where a token
 * does not belong. {@link connectionUrl} puts them back for display, so
 * copy/paste stays idempotent.
 */
export function parseConnectionUrl(
  raw: string,
): BackendTarget | { error: string } {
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
  const token = parsed.searchParams.get("token") ?? undefined;
  const session = parsed.searchParams.get("session") ?? undefined;
  parsed.searchParams.delete("token");
  parsed.searchParams.delete("session");
  return { wsUrl: parsed.toString(), token, session };
}

/**
 * The current connection as one pasteable URL, token and session included —
 * the inverse of {@link parseConnectionUrl}. A page opened by Python holds its
 * token apart from the socket URL; showing the bare URL made Reconnect send a
 * hello without the token, which the controller rejects.
 */
export function connectionUrl(conn: {
  wsUrl: string | null;
  token: string | null;
  session: string | null;
}): string {
  if (!conn.wsUrl) return "";
  const url = new URL(conn.wsUrl);
  if (conn.token) url.searchParams.set("token", conn.token);
  if (conn.session) url.searchParams.set("session", conn.session);
  return url.toString();
}
