// Daybook (Android): the copy of the calendars in the phone's own calendar,
// which Android Auto, widgets and other apps read. The native side is
// PhoneCalendarMirror / PhoneCalendarPlugin; the background refresh
// (ReminderSyncWorker) keeps it up to date every 30 minutes and after changes.
import { registerPlugin } from '@capacitor/core';
import { isNative } from '@/lib/platform';
import { changeSettings } from '@/lib/saveFeedback';
import { useSettings } from '@/store/settings';

export interface PhoneCalendarStatus {
  permission: boolean;
  lastRun: number;
  events: number;
  lastError?: string;
}

interface PhoneCalendarNative {
  getStatus(): Promise<PhoneCalendarStatus>;
  requestPermission(): Promise<PhoneCalendarStatus>;
  syncNow(): Promise<void>;
  removeAll(): Promise<void>;
  /** Records the switch at once on the device, ahead of the configuration, so a copy run under way stops. */
  setEnabled(options: { enabled: boolean }): Promise<void>;
}

export const PhoneCalendar = registerPlugin<PhoneCalendarNative>('PhoneCalendar');

export const phoneCalendarAvailable = isNative;

/**
 * Turns the copy on: asks for the calendar permission, then lets the
 * background refresh fill it. False when the permission was refused.
 */
export async function enablePhoneCalendar(): Promise<boolean> {
  // A request that never answers (as when R8 stripped the plugin's annotations) must not leave the switch hanging.
  const status = await Promise.race([
    PhoneCalendar.requestPermission(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Android did not answer the calendar permission request. Try again, or allow Calendar in Android settings → Apps → Daybook.')), 20000)),
  ]);
  if (!status.permission) return false;
  await PhoneCalendar.setEnabled({ enabled: true });
  changeSettings({ phoneCalendar: true });
  // The setting reaches the native side with the sync configuration first.
  setTimeout(() => void PhoneCalendar.syncNow().catch(() => {}), 1500);
  return true;
}

/** Turns the copy off and removes it from the phone's calendar. */
export async function disablePhoneCalendar(): Promise<void> {
  // First on the device itself: a copy run that already started with the old configuration checks this before it writes.
  await PhoneCalendar.setEnabled({ enabled: false }).catch(() => {});
  changeSettings({ phoneCalendar: false });
  await PhoneCalendar.removeAll();
}

export function phoneCalendarOn(): boolean {
  return useSettings.getState().phoneCalendar;
}
