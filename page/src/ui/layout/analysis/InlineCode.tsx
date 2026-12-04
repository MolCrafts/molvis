import { makeStyles } from "@fluentui/react-components";

import type React from "react";

const useStyles = makeStyles({
  code: { wordBreak: "break-all" },
});

/**
 * Render backtick-marked identifiers in a code face.
 *
 * Core phrases its requirement reasons as plain text with markdown-style
 * backticks (`` needs `vx`, `vy`, `vz` on the `atoms` block ``) so the same
 * string can serve a rich renderer and a plain-text `title` tooltip. This
 * splits on those markers; an unpaired backtick is left as literal text.
 *
 * These appear in narrow alerts, where a long identifier would
 * otherwise push the alert into horizontal overflow.
 */
export const InlineCode: React.FC<{ text: string }> = ({ text }) => {
  const styles = useStyles();
  const parts = [];
  const identifiers = /`([^`]+)`/g;
  let offset = 0;
  for (const match of text.matchAll(identifiers)) {
    parts.push(text.slice(offset, match.index));
    parts.push(
      <code key={match.index} className={styles.code}>
        {match[1]}
      </code>,
    );
    offset = match.index + match[0].length;
  }
  return (
    <>
      {parts}
      {text.slice(offset)}
    </>
  );
};
