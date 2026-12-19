// Daybook (Android): updates from updates.ncbudd.org/daybook (AppUpdatePlugin).
import { registerPlugin } from '@capacitor/core';
import { deviceStorage } from '@/daybook/device';
import { isNative } from '@/lib/platform';

export interface UpdateInfo {
  available: boolean;
  installedCode: number;
  installedName: string;
  versionCode: number;
  versionName: string;
  notes: string;
  url: string;
  sha256: string;
  size: number;
}

interface AppUpdateNative {
  check(): Promise<UpdateInfo>;
  install(options: { url: string; sha256: string }): Promise<void>;
}

export const AppUpdate = registerPlugin<AppUpdateNative>('AppUpdate');

export const updatesAvailable = isNative;

const LAST_CHECK_KEY = 'daybook.updateCheckedAt';
/** The app looks for an update when it starts, at most this often. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** Whether the start-up check is due (once per CHECK_EVERY_MS). */
export function checkDue(now = Date.now()): boolean {
  try {
    const last = Number(deviceStorage().getItem(LAST_CHECK_KEY) ?? 0);
    return !(last > 0 && now - last < CHECK_EVERY_MS);
  } catch {
    return true;
  }
}

export function noteChecked(now = Date.now()): void {
  try {
    deviceStorage().setItem(LAST_CHECK_KEY, String(now));
  } catch {
    /* checked again next start */
  }
}

export function formatSize(bytes: number): string {
  return bytes > 0 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : '';
}
