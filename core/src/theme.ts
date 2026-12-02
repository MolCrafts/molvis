import {
  type BrandVariants,
  createDarkTheme,
  createLightTheme,
} from "@fluentui/tokens";

const teal: BrandVariants = {
  10: "#021213",
  20: "#042124",
  30: "#053235",
  40: "#074548",
  50: "#095457",
  60: "#0a5f62",
  70: "#0b696d",
  80: "#0d7377",
  90: "#16858a",
  100: "#22979a",
  110: "#3aa9aa",
  120: "#5cbab9",
  130: "#79cecb",
  140: "#8ce0db",
  150: "#b1eeea",
  160: "#e0f5f4",
};

export const themes = {
  light: createLightTheme(teal),
  dark: {
    ...createDarkTheme(teal),
    colorBrandForeground1: teal[120],
    colorBrandForeground2: teal[130],
    colorBrandForeground2Hover: teal[140],
    colorBrandForeground2Pressed: teal[110],
    colorBrandForegroundLink: teal[120],
    colorBrandForegroundLinkHover: teal[140],
    colorBrandForegroundLinkPressed: teal[110],
    colorBrandForegroundLinkSelected: teal[120],
  },
};

export type Theme = keyof typeof themes;
export type ThemePreference = Theme | "system";
const storageKey = "molvis-theme";
const listeners = new Set<() => void>();
let media: MediaQueryList;
let preference: ThemePreference = storedPreference();

function storedPreference(): ThemePreference {
  try {
    const value = localStorage.getItem(storageKey);
    if (value === "light" || value === "dark") return value;
  } catch {
    /* An embed can deny storage. */
  }
  return "system";
}
function notify() {
  for (const listener of listeners) listener();
}
function onStorage(event: StorageEvent) {
  if (event.key === storageKey || event.key === null) {
    preference = storedPreference();
    notify();
  }
}
export function subscribeTheme(listener: () => void) {
  if (!listeners.size) {
    media = window.matchMedia("(prefers-color-scheme: dark)");
    window.addEventListener("storage", onStorage);
    media.addEventListener("change", notify);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener("storage", onStorage);
      media.removeEventListener("change", notify);
    }
  };
}
export function setTheme(next: ThemePreference) {
  preference = next;
  try {
    if (next === "system") localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, next);
  } catch {
    /* The preference remains available in memory. */
  }
  notify();
}
export const getThemePreference = () => preference;
export const systemTheme = (): Theme =>
  window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
