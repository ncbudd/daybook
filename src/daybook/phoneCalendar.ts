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
}

export const PhoneCalendar = registerPlugin<PhoneCalendarNative>('PhoneCalendar');

export const phoneCalendarAvailable = isNative;

/**
 * Turns the copy on: asks for the calendar permission, then lets the
 * background refresh fill it. False when the permission was refused.
 */
export async function enablePhoneCalendar(): Promise<boolean> {
  const status = await PhoneCalendar.requestPermission();
  if (!status.permission) return false;
  changeSettings({ phoneCalendar: true });
  // The setting reaches the native side with the sync configuration first.
  setTimeout(() => void PhoneCalendar.syncNow().catch(() => {}), 1500);
  return true;
}

/** Turns the copy off and removes it from the phone's calendar. */
export async function disablePhoneCalendar(): Promise<void> {
  changeSettings({ phoneCalendar: false });
  await PhoneCalendar.removeAll();
}

export function phoneCalendarOn(): boolean {
  return useSettings.getState().phoneCalendar;
}
