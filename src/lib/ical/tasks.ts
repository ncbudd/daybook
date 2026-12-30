// VTODO support.
import ICAL from 'ical.js';
import { addMissingTimezones, mergeEdits, relatedToEnd } from './events';
import { cloneRoot, errorKind, newUid, wrapCalendar, type ParsedObject } from './parse';
import { applyRecurrence, budgetRecurrence, fitUntil, readRecurrence, recurToIcal, skipAhead } from './recurrence';
import { dateToIcal, nowUtc, setTextProp, setTimeProp, startOfLocalDay, zoneOf } from './time';
import { ensureTimezone, localTimezone } from './timezone';
import type { Task, TaskData, TaskStatus } from './types';
import { readPersistent, writePersistent } from '../persistent';

function todoOf(root: ICAL.Component): ICAL.Component | undefined {
  const todos = root.getAllSubcomponents('vtodo');
  return todos.find((c) => !c.hasProperty('recurrence-id')) ?? todos[0];
}

function timeValue(comp: ICAL.Component, name: string): ICAL.Time | undefined {
  const v = comp.getFirstPropertyValue(name);
  return v instanceof ICAL.Time ? v : undefined;
}

function readStatus(comp: ICAL.Component): TaskStatus {
  const s = String(comp.getFirstPropertyValue('status') ?? '').toUpperCase();
  if (s === 'COMPLETED' || s === 'IN-PROCESS' || s === 'CANCELLED') return s;
  return 'NEEDS-ACTION';
}

/**
 * A task's reminders as the editor shows them, in minutes before the due
 * time, and the VALARMs they come from. A trigger relative to the start (as
 * RELATED is when not given) counts from DTSTART, one relative to the end
 * from DUE (RFC 5545 3.8.6.3); a task without DTSTART has both count from
 * DUE, as other apps read them. A trigger at a fixed instant, and any of a
 * task without a due time, is not shown; saving keeps those as written.
 */
function readTaskAlarms(comp: ICAL.Component): { alarms: number[]; shown: Map<ICAL.Component, number> } {
  const due = timeValue(comp, 'due');
  const start = timeValue(comp, 'dtstart');
  const alarms: number[] = [];
  const shown = new Map<ICAL.Component, number>();
  for (const a of comp.getAllSubcomponents('valarm')) {
    const trigger = a.getFirstProperty('trigger');
    // Read also without a due time: a trigger that cannot be read makes the task one that cannot be.
    const value = trigger?.getFirstValue();
    if (!due || !(value instanceof ICAL.Duration)) continue;
    const fromStart = !relatedToEnd(trigger!) && start ? (due.toJSDate().getTime() - start.toJSDate().getTime()) / 60000 : 0;
    const minutes = Math.round(fromStart - value.toSeconds() / 60);
    alarms.push(minutes);
    shown.set(a, minutes);
  }
  return { alarms, shown };
}

export function readTaskData(comp: ICAL.Component): TaskData {
  const due = timeValue(comp, 'due');
  const start = timeValue(comp, 'dtstart');
  const completedAt = timeValue(comp, 'completed');
  const status = readStatus(comp);
  const { alarms } = readTaskAlarms(comp);
  const related = comp
    .getAllProperties('related-to')
    .find((p) => !p.getParameter('reltype') || String(p.getParameter('reltype')).toUpperCase() === 'PARENT');
  return {
    uid: String(comp.getFirstPropertyValue('uid') ?? ''),
    title: String(comp.getFirstPropertyValue('summary') ?? ''),
    description: String(comp.getFirstPropertyValue('description') ?? ''),
    due: due?.toJSDate(),
    dueAllDay: due?.isDate ?? false,
    start: start?.toJSDate(),
    completed: status === 'COMPLETED' || !!completedAt,
    completedAt: completedAt?.toJSDate(),
    status,
    priority: Number(comp.getFirstPropertyValue('priority') ?? 0) || 0,
    percent: Number(comp.getFirstPropertyValue('percent-complete') ?? 0) || 0,
    categories: comp
      .getAllProperties('categories')
      .flatMap((p) => p.getValues().map(String))
      .filter(Boolean),
    parentUid: related ? String(related.getFirstValue()) : undefined,
    ...readRecurrence(comp),
    alarms,
    persistent: readPersistent(comp),
    created: timeValue(comp, 'created')?.toJSDate(),
    modified: timeValue(comp, 'last-modified')?.toJSDate(),
  };
}

