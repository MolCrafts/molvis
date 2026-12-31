import { describe, expect, it } from "@rstest/core";
import { connectionUrl, parseConnectionUrl } from "@/lib/connection-url";

describe("connection URL", () => {
  it("shows a Python-opened connection with the token Reconnect needs", () => {
    // A page opened by Python holds its token apart from the socket URL.
    // Reconnect re-parses the URL the panel shows; without the token in it,
    // the hello is rejected by the controller.
    const shown = connectionUrl({
      wsUrl: "ws://localhost:8765/ws",
      token: "secret",
      session: "chain",
    });

    expect(parseConnectionUrl(shown)).toEqual({
      wsUrl: "ws://localhost:8765/ws",
      token: "secret",
      session: "chain",
    });
  });

  it("keeps the token out of the socket URL that labels the Session row", () => {
    const target = parseConnectionUrl(
      "ws://localhost:8765/ws?token=secret&session=chain",
    );

    expect(target).toEqual({
      wsUrl: "ws://localhost:8765/ws",
      token: "secret",
      session: "chain",
    });
  });
});
