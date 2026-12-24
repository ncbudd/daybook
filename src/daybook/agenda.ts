// Daybook (Android): the coming days for the home-screen widget and the
// morning summary. The app hands the native side its agenda whenever its data
// changes (reminders.ts scheduleNative); the background refresh keeps it up to
// date from the server in between (ReminderSyncWorker, AgendaStore.java).
//
// The morning summary is a reminder per day in the set `SUMMARY_SET`, keyed by
// its date, at the time set (MorningSummary.java writes the same set; the text
// is made on the phone when it fires).
import { addDays, format, startOfDay } from 'date-fns';
import { t } from '@/i18n';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { expandEvent } from '@/lib/ical/events';
import { mayOverlap, parseObject } from '@/lib/ical/parse';
import { readTask } from '@/lib/ical/tasks';
import { shownTitle } from '@/lib/hidden';
import { selfEmailsByAccount } from '@/lib/identity';
import type { NativeReminder } from '@/lib/nativeReminders';

export interface AgendaItem {
  title: string;
  start: number;
  end: number;
  allDay?: true;
  task?: true;
  color?: string;
  place?: string;
  /** The item's UID and whether its times name no zone (AgendaStore.Item); none for a read-only task, whose row offers no Done. */
  uid?: string;
  floating?: true;
  /** The calendar's id: what a refresh of that calendar on the phone replaces. */
  cal: string;
}

/** Days from the start of today that the agenda covers (AgendaStore.DAYS). */
export const AGENDA_DAYS = 15;
/** As AgendaStore.MAX_ITEMS. */
export const MAX_AGENDA_ITEMS = 800;

/** The calendars the agenda takes, for the widgets' choice of calendars (AgendaStore.Cal). */
export function agendaCalendars(): { id: string; name: string; color: string }[] {
  return useData
    .getState()
    .calendars.filter((c) => c.visible)
    .map((c) => ({ id: c.id, name: c.name, color: c.color ?? '' }));
}
const MAX_TEXT = 200;

/**
 * The events and open tasks of the calendars shown, from the start of today
 * for `AGENDA_DAYS` days (tasks overdue too), sorted by time.
 */
export function computeAgenda(now: Date): AgendaItem[] {
  const { accounts, calendars, objects } = useData.getState();
  const self = selfEmailsByAccount(accounts, useSettings.getState().myEmails);
  const from = startOfDay(now);
  const to = addDays(from, AGENDA_DAYS);
  const out: AgendaItem[] = [];
  for (const cal of calendars) {
    if (!cal.visible) continue;
    for (const raw of Object.values(objects[cal.id] ?? {})) {
      if (!mayOverlap(raw, from.getTime(), to.getTime())) continue;
      const obj = parseObject(raw);
      if (!obj) continue;
      if (obj.kind === 'event') {
        let occs;
        try {
          occs = expandEvent(obj, from, to, self.get(cal.accountId));
        } catch {
          continue;
        }
        for (const occ of occs) {
          if (occ.status === 'CANCELLED' || occ.selfStatus === 'DECLINED') continue;
          const item: AgendaItem = { title: clip(shownTitle(occ, t)), start: occ.start.getTime(), end: occ.end.getTime(), cal: cal.id };
          if (occ.allDay) item.allDay = true;
          if (occ.uid) item.uid = occ.uid;
          if (occ.floating) item.floating = true;
          if (cal.color) item.color = cal.color;
          if (!occ.hidden && occ.location && occ.location.length <= MAX_TEXT) item.place = occ.location;
          out.push(item);
        }
      } else if (obj.kind === 'task') {
        const task = readTask(obj);
        if (!task || task.completed || task.status === 'CANCELLED' || !task.due || task.due >= to) continue;
        const item: AgendaItem = { title: clip(task.title), start: task.due.getTime(), end: task.due.getTime(), task: true, cal: cal.id };
        if (task.dueAllDay) item.allDay = true;
        if (task.uid && !cal.readOnly) item.uid = task.uid;
        if (task.dueFloating) item.floating = true;
        if (cal.color) item.color = cal.color;
        out.push(item);
      }
    }
  }
  out.sort((a, b) => a.start - b.start || Number(!!b.allDay) - Number(!!a.allDay) || a.title.localeCompare(b.title));
  return out.slice(0, MAX_AGENDA_ITEMS);
}

function clip(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

export const SUMMARY_SET = 'daybook-summary';
/** Days ahead summaries are set for (MorningSummary.DAYS_AHEAD). */
const SUMMARY_DAYS = 7;

/** The morning summaries from `now` on, at `minutes` past midnight (MorningSummary.reminders). */
export function summaryReminders(enabled: boolean, minutes: number, now: Date): NativeReminder[] {
  if (!enabled) return [];
  const out: NativeReminder[] = [];
  const today = startOfDay(now);
  for (let i = 0; i <= SUMMARY_DAYS; i++) {
    const day = addDays(today, i);
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(minutes / 60), minutes % 60);
    if (at <= now) continue;
    out.push({ key: `${SUMMARY_SET}|${format(day, 'yyyy-MM-dd')}`, at: at.getTime(), title: 'Morning summary', body: '', floating: true });
  }
  return out;
}