/**
 * The task in an object, or undefined when there is none or it cannot be
 * read. ical.js decodes values only when they are asked for, so a malformed
 * DUE or TRIGGER parses fine and throws here; one such item in a feed must
 * not take every list and view down with it.
 */
// One date of a repeating task can be moved on its own (a snooze, a drag onto another day). iCalendar
// has no way to say so for a task that lives in one VTODO: DUE and DTSTART are also what its rule counts
// from. So the dates the rule gave stay beside them, and completing the task goes on from there: rent
// due on the 5th and snoozed to the 6th is due on the 5th again. They count only while DUE is still the
// date it was moved to; another app that moves the task or completes it leaves them behind, unused.
const MOVED_TO = 'x-daybook-moved-to';
const RULE_DUE = 'x-daybook-rule-due';
const RULE_START = 'x-daybook-rule-dtstart';

const sameTime = (a: ICAL.Time, b: ICAL.Time) => a.isDate === b.isDate && a.toJSDate().getTime() === b.toJSDate().getTime();

/** The dates its rule gave a repeating task whose current date was moved on its own; undefined for any other. */
function ruleDates(comp: ICAL.Component): { due?: ICAL.Time; start?: ICAL.Time } | undefined {
  if (!comp.hasProperty(MOVED_TO) || !comp.hasProperty('rrule')) return undefined;
  try {
    const to = timeValue(comp, MOVED_TO);
    const now = timeValue(comp, 'due');
    const due = timeValue(comp, RULE_DUE);
    const start = timeValue(comp, RULE_START);
    return to && now && sameTime(to, now) && (due || start) ? { due, start } : undefined;
  } catch {
    return undefined; // written by hand, and not a date
  }
}

function clearRuleDates(comp: ICAL.Component) {
  for (const name of [MOVED_TO, RULE_DUE, RULE_START]) comp.removeAllProperties(name);
}

/** The EXDATE times of a component, in ms. */
function excludedTimes(comp: ICAL.Component): number[] {
  const out: number[] = [];
  for (const prop of comp.getAllProperties('exdate')) {
    for (const value of prop.getValues()) if (value instanceof ICAL.Time) out.push(value.toJSDate().getTime());
  }
  return out;
}

export function readTask(obj: ParsedObject): Task | undefined {
  const comp = todoOf(obj.root);
  if (!comp) return undefined;
  let data: TaskData;
  let dueFloating: boolean;
  let zone: string | undefined;
  let ownTime: ICAL.Time | undefined;
  let excluded: number[] | undefined;
  let ruleDate: Task['ruleDate'];
  try {
    data = readTaskData(comp);
    if (data.rrule || data.ruleAsWritten) excluded = excludedTimes(comp);
    const due = timeValue(comp, 'due');
    dueFloating = !!due && zoneOf(due) === 'floating';
    const anchor = timeValue(comp, 'dtstart') ?? due;
    zone = anchor && !anchor.isDate ? zoneOf(anchor) : undefined;
    if (anchor && zone && zone !== 'floating' && !ensureTimezone(zone)) ownTime = anchor;
    const given = ruleDates(comp);
    const first = given?.start ?? given?.due;
    if (given && first) {
      const its = first.isDate ? undefined : zoneOf(first);
      ruleDate = { due: given.due?.toJSDate(), start: given.start?.toJSDate(), allDay: first.isDate, zone: its, ...(its && its !== 'floating' && !ensureTimezone(its) ? { ownTime: first } : {}) };
    }
  } catch (err) {
    console.warn('Could not read task', errorKind(err));
    return undefined;
  }
  return { ...data, objectUrl: obj.url, calendarId: obj.calendarId, etag: obj.etag, isRecurring: !!(data.rrule || data.ruleAsWritten), dueFloating, zone, ...(ownTime ? { ownTime } : {}), ...(excluded?.length ? { excluded } : {}), ...(ruleDate ? { ruleDate } : {}) };
}

