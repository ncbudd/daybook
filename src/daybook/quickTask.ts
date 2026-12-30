// Daybook: a task from one quick-add line, shared by the quick add dialog and
// the tasks panel add line:
//   #home                the task list named (matched like calendars)
//   every fri / 1st ...  the same repeat phrases and "until" end as events
//   tomorrow 3pm !15m !! date, time, reminders and priority (via quickParse,
//                        with parseQuickEvent fallback when enabled)
import type { RecurrenceRule } from '@/lib/ical/types';
import { quickParse, spellTimes, takeReminders } from '@/lib/quickParse';
import { parseQuickEvent } from './quickEvent';
import { endAfterStart, extractRepeat, firstMatchingDay, hasSpecificDay, matchCalendar, repeatRule, type QuickRepeat } from './quickTokens';

const TASK_PREFIX = /^\s*(?:to-?do|task):\s*/i;
const squeeze = (s: string) => s.replace(/\s+/g, ' ');
const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** Whether the line starts with "todo:", "to-do:" or "task:" (any case). */
export function hasTaskPrefix(input: string): boolean {
  return TASK_PREFIX.test(input);
}

/** Removes a leading "todo:", "to-do:" or "task:" prefix. */
export function stripTaskPrefix(input: string): string {
  return input.replace(TASK_PREFIX, '');
}

export interface QuickTaskOptions {
  /** Fall back to `parseQuickEvent` (without place reading) when `quickParse` finds no date. Default true. */
  eventFallback?: boolean;
  /** Keep an unknown `#name` in the title instead of reporting `unknownList`. Default false. */
  keepUnknownList?: boolean;
}

export interface QuickTask {
  title: string;
  due?: Date;
  /** Whether `due` has a time of day. */
  timed: boolean;
  /** 0 = none, 1 = high, 5 = medium, 9 = low (RFC 5545). */
  priority: number;
  /** Reminder offsets in minutes before `due`. */
  alarms: number[];
  /** Task list matched by `#name`, if any. */
  list?: { id: string; name: string };
  /** What followed `#`, as typed. */
  listQuery?: string;
  /** A `#name` that matched no task list (when `keepUnknownList` is false). */
  unknownList?: string;
  repeat?: QuickRepeat;
  rrule?: RecurrenceRule;
}

/** Reads a quick-add task line into title, list, due date/time, repeat, reminders and priority. */
export function parseQuickTask(
  input: string,
  lists: readonly { id: string; name: string }[],
  now = new Date(),
  options?: QuickTaskOptions,
): QuickTask {
  const eventFallback = options?.eventFallback ?? true;
  const keepUnknownList = options?.keepUnknownList ?? false;
  let text = spellTimes(` ${squeeze(stripTaskPrefix(input).trim())} `);
  let listQuery: string | undefined;
  let match: { id: string; name: string } | undefined;

  text = text.replace(/(?<=\s)#(\p{L}[\p{L}\p{N}_-]*)(?=\s)/giu, (all, name: string) => {
    if (keepUnknownList) {
      const found = matchCalendar(name, lists);
      if (!found) return all;
      match ??= found;
      listQuery ??= name;
      return '';
    }
    listQuery ??= name;
    return '';
  });
  if (!keepUnknownList && listQuery) match = matchCalendar(listQuery, lists);

  // `keepSingleDay = false` so a repeat without an explicit date can start today.
  const rep = extractRepeat(text, now, false);
  let repeat = rep.repeat;
  const textWithReminders = squeeze(rep.text).trim();

  // Take reminders once so they also work when the due date comes from the event fallback or a repeat.
  const reminders = takeReminders(` ${textWithReminders} `);
  const cleaned = squeeze(reminders.text).trim();
  const parsed = quickParse(cleaned, now);
  let title = parsed.title;
  let due = parsed.due;
  let timed = !!parsed.timed;
  let priority = parsed.priority ?? 0;
  let explicitDate = !!due;

  if (!due && eventFallback && title) {
    const out: { date: Date | null; title: string } = { date: null, title: '' };
    const ev = parseQuickEvent(title, now, 60, out, { places: false, urls: false });
    if (ev.understood) {
      title = ev.title;
      due = ev.start;
      timed = !ev.allDay;
      explicitDate = !!out.date;
    }
  }

  if (repeat) {
    if (!due) {
      due = firstMatchingDay(repeat, day0(now));
      timed = false;
    } else if (!explicitDate && hasSpecificDay(repeat)) {
      const day = firstMatchingDay(repeat, day0(due));
      due = new Date(day.getFullYear(), day.getMonth(), day.getDate(), due.getHours(), due.getMinutes());
    }
  }

  const ended = endAfterStart(repeat, rep.untilText, due ?? day0(now));
  repeat = ended.repeat;

  let alarms: number[] = [];
  if (reminders.found.length) {
    if (due) {
      const ahead = (minutes: number) => timed || due.getTime() - minutes * 60000 > now.getTime();
      alarms = reminders.found.filter((r) => ahead(r.minutes)).map((r) => r.minutes);
      const left = reminders.found.filter((r) => !ahead(r.minutes)).map((r) => r.written);
      if (left.length) title = [title, ...left].filter(Boolean).join(' ');
    } else {
      // No due date: keep reminders where they stood in the title, matching quickParse.
      const plain = quickParse(textWithReminders, now);
      title = plain.title;
      priority = plain.priority ?? 0;
    }
  }

  if (ended.left) title = [title, ended.left].filter(Boolean).join(' ');
  const rrule = repeat && due ? repeatRule(repeat, due) : undefined;
  return {
    title,
    due,
    timed,
    priority,
    alarms,
    list: match && { id: match.id, name: match.name },
    listQuery,
    unknownList: listQuery && !match && !keepUnknownList ? listQuery : undefined,
    repeat,
    rrule,
  };
}
