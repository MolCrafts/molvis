import {
  Button,
  Input,
  makeStyles,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { WandRegular } from "@fluentui/react-icons";
import { SmilesIr } from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";
import type React from "react";
import { useState } from "react";

const useStyles = makeStyles({
  column: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalXS,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
  },
  input: {
    height: "24px",
    flex: "1",
    minWidth: "0px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontFamily: tokens.fontFamilyMonospace,
  },
  button: { flexShrink: "0" },
});

interface SmilesInputProps {
  onParsed: (smiles: string) => void;
  disabled?: boolean;
}

export const SmilesInput: React.FC<SmilesInputProps> = ({
  onParsed,
  disabled,
}) => {
  const styles = useStyles();

  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleParse = () => {
    const trimmed = value.trim();
    if (!trimmed) return;

    try {
      const ir = SmilesIr.parse(trimmed);
      ir.free();
      setError(null);
      onParsed(trimmed);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleParse();
    }
  };

  return (
    <div className={styles.column}>
      <div className={styles.row}>
        <Input
          appearance="underline"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={handleKeyDown}
          placeholder="CCO"
          className={styles.input}
          aria-label="SMILES string"
          disabled={disabled}
        />
        <Tooltip content="Parse SMILES and place" relationship="label">
          <Button
            icon={<WandRegular />}
            className={styles.button}
            onClick={handleParse}
            disabled={disabled || !value.trim()}
            appearance="subtle"
            size="small"
          />
        </Tooltip>
      </div>

      {error && (
        <ErrorBar
          sentence="Could not parse the SMILES string."
          detail={error}
        />
      )}
    </div>
  );
};
