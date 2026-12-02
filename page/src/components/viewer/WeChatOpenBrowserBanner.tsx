import {
  Button,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Tooltip,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";

import { useState } from "react";
import { isWeChatBrowser, weChatOpenBrowserHint } from "@/lib/wechat";

const DISMISS_KEY = "molvis.wechat-banner.dismissed";

/**
 * In-WeChat guidance strip. Chat attachments cannot hand a PDB to MolVis;
 * deep links and "Open in browser" are the workable paths.
 */
export function WeChatOpenBrowserBanner(): React.ReactElement | null {
  const [dismissed, setDismissed] = useState(() => {
    if (typeof sessionStorage === "undefined") return false;
    try {
      return sessionStorage.getItem(DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  });

  if (dismissed || !isWeChatBrowser()) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // private mode
    }
  };

  return (
    <MessageBar intent="warning">
      <MessageBarBody>{weChatOpenBrowserHint()}</MessageBarBody>
      <MessageBarActions
        containerAction={
          <Tooltip content="Dismiss" relationship="label">
            <Button
              aria-label="Dismiss"
              appearance="transparent"
              icon={<DismissRegular />}
              onClick={dismiss}
            />
          </Tooltip>
        }
      />
    </MessageBar>
  );
}
