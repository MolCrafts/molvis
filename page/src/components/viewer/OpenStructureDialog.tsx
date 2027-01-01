import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Field,
  Input,
} from "@fluentui/react-components";

import { useState } from "react";
import { resolveOpenInput } from "@/lib/open-structure";

export interface OpenStructureRequest {
  filename: string;
  url: string;
}

interface OpenStructureDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (request: OpenStructureRequest) => void;
}

/**
 * Paste a PDB id or a public structure URL.
 */
export function OpenStructureDialog({
  open,
  onOpenChange,
  onSubmit,
}: OpenStructureDialogProps): React.ReactElement {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submitLoad = () => {
    let resolved: OpenStructureRequest | null;
    try {
      resolved = resolveOpenInput(value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    if (!resolved) {
      setError("Use a 4-character PDB id (1CRN) or a file URL");
      return;
    }
    onSubmit(resolved);
    setValue("");
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(_, data) => onOpenChange(data.open)}>
      <DialogSurface>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submitLoad();
          }}
        >
          <DialogBody>
            <DialogTitle>Open structure</DialogTitle>
            <DialogContent>
              <Field
                label="PDB ID or URL"
                hint="Enter an RCSB identifier or a public file URL."
                validationMessage={error ?? undefined}
              >
                <Input
                  appearance="underline"
                  value={value}
                  onChange={(_, data) => {
                    setValue(data.value);
                    setError(null);
                  }}
                  placeholder="1CRN or https://…"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </Field>
            </DialogContent>
            <DialogActions>
              <DialogTrigger disableButtonEnhancement>
                <Button type="button">Cancel</Button>
              </DialogTrigger>
              <Button type="submit" appearance="primary">
                Load
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}
