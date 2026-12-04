import {
  Button,
  ColorArea,
  ColorPicker,
  ColorSlider,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Tooltip,
} from "@fluentui/react-components";
import { useState } from "react";
import { hexToRgb, rgbToHex } from "./color_hex";

function toHsv(hex: string) {
  const [r, g, b] = hexToRgb(hex, [0, 0, 0]);
  const v = Math.max(r, g, b);
  const delta = v - Math.min(r, g, b);
  const sector =
    delta === 0
      ? 0
      : v === r
        ? (g - b) / delta
        : v === g
          ? 2 + (b - r) / delta
          : 4 + (r - g) / delta;
  return { h: (sector * 60 + 360) % 360, s: v ? delta / v : 0, v };
}

function toHex({ h, s, v }: ReturnType<typeof toHsv>) {
  const channel = (offset: number) => {
    const k = (offset + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return rgbToHex([channel(5), channel(3), channel(1)]);
}

export function ModifierColor({
  label,
  value,
  disabled,
  id,
  onChange,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  id?: string;
  onChange: (hex: string) => void;
}) {
  const [draft, setDraft] = useState(() => toHsv(value));
  return (
    <Popover
      onOpenChange={(_, data) => {
        if (data.open) setDraft(toHsv(value));
      }}
    >
      <PopoverTrigger disableButtonEnhancement>
        <Tooltip content={label} relationship="label">
          <Button
            id={id}
            disabled={disabled}
            aria-label={label}
            size="small"
            icon={
              <span
                aria-hidden
                style={{ backgroundColor: value, width: "1em", height: "1em" }}
              />
            }
          />
        </Tooltip>
      </PopoverTrigger>
      <PopoverSurface aria-label={label}>
        <ColorPicker
          color={draft}
          onColorChange={(_, { color }) => {
            setDraft(color);
            onChange(toHex(color));
          }}
        >
          <ColorArea
            inputX={{ "aria-label": "Saturation" }}
            inputY={{ "aria-label": "Brightness" }}
          />
          <ColorSlider aria-label="Hue" />
        </ColorPicker>
      </PopoverSurface>
    </Popover>
  );
}