function applyTaskData(comp: ICAL.Component, data: TaskData, tz = localTimezone()) {
  // Read before the dates change: what the editor showed is what it replaces.
  let shownAlarms: Map<ICAL.Component, number>;
  try {
    shownAlarms = readTaskAlarms(comp).shown;
  } catch {
    shownAlarms = new Map();
  }
  setTextProp(comp, 'summary', data.title.trim());
  setTextProp(comp, 'description', data.description);

  // A date the user did not change stays as written (its zone, floating, a timed start beside a DATE due):
  // writing it back in the device's zone would turn another client's task into this device's.
  const was = { due: timeValue(comp, 'due'), start: timeValue(comp, 'dtstart') };
  const ruleWas = comp.hasProperty(MOVED_TO) ? String(comp.getFirstPropertyValue('rrule')) : '';
  const sameAs = (old: ICAL.Time | undefined, now: Date | undefined) => !!old && !!now && old.toJSDate().getTime() === now.getTime();
  const allDayChanged = !!was.due && was.due.isDate !== data.dueAllDay;
  if (data.due) {
    if (!(sameAs(was.due, data.due) && !allDayChanged)) setTimeProp(comp, 'due', dateToIcal(data.due, tz, data.dueAllDay, was.due ?? was.start));
  } else comp.removeAllProperties('due');
  if (data.start) {
    if (!(sameAs(was.start, data.start) && !allDayChanged)) setTimeProp(comp, 'dtstart', dateToIcal(data.start, tz, data.dueAllDay, was.start ?? was.due));
  } else comp.removeAllProperties('dtstart');
  comp.removeAllProperties('duration');

  const status: TaskStatus = data.completed ? 'COMPLETED' : data.status === 'COMPLETED' ? 'NEEDS-ACTION' : data.status;
  comp.updatePropertyWithValue('status', status);
  if (data.completed) {
    comp.updatePropertyWithValue('completed', ICAL.Time.fromJSDate(data.completedAt ?? new Date(), true));
    comp.updatePropertyWithValue('percent-complete', 100);
  } else {
    comp.removeAllProperties('completed');
    // 100 is kept too: a task can be all done and not yet marked as completed.
    const percent = Math.min(100, Math.round(data.percent));
    if (percent > 0) comp.updatePropertyWithValue('percent-complete', percent);
    else comp.removeAllProperties('percent-complete');
  }

  if (data.priority > 0) comp.updatePropertyWithValue('priority', data.priority);
  else comp.removeAllProperties('priority');

  comp.removeAllProperties('categories');
  if (data.categories.length) {
    const prop = new ICAL.Property('categories');
    prop.setValues(data.categories);
    comp.addProperty(prop);
  }

  // An unchanged rule, or one the editor could only show, stays as written
  // (see applyRecurrence); without a date to repeat from there is none.
  const anchor = timeValue(comp, 'dtstart') ?? timeValue(comp, 'due');
  const allDayAnchor = anchor ? anchor.isDate : data.dueAllDay;
  const floatingAnchor = !!anchor && !anchor.isDate && zoneOf(anchor) === 'floating';
  applyRecurrence(comp, data.due || data.start ? data : {}, allDayAnchor, floatingAnchor, was.start ?? was.due);
  // Given another date or rule by hand, the task repeats from there.
  if (!ruleDates(comp) || String(comp.getFirstPropertyValue('rrule')) !== ruleWas) clearRuleDates(comp);

  const parentProps = comp
    .getAllProperties('related-to')
    .filter((p) => !p.getParameter('reltype') || String(p.getParameter('reltype')).toUpperCase() === 'PARENT');
  parentProps.forEach((p) => comp.removeProperty(p));
  if (data.parentUid) comp.addPropertyWithValue('related-to', data.parentUid);

  // One that stays keeps what it is besides its time (an e-mail and who it goes to, a sound).
  for (const [a, minutes] of shownAlarms) if (!data.due || !data.alarms.includes(minutes)) comp.removeSubcomponent(a);
  if (data.due) {
    let nowShown: Map<ICAL.Component, number>;
    try {
      nowShown = readTaskAlarms(comp).shown;
    } catch {
      nowShown = new Map();
    }
    for (const minutes of new Set(data.alarms)) {
      const kept = [...shownAlarms].filter(([, m]) => m === minutes).map(([a]) => a);
      const alarms = kept.length ? kept : [new ICAL.Component('valarm')];
      for (const alarm of alarms) {
        if (!kept.length) {
          alarm.updatePropertyWithValue('action', 'DISPLAY');
          comp.addSubcomponent(alarm);
        }
        if (String(alarm.getFirstPropertyValue('action') ?? '').toUpperCase() === 'DISPLAY') alarm.updatePropertyWithValue('description', data.title || 'Task');
        // Counted from the start, it moves when only one of the two dates does: written from the due time then.
        if (nowShown.get(alarm) === minutes) continue;
        alarm.removeAllProperties('trigger');
        const trigger = new ICAL.Property('trigger');
        trigger.setValue(ICAL.Duration.fromSeconds(-minutes * 60));
        trigger.setParameter('related', 'END');
        alarm.addProperty(trigger);
      }
    }
  }

  writePersistent(comp, data.persistent);

  const now = nowUtc();
  comp.updatePropertyWithValue('dtstamp', now);
  comp.updatePropertyWithValue('last-modified', now);
  comp.updatePropertyWithValue('sequence', Number(comp.getFirstPropertyValue('sequence') ?? 0) + 1);
}

