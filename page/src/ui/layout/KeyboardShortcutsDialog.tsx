import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Subtitle2,
  Table,
  TableBody,
  TableCell,
  TableRow,
  Tooltip,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";
import { getModifierName } from "@molcrafts/molvis-core/platform";

import { commands, formatShortcut } from "@molcrafts/molvis-stage";
import type React from "react";

interface KeyboardShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface Shortcut {
  keys: string;
  description: string;
}

/** Every command bound to a key, as the registry declares it (save, undo …). */
function commandShortcuts(): Shortcut[] {
  return commands
    .list()
    .map((name) => commands.get(name))
    .filter((spec) => spec.shortcut)
    .map((spec) => ({
      keys: formatShortcut(spec.shortcut as string),
      description: spec.title,
    }));
}

const SECTIONS: { title: string; shortcuts: Shortcut[] }[] = [
  {
    title: "Modes",
    shortcuts: [
      { keys: "1", description: "View mode (orbit/pan/zoom)" },
      { keys: "2", description: "Select mode (click atoms/bonds)" },
      { keys: "3", description: "Edit mode (add/delete atoms)" },
      { keys: "4", description: "Manipulate mode (transform)" },
      { keys: "5", description: "Measure mode (distance/angle)" },
    ],
  },
  {
    title: "Edit",
    shortcuts: [
      { keys: "Delete", description: "Delete selected" },
      { keys: "Escape", description: "Cancel tool, then return to selection" },
    ],
  },
  {
    title: "Camera",
    shortcuts: [
      { keys: "Left click + drag", description: "Orbit" },
      { keys: "Right click + drag", description: "Pan" },
      { keys: "Scroll wheel", description: "Zoom" },
    ],
  },
  {
    title: "Selection",
    shortcuts: [
      { keys: "Click", description: "Replace active region" },
      { keys: "Ctrl+Click", description: "Toggle in active region" },
      { keys: "Shift+Fence", description: "Add to active region" },
      { keys: "Ctrl+A", description: "Select all" },
      {
        keys: "Escape",
        description: "Exit fence, then clear, then pop region",
      },
    ],
  },
  {
    title: "Plugins",
    shortcuts: [
      {
        keys: "Ctrl+Shift+P",
        description: "Command palette (plugin commands)",
      },
    ],
  },
  {
    title: "Other",
    shortcuts: [{ keys: "?", description: "Show this help" }],
  },
];

export const KeyboardShortcutsDialog: React.FC<
  KeyboardShortcutsDialogProps
> = ({ open, onOpenChange }) => {
  return (
    <Dialog open={open} onOpenChange={(_, data) => onOpenChange(data.open)}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle
            action={
              <DialogTrigger action="close" disableButtonEnhancement>
                <Tooltip content="Close" relationship="label">
                  <Button appearance="subtle" icon={<DismissRegular />} />
                </Tooltip>
              </DialogTrigger>
            }
          >
            Keyboard shortcuts
          </DialogTitle>
          <DialogContent>
            {[
              { title: "Commands", shortcuts: commandShortcuts() },
              ...SECTIONS,
            ].map((section) => (
              <section key={section.title}>
                <Subtitle2 as="h3">{section.title}</Subtitle2>
                <Table aria-label={section.title} size="small">
                  <TableBody>
                    {section.shortcuts.map((shortcut) => (
                      <TableRow key={shortcut.keys}>
                        <TableCell>{shortcut.description}</TableCell>
                        <TableCell>
                          <kbd>
                            {shortcut.keys.replace("Ctrl", getModifierName())}
                          </kbd>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </section>
            ))}
          </DialogContent>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
