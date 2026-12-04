/**
 * Client platform detection for open-structure / PWA guidance copy.
 * Pure UA helpers — no React, safe for unit tests.
 */

import { isWeChatBrowser, isWeChatIOS } from "./wechat";

export type ClientPlatform =
  | "wechat-ios"
  | "wechat-android"
  | "ios"
  | "android"
  | "desktop";

export function detectClientPlatform(
  userAgent: string = typeof navigator !== "undefined"
    ? navigator.userAgent
    : "",
): ClientPlatform {
  if (isWeChatIOS(userAgent)) return "wechat-ios";
  if (isWeChatBrowser(userAgent)) return "wechat-android";
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "ios";
  if (/Android/i.test(userAgent)) return "android";
  return "desktop";
}

/** Chromium desktop File Handling (“Open with MolVis”). */
export function supportsFileHandlers(
  platform: ClientPlatform = detectClientPlatform(),
): boolean {
  return platform === "desktop";
}

/** Android Web Share Target (“Share → MolVis”). */
export function supportsShareTarget(
  platform: ClientPlatform = detectClientPlatform(),
): boolean {
  return platform === "android";
}

/** iOS Safari “Add to Home Screen” tip (no beforeinstallprompt). */
export function iosAddToHomeHint(): string {
  return "Safari: tap Share → Add to Home Screen.";
}