function serialize(root: ICAL.Component) {
  addMissingTimezones(root);
  return root.toString() + '\r\n';
}

export function emptyTask(over: Partial<TaskData> = {}): TaskData {
  return {
    uid: newUid(),
    title: '',
    description: '',
    dueAllDay: true,
    completed: false,
    status: 'NEEDS-ACTION',
    priority: 0,
    percent: 0,
    categories: [],
    alarms: [],
    ...over,
  };
}

/** Fields of a task that say one thing together (see mergeEdits). */
const TASK_UNITS: (keyof TaskData)[][] = [
  ['due', 'dueAllDay', 'start'],
  ['rrule', 'ruleAsWritten'],
  ['completed', 'completedAt', 'status', 'percent'],
];

/**
 * The form's `edited` data for a task that was changed since the form opened
 * with `shown`: what the user changed, on the task as it is `now`. A repeating
 * task that moved on meanwhile (its date was completed on another device) is
 * not completed a second time; one only given another date is.
 */
export function taskEditsOnto(shown: TaskData, edited: TaskData, now: ZonedTask): TaskData {
  const merged = mergeEdits(shown, edited, now, TASK_UNITS) as TaskData;
  const onlyMoved = !!shown.due && now.ruleDate?.due?.getTime() === shown.due.getTime();
  const movedOn = !!shown.due && !!now.due && now.due > shown.due && !onlyMoved && isLaterDate(shown, shown.due, now, now.due);
  if (!movedOn || !merged.completed || shown.completed) return merged;
  return { ...merged, completed: now.completed, completedAt: now.completedAt, status: now.status, percent: now.percent };
}

export function createTaskIcs(data: TaskData): string {
  const todo = new ICAL.Component('vtodo');
  todo.updatePropertyWithValue('uid', data.uid || newUid());
  todo.updatePropertyWithValue('created', nowUtc());
  applyTaskData(todo, data);
  todo.updatePropertyWithValue('sequence', 0);
  return serialize(wrapCalendar(todo));
}

export function updateTaskIcs(obj: ParsedObject, data: TaskData): string {
  const root = cloneRoot(obj);
  const comp = todoOf(root);
  if (!comp) throw new Error('Object does not contain a task');
  applyTaskData(comp, data);
  return serialize(root);
}

/**
 * The task with this date moved to `data`'s, on its own when it repeats: the
 * dates after it stay where its rule puts them (see `ruleDates`).
 */
export function moveTaskIcs(obj: ParsedObject, data: TaskData): string {
  const root = cloneRoot(obj);
  const comp = todoOf(root);
  if (!comp) throw new Error('Object does not contain a task');
  const given = comp.hasProperty('rrule') ? (ruleDates(comp) ?? { due: timeValue(comp, 'due'), start: timeValue(comp, 'dtstart') }) : undefined;
  applyTaskData(comp, data);
  clearRuleDates(comp);
  const due = timeValue(comp, 'due');
  if (given && due && !(given.due && sameTime(given.due, due))) {
    setTimeProp(comp, MOVED_TO, due);
    if (given.due) setTimeProp(comp, RULE_DUE, given.due);
    if (given.start) setTimeProp(comp, RULE_START, given.start);
  }
  return serialize(root);
}

/**
 * Toggles completion. Completing a recurring task advances it to the next
 * occurrence instead (the common behaviour of Thunderbird, Tasks.org, etc.).
 * A COUNT goes on with the instances left: those passed are used up, and the
 * task is completed once none is. Android does the same for Done on a
 * notification (reminders/TaskRepeat.java), held to repeatingDone.test.ts.
 */
