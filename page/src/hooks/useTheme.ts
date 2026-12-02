import {
  getThemePreference,
  setTheme,
  subscribeTheme,
  systemTheme,
  type Theme,
  themes,
} from "@molcrafts/molvis-core/theme";
import { createContext, useContext, useSyncExternalStore } from "react";

export type { Theme, ThemePreference } from "@molcrafts/molvis-core/theme";
export const HostTheme = createContext<Theme | undefined>(undefined);
export function useTheme() {
  const choice = useSyncExternalStore(subscribeTheme, getThemePreference);
  const system = useSyncExternalStore(subscribeTheme, systemTheme);
  const host = useContext(HostTheme);
  const theme = choice === "system" ? (host ?? system) : choice;
  return { theme, providerTheme: themes[theme], preference: choice, setTheme };
}
