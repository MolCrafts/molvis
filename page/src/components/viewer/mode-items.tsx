import {
  ArrowMoveRegular,
  CursorRegular,
  EditRegular,
  EyeRegular,
  RulerRegular,
} from "@fluentui/react-icons";
import { KEY_TO_MODE } from "@molcrafts/molvis-stage";
import type React from "react";
export interface ModeTab {
  value: string;
  label: string;
  icon: React.ReactElement;
  order: number;
  shortcut?: string;
}
export const builtinModes: ModeTab[] = [
  { value: "view", label: "View", icon: <EyeRegular />, order: 0 },
  { value: "select", label: "Select", icon: <CursorRegular />, order: 10 },
  { value: "edit", label: "Edit", icon: <EditRegular />, order: 20 },
  { value: "measure", label: "Measure", icon: <RulerRegular />, order: 30 },
  {
    value: "manipulate",
    label: "Move",
    icon: <ArrowMoveRegular />,
    order: 40,
  },
].map((mode) => ({
  ...mode,
  shortcut: Object.entries(KEY_TO_MODE).find(
    ([, value]) => value === mode.value,
  )?.[0],
}));