export function setTaskCompleted(obj: ParsedObject, completed: boolean): string {
  if (completed) {
    const ahead = cloneRoot(obj);
    const next = todoOf(ahead);
    if (next && advanceTask(next)) return serialize(ahead);
  }
  const root = cloneRoot(obj);
  const comp = todoOf(root);
  if (!comp) throw new Error('Object does not contain a task');
  const data = readTaskData(comp);
  // A reopened task starts again from nothing, not from the 100 its completion wrote.
  const percent = completed || data.percent < 100 ? data.percent : 0;
  applyTaskData(comp, { ...data, completed, completedAt: completed ? new Date() : undefined, status: completed ? 'COMPLETED' : 'NEEDS-ACTION', percent });
  return serialize(root);
}

/** Moves a repeating task on to its next date; false when it does not repeat or has none left. */
function advanceTask(comp: ICAL.Component): boolean {
  // This date moved on its own: back to the one the rule gave, but on past the one it was moved to.
  const given = ruleDates(comp);
  const movedTo = given ? timeValue(comp, 'due')!.toJSDate().getTime() : -Infinity;
  if (given) {
    const moved = timeValue(comp, 'dtstart') ?? timeValue(comp, 'due')!;
    const first = (given.start ?? given.due)!;
    // UNTIL took the form of the date moved to: read beside the other form it ends the task a day early, or late.
    // In the same form it is right as it is: two zones change their clocks on other days, which would shift it.
    const floating = (t: ICAL.Time) => !t.isDate && zoneOf(t) === 'floating';
    if (first.isDate !== moved.isDate || floating(first) !== floating(moved)) fitUntil(comp, first, moved);
    if (given.due) setTimeProp(comp, 'due', given.due);
    else comp.removeAllProperties('due');
    if (given.start) setTimeProp(comp, 'dtstart', given.start);
    else comp.removeAllProperties('dtstart');
    clearRuleDates(comp);
  }
  const recur = comp.getFirstPropertyValue('rrule');
  const data = readTaskData(comp);
  const anchor = timeValue(comp, 'dtstart') ?? timeValue(comp, 'due');

  if (recur instanceof ICAL.Recur && anchor) {
    const iter = recur.iterator(anchor);
    // A rule that takes too long to get to today (one that never matches, or
    // every second since last year) runs out of budget: the task is then
    // simply completed.
    budgetRecurrence([iter]);
    let next: ICAL.Time | null = iter.next();
    // The task's own date, unless its rule does not give it ("every Monday", first due on a Wednesday).
    if (next && next.compare(anchor) === 0) next = iter.next();
    // An all-day task due today is not overdue yet.
    const now = anchor.isDate ? startOfLocalDay(new Date()).getTime() : Date.now();
    const due = timeValue(comp, 'due');
    const offset = due ? due.toJSDate().getTime() - anchor.toJSDate().getTime() : 0;
    // Skip to the first occurrence after the current one (and after today for overdue tasks).
    // Dates taken out with EXDATE are passed over (they still use up a COUNT).
    const excluded = new Set(excludedTimes(comp));
    let passed = 1;
    const after = Math.max(now, anchor.toJSDate().getTime() + 1, movedTo + 1);
    while (next && (next.toJSDate().getTime() + offset < after || excluded.has(next.toJSDate().getTime()))) {
      next = iter.next();
      passed++;
    }
    if (next && !(recur.count && passed >= recur.count)) {
      const nextDate = next.toJSDate();
      const shifted: TaskData = {
        ...data,
        completed: false,
        status: 'NEEDS-ACTION',
        percent: 0,
        start: data.start ? nextDate : undefined,
        due: data.due ? (data.start ? keepDistance(nextDate, data.start, data.due) : nextDate) : undefined,
      };
      applyTaskData(comp, shifted, anchor.isDate ? localTimezone() : zoneOf(anchor));
      const rule = comp.getFirstProperty('rrule');
      const kept = rule?.getFirstValue();
      if (recur.count && kept instanceof ICAL.Recur) {
        const rest = kept.clone();
        rest.count = recur.count - passed;
        rule!.setValue(rest);
      }
      return true;
    }
  }
  return false;
}

/**
 * Daybook: the record of one date of a repeating task done: the same task on
 * that date, completed now, without the rule or reminders, under a UID of its
 * own (the task itself moves on to its next date).
 */
export function completedCopy(task: TaskData, now = new Date()): TaskData {
  return emptyTask({
    title: task.title,
    description: task.description,
    due: task.due,
    dueAllDay: task.dueAllDay,
    start: task.start,
    categories: task.categories,
    parentUid: task.parentUid,
    priority: task.priority,
    completed: true,
    completedAt: now,
    status: 'COMPLETED',
    percent: 100,
  });
}

