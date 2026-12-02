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
  makeStyles,
  Spinner,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ErrorBar } from "@molcrafts/ui/react-error";
import type React from "react";
import { useCallback, useState } from "react";

import { usePluginRuntimeStates } from "../hooks";
import { pluginManager } from "../manager";

const useStyles = makeStyles({
  list: {
    display: "grid",
    gap: tokens.spacingVerticalM,
  },
  item: {
    display: "grid",
    gap: tokens.spacingVerticalXS,
    overflowWrap: "anywhere",
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
  },
});

interface PluginsSectionProps {
  sectionId?: string;
}

export const PluginsSection: React.FC<PluginsSectionProps> = ({
  sectionId,
}) => {
  const styles = useStyles();
  const plugins = usePluginRuntimeStates();
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const onInstall = useCallback(async () => {
    const value = source.trim();
    if (!value) return;
    setBusy(true);
    setFormError(null);
    try {
      await pluginManager.install(value);
      setSource("");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [source]);

  return (
    <section id={sectionId}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void onInstall();
        }}
      >
        <Field
          label="Plugin source"
          hint="GitHub owner/repo with an optional @tag, or a plugin URL."
        >
          <Input
            appearance="underline"
            value={source}
            onChange={(_, data) => {
              setSource(data.value);
              setFormError(null);
            }}
            disabled={busy}
          />
        </Field>
        <Button
          type="submit"
          appearance="primary"
          disabled={busy || !source.trim()}
        >
          Install plugin
        </Button>
        {formError && (
          <ErrorBar
            sentence="Could not install the plugin."
            detail={formError}
          />
        )}
        {busy && <Spinner size="small" label="Installing plugin…" />}
      </form>
      <ul className={styles.list}>
        {plugins.map((p) => {
          const title = p.name ?? p.id ?? p.source;
          return (
            <li key={p.source} className={styles.item}>
              <Text weight="semibold">
                {title} {p.version}
              </Text>
              <Text>
                {p.source}
                {p.resolvedRef &&
                  !p.source.includes("@") &&
                  ` @${p.resolvedRef}`}
              </Text>
              {p.status === "loading" ? (
                <Spinner size="small" label={`Loading ${title}…`} />
              ) : (
                <Field label={`Enable ${title}`}>
                  <Switch
                    checked={p.enabled}
                    onChange={(_, { checked }) =>
                      void pluginManager.setEnabled(p.source, checked)
                    }
                  />
                </Field>
              )}
              {p.error && (
                <ErrorBar
                  sentence={`Could not load ${title}.`}
                  detail={p.error}
                />
              )}
              <div className={styles.actions}>
                <Button onClick={() => void pluginManager.reload(p.source)}>
                  Reload
                </Button>
                <Dialog modalType="alert">
                  <DialogTrigger disableButtonEnhancement>
                    <Button>Remove</Button>
                  </DialogTrigger>
                  <DialogSurface>
                    <DialogBody>
                      <DialogTitle>Remove {title}?</DialogTitle>
                      <DialogContent>
                        Uninstall this plugin from MolVis.
                      </DialogContent>
                      <DialogActions>
                        <DialogTrigger disableButtonEnhancement>
                          <Button>Cancel</Button>
                        </DialogTrigger>
                        <DialogTrigger disableButtonEnhancement>
                          <Button
                            appearance="primary"
                            onClick={() =>
                              void pluginManager.uninstall(p.source)
                            }
                          >
                            Remove plugin
                          </Button>
                        </DialogTrigger>
                      </DialogActions>
                    </DialogBody>
                  </DialogSurface>
                </Dialog>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
};