/** Still to be done: neither completed nor called off (another app's CANCELLED). */
export const isOpenTask = (task: Pick<Task, 'completed' | 'status'>) => !task.completed && task.status !== 'CANCELLED';

/** Subtasks shown below one another at most this deep; deeper ones are not shown under their parent. */
export const MAX_TASK_DEPTH = 16;

/** A task's key in a tree: UIDs are unique within one list only. */
export const taskKey = (task: Pick<Task, 'calendarId' | 'uid'>) => `${task.calendarId}|${task.uid}`;

/** A task's key among the calendar's items: a repeating task is there once for each of its dates. */
export const taskItemKey = (task: Task) => (task.upcomingOf && task.due ? `${task.objectUrl}@${task.due.getTime()}` : task.objectUrl);

/** At most this many later dates of one repeating task in one range (a daily task over a year view). */
const MAX_UPCOMING = 400;

/**
 * The due date `at` gives a task whose rule counts from `anchor`, its start:
 * the same number of calendar days after it as `due` is after `anchor`, at
 * `due`'s time of day, so that a change of clocks between them neither moves
 * it by an hour nor an all-day one onto another day.
 */
function keepDistance(at: Date, anchor: Date, due: Date): Date {
  const days = Math.round((Date.UTC(due.getFullYear(), due.getMonth(), due.getDate()) - Date.UTC(anchor.getFullYear(), anchor.getMonth(), anchor.getDate())) / 86_400_000);
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() + days, due.getHours(), due.getMinutes(), due.getSeconds());
}

/**
 * The tasks the calendar shows from `start` to `end`, at their due dates. An
 * open repeating task shows on its later dates too, as copies with
 * `upcomingOf` set: a task that repeats every month is on that day of every
 * month, and is due on the first of them. Only dates still to come get a
 * copy: ticking off an overdue task moves it past today (`setTaskCompleted`),
 * so the dates between are never due. A rule the editor cannot show
 * (`ruleAsWritten`) gives the first date only.
 */
export function tasksInRange(tasks: readonly Task[], start: Date, end: Date, showCompleted: boolean, now = new Date()): Task[] {
  const out: Task[] = [];
  for (const task of tasks) {
    const due = task.due;
    if (!due || (!isOpenTask(task) && !showCompleted)) continue;
    if (due >= start && due < end) out.push(task);
    if (!task.rrule || !isOpenTask(task) || due >= end) continue;
    const today = (task.ruleDate?.allDay ?? task.dueAllDay) ? startOfLocalDay(now) : now;
    const from = new Date(Math.max(start.getTime(), today.getTime()));
    for (const later of laterDates(task, task.rrule, due, from, end)) out.push({ ...task, ...later, upcomingOf: task });
  }
  return out;
}

/** What the dates of a task's rule are worked out from. */
type ZonedTask = TaskData & Partial<Pick<Task, 'zone' | 'ownTime' | 'excluded' | 'ruleDate'>>;

/** Whether `at`, the due time of the repeating task `now`, is one of the later dates it had when it was `shown`, due `due`. */
function isLaterDate(shown: TaskData, due: Date, now: ZonedTask, at: Date): boolean {
  // A rule the app only keeps as written says nothing about its dates.
  if (!shown.rrule) return !!(now.rrule || now.ruleAsWritten);
  const was: ZonedTask = { ...now, ...shown };
  return laterDates(was, shown.rrule, due, at, new Date(at.getTime() + 1)).some((d) => d.due.getTime() === at.getTime());
}

/** The dates (start, due) after `due`, from `from` and before `end`, that `rule` gives a task. */
function laterDates(task: ZonedTask, rule: NonNullable<Task['rrule']>, due: Date, from: Date, end: Date): { start?: Date; due: Date; dueAllDay: boolean }[] {
  // The rule counts from the start where there is one (RFC 5545), in the zone it is written in; from the date it gave where this one was moved.
  const { ruleDate } = task;
  const { start, allDay, zone, ownTime } = ruleDate ?? { start: task.start, allDay: task.dueAllDay, zone: task.zone, ownTime: task.ownTime };
  const given = ruleDate ? (ruleDate.due ?? ruleDate.start!) : due;
  const anchor = start ?? given;
  const out: { start?: Date; due: Date; dueAllDay: boolean }[] = [];
  try {
    // Read back from its text: a rule built from data has no INTERVAL, which the iterator cannot step by.
    const recur = ICAL.Recur.fromString(recurToIcal(rule, allDay, !allDay && zone === 'floating').toString());
    // The due date may be days after the start, which is what the rule counts from.
    const before = from.getTime() - Math.max(0, given.getTime() - anchor.getTime()) - 86400000;
    const iter = recur.iterator(skipAhead(recur, dateToIcal(anchor, zone ?? localTimezone(), allDay, ownTime), before));
    budgetRecurrence([iter]);
    // A date the rule does not give (the anchor of "every Monday" on a Wednesday) uses up one of a COUNT all the same.
    let left = rule.count ?? Infinity;
    let first = true;
    // Only the dates shown count towards the limit; those before `from` are passed over.
    for (let next = iter.next(); next && out.length < MAX_UPCOMING; next = iter.next()) {
      const at = next.toJSDate();
      if (first && at.getTime() !== anchor.getTime()) left--;
      first = false;
      if (left-- <= 0) break;
      // The first is the date the task is at, also where that one was moved to an earlier time.
      if (at.getTime() === anchor.getTime() || task.excluded?.includes(at.getTime())) continue;
      const dueAt = start ? keepDistance(at, anchor, given) : at;
      if (dueAt >= end) break;
      if (dueAt > due && dueAt >= from) out.push({ start: start ? at : undefined, due: dueAt, dueAllDay: allDay });
    }
  } catch (err) {
    console.warn('Could not repeat task', errorKind(err));
  }
  return out;
}

/**
 * Tasks as a tree (in the order given): the roots, and the subtasks of each
 * task's key. RELATED-TO comes from calendar data and may say anything: a
 * task naming its own UID (or a UID two tasks share), a cycle (A under B,
 * B under A) or a chain deeper than `MAX_TASK_DEPTH`. Such a task is shown as
 * a root instead, so no cycle hides a task and walking the tree always ends.
 */
export function taskTree(tasks: readonly Task[]): { roots: Task[]; childrenOf: Map<string, Task[]> } {
  const present = new Set(tasks.map(taskKey));
  const parentKeyOf = (task: Task) => (task.parentUid ? `${task.calendarId}|${task.parentUid}` : undefined);
  // Keys a chain may end at: one of their tasks has no parent here (with a UID several tasks share, any of them).
  const anchored = new Set<string>();
  // The parent of each other key; with a UID several tasks share, that of the first.
  const parentOf = new Map<string, string>();
  for (const task of tasks) {
    const key = taskKey(task);
    const up = parentKeyOf(task);
    if (!up || up === key || !present.has(up)) anchored.add(key);
    else if (!parentOf.has(key)) parentOf.set(key, up);
  }
  /** Whether going up from `key` reaches a task without a parent here, in a few steps and without coming back. */
  const reachesRoot = (start: string, own: string): boolean => {
    const seen = new Set([own]);
    let key: string | undefined = start;
    for (let depth = 1; depth < MAX_TASK_DEPTH; depth++) {
      if (seen.has(key)) return false;
      if (anchored.has(key)) return true;
      seen.add(key);
      key = parentOf.get(key);
      if (!key) return true;
    }
    return false;
  };
  const childrenOf = new Map<string, Task[]>();
  const roots: Task[] = [];
  for (const task of tasks) {
    const parentKey = parentKeyOf(task);
    if (parentKey && present.has(parentKey) && reachesRoot(parentKey, taskKey(task))) {
      childrenOf.set(parentKey, [...(childrenOf.get(parentKey) ?? []), task]);
    } else roots.push(task);
  }
  return { roots, childrenOf };
}

export function sortTasks(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    // Daybook: completed tasks newest first, by when they were completed (as Google Tasks lists them).
    if (a.completed) {
      const at = (a.completedAt ?? a.modified)?.getTime() ?? 0;
      const bt = (b.completedAt ?? b.modified)?.getTime() ?? 0;
      if (at !== bt) return bt - at;
    }
    const ad = a.due?.getTime() ?? Infinity;
    const bd = b.due?.getTime() ?? Infinity;
    if (ad !== bd) return ad - bd;
    const ap = a.priority || 10;
    const bp = b.priority || 10;
    if (ap !== bp) return ap - bp;
    return (b.created?.getTime() ?? 0) - (a.created?.getTime() ?? 0);
  });
}
