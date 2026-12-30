// High level operations triggered from the UI. They wrap the pure iCalendar
// functions, the data store and user prompts (scope, confirm, toasts, undo).
import { t } from '@/i18n';
import { getParsedObject, selfEmailsFor } from '@/hooks/useCalendarData';
import { calendarsFor, uidOf, useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { errorMessage, useUi, type EventEditorState, type TaskEditorState } from '@/store/ui';
import { refreshNow } from './autoSync';
import { defaultAlarmsFor } from './calendarAlarms';
import { createEventIcs, deleteEvent, duplicateEventIcs, editsOnto, eventDataFor, respondToEvent, updateEvent, type WriteOp } from './ical/events';
import { newUid, parseObject, type ParsedObject, type RawObject } from './ical/parse';
import { daysMoved, namesDays, ruleFollowingStart } from './ical/recurrence';
import { saysTheSame } from './ical/same';
import { completedCopy, createTaskIcs, emptyTask, readTask, setTaskCompleted, taskEditsOnto, moveTaskIcs, updateTaskIcs } from './ical/tasks';
import { localTimezone } from './ical/timezone';
import { isSameDay, nextSlot } from './date';
import { undoable } from './undoStack';
import { caughtUp, movedTaskData } from '@/daybook/taskSchedule';
import type { EditScope, EventData, Occurrence, PartStat, Task, TaskData } from './ical/types';

const toast = (...args: Parameters<ReturnType<typeof useUi.getState>['toast']>) => useUi.getState().toast(...args);

function snapshot(urls: string[]): Map<string, RawObject | undefined> {
  const { objects } = useData.getState();
  const out = new Map<string, RawObject | undefined>();
  for (const url of urls) {
    let found: RawObject | undefined;
    for (const map of Object.values(objects)) if (map[url]) found = map[url];
    out.set(url, found);
  }
  return out;
}

function currentRaw(url: string): RawObject | undefined {
  return snapshot([url]).get(url);
}

/**
 * Applies ops and offers an Undo that restores every touched object to its
 * previous content. Exported for the event tools (src/daybook/eventActions.ts).
 */
export async function applyWithUndo(ops: WriteOp[], message: string) {
  const before = snapshot(ops.filter((o) => o.type !== 'create').map((o) => (o as { url: string }).url));
  const touched = await useData.getState().applyOps(ops);
  const created = touched.filter((_, i) => ops[i].type === 'create');
  const written = new Map(touched.map((url, i) => [url, ops[i].type === 'delete' ? undefined : (ops[i] as { data: string }).data]));
  toast(message, 'success', undoable(message, {
    label: t('toast.undo'),
    run: async () => {
        try {
          // Changed again since, here or on another device: putting the old version back would lose that.
          for (const [url, data] of written) {
            const cur = currentRaw(url);
            // One that is gone was moved or deleted: its old version would come back beside it.
            if (cur ? data === undefined || !saysTheSame(cur.data, data) : data !== undefined) {
              toast(t('undo.changedSince'), 'error');
              return false;
            }
          }
          const undo: WriteOp[] = [];
          for (const url of created) {
            const cur = currentRaw(url);
            if (cur) undo.push({ type: 'delete', url, etag: cur.etag });
          }
          for (const [url, prev] of before) {
            const cur = currentRaw(url);
            if (!prev) continue;
            if (cur) undo.push({ type: 'update', url, etag: cur.etag, data: prev.data });
            else {
              undo.push({ type: 'create', calendarId: prev.calendarId, uid: uidOf(prev) ?? newUid(), data: prev.data });
            }
          }
          await useData.getState().applyOps(undo);
          return true;
        } catch (err) {
          toast(errorMessage(err), 'error');
          return false;
        }
    },
  }));
}

/** What is said of a new item. One in a hidden calendar would not show up anywhere: then it says so. */
export function createdMessage(calendarId: string, message: string): string {
  const cal = useData.getState().calendars.find((c) => c.id === calendarId);
  return cal && !cal.visible ? t('toast.createdHidden', { message, calendar: cal.name }) : message;
}

// -----------------------------------------------------------------------------
// Events

export function defaultEventCalendarId(): string | undefined {
  const { calendars } = useData.getState();
  const writable = calendarsFor('VEVENT', calendars).filter((c) => !c.readOnly);
  const preferred = useSettings.getState().defaultCalendarId;
  return (writable.find((c) => c.id === preferred) ?? writable.find((c) => c.visible) ?? writable[0])?.id;
}

export function newEventDraft(start: Date, end?: Date, allDay = false): EventEditorState | null {
  const calendarId = defaultEventCalendarId();
  if (!calendarId) {
    toast(t('editor.noCalendar'), 'error');
    return null;
  }
  const s = useSettings.getState();
  const finalEnd = end ?? (allDay ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1) : new Date(start.getTime() + s.defaultEventDuration * 60000));
  return {
    mode: 'create',
    calendarId,
    data: {
      uid: newUid(),
      title: '',
      description: '',
      location: '',
      start,
      end: finalEnd,
      allDay,
      timezone: localTimezone(),
      // The calendar's own defaults, else the general ones.
      alarms: defaultAlarmsFor(calendarId, allDay, s),
      busy: !allDay,
      attendees: [],
      categories: [],
    },
  };
}

export function openNewEvent(start: Date, end?: Date, allDay = false) {
  const draft = newEventDraft(start, end, allDay);
  if (draft) useUi.getState().openEventEditor(draft);
}

/** What another app hands over for a new event (Android's calendar INSERT; src/daybook/incoming.ts). */
export interface EventPrefill {
  /** Epoch ms. For an all-day event, by Android's convention, midnight UTC of the day. */
  begin?: number;
  end?: number;
  allDay?: boolean;
  title?: string;
  description?: string;
  location?: string;
}

const DAY_MS = 86_400_000;

/** The local day that an all-day time from Android names: its UTC date when it is midnight UTC, else its local date. */
function allDayDate(ms: number): Date {
  const d = new Date(ms);
  return ms % DAY_MS === 0 ? new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) : new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * Daybook: the full editor with a new event filled in from another app ("Add to
 * calendar" on a date in a message). Only fills in a draft: nothing is saved
 * until the user saves it. Without a start, the next half hour today.
 */
export function openPrefilledEvent(p: EventPrefill) {
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  const allDay = p.allDay === true;
  let start: Date;
  let end: Date | undefined;
  if (allDay) {
    const now = new Date();
    start = ok(p.begin) ? allDayDate(p.begin) : new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (ok(p.begin) && ok(p.end)) {
      const last = allDayDate(p.end);
      // Android's all-day end is the next day's midnight; an end on the start day means one day.
      if (last > start) end = last;
    }
  } else {
    start = ok(p.begin) ? new Date(p.begin) : nextSlot();
    if (ok(p.begin) && ok(p.end) && p.end > p.begin) end = new Date(p.end);
  }
  const draft = newEventDraft(start, end, allDay);
  if (!draft) return;
  const text = (s: unknown, max: number) => (typeof s === 'string' ? s.trim().slice(0, max) : '');
  draft.data.title = text(p.title, 500);
  draft.data.description = text(p.description, 10_000);
  draft.data.location = text(p.location, 500);
  useUi.getState().openEventEditor(draft);
}

/**
 * Starts a new event in place: a placeholder appears in the grid
 * at the next half hour, with the quick-create popover beside it. Phones get
 * the full editor, whose sheet has room for the whole form.
 */
export function startNewEvent() {
  const ui = useUi.getState();
  const now = new Date();
  // In the grid views the event lands on the day being looked at, elsewhere on today.
  const day = ui.view === 'day' || ui.view === 'days' || ui.view === 'week' ? ui.date : now;
  let start = nextSlot(new Date(day.getFullYear(), day.getMonth(), day.getDate(), now.getHours(), now.getMinutes()));
  // Late in the evening the next half hour is tomorrow's: right for today, a day off for any other day looked at.
  if (!isSameDay(day, now) && !isSameDay(start, day)) start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 30);
  if (window.matchMedia('(max-width: 760px)').matches) return openNewEvent(start);
  if (!defaultEventCalendarId()) return toast(t('editor.noCalendar'), 'error');
  ui.openQuickCreate({ start, end: new Date(start.getTime() + useSettings.getState().defaultEventDuration * 60000), allDay: false });
}

export function openEditEvent(occ: Occurrence) {
  const obj = getParsedObject(occ.objectUrl);
  if (!obj) return;
  useUi.getState().openEventEditor({ mode: 'edit', calendarId: occ.calendarId, occurrence: occ, data: eventDataFor(obj, occ), opened: obj.data });
}

async function chooseScope(occ: Occurrence, kind: 'edit' | 'delete'): Promise<EditScope | null> {
  if (!occ.isRecurring) return 'all';
  return useUi.getState().askScope(kind, true);
}

/** Whether something may be typed in a form at the moment. */
export function formOpen(): boolean {
  const { eventEditor, taskEditor, quickCreate } = useUi.getState();
  return !!eventEditor || !!taskEditor || !!quickCreate;
}

/** Runs `open` once no other form is open: what is typed in that one is not thrown away for it. */
function whenNoForm(open: () => void) {
  if (!formOpen()) return open();
  const stop = useUi.subscribe(() => {
    if (formOpen()) return;
    stop();
    open();
  });
}

/** How long a form waits for the server: what is refused at once is said with the form still there. */
const FORM_WAIT_MS = 100;

/**
 * Daybook: saves a form without keeping it open for as long as the server takes: the change shows in the calendar
 * already. `save` gets the function that sends it, after anything it has to ask. A change refused once the form has
 * closed is offered to be opened again (`reopen`), as it was typed.
 */
async function saveForm(save: (send: (write: Promise<unknown>) => Promise<void>) => Promise<boolean>, close: () => void, reopen: () => void): Promise<boolean> {
  let closed = false;
  const closeOnce = () => {
    if (closed) return;
    closed = true;
    close();
  };
  try {
    const saved = await save(async (write) => {
      const timer = setTimeout(closeOnce, FORM_WAIT_MS);
      try {
        await write;
      } finally {
        clearTimeout(timer);
      }
    });
    if (saved) closeOnce();
    return saved;
  } catch (err) {
    toast(errorMessage(err), 'error', closed ? { label: t('toast.openAgain'), run: () => whenNoForm(reopen) } : undefined);
    return false;
  }
}

/** Saves the event editor and closes it with `close`. Returns whether it was saved. */
export function saveEvent(state: EventEditorState, data: EventData, calendarId: string, close: () => void): Promise<boolean> {
  const typed = data;
  const reopen = () => useUi.getState().openEventEditor({ ...state, draft: { data: typed, calendarId } });
  return saveForm(async (send) => {
    if (state.mode === 'create') {
      await send(applyWithUndo([{ type: 'create', calendarId, uid: data.uid, data: createEventIcs(data) }], createdMessage(calendarId, t('toast.eventCreated'))));
      return true;
    }
    const occ = state.occurrence!;
    const obj = getParsedObject(occ.objectUrl);
    if (!obj) throw new Error(t('data.itemMissing'));
    if (state.opened !== undefined) {
      const merged = editsOnto(state.opened, obj, occ, state.data, data);
      if (!merged) throw new Error(t('editor.changedSince'));
      data = merged;
    }

    if (calendarId !== occ.calendarId) {
      // Moving calendars always moves the whole series (the form says so).
      const [op] = updateEvent(obj, occ, data, 'all');
      await send(moveWithUndo(obj, calendarId, (op as { data: string }).data, t('toast.eventSaved')));
      return true;
    }

    const chosen = await chooseScope(occ, 'edit');
    if (!chosen) return false;
    const scope = scopeThatFits(occ, state.data, data, chosen);
    await send(applyWithUndo(updateEvent(obj, occ, data, scope), t(scope === chosen ? 'toast.eventSaved' : 'toast.eventSavedOnce')));
    return true;
  }, close, reopen);
}

/**
 * Given another day, a series whose repeat the editor only shows (the last weekday of a month, say)
 * stays on its own days: the date edited would then be on none. That date alone moves, as with a drag.
 */
function scopeThatFits(occ: Occurrence, shown: EventData, data: EventData, scope: EditScope): EditScope {
  if (scope === 'single' || !occ.recurrenceId || data.rrule || !data.ruleAsWritten || !namesDays(data.ruleAsWritten)) return scope;
  const zone = (d: EventData) => (d.allDay ? 'floating' : d.timezone);
  return daysMoved(occ.start, data.start, zone(shown), zone(data)) ? 'single' : scope;
}

/** Moves an object to another calendar as `data`, with an Undo that brings it back as it was. */
export async function moveWithUndo(obj: ParsedObject, calendarId: string, data: string, message: string): Promise<void> {
  await useData.getState().moveObject(obj.url, calendarId, data, obj.uid);
  toast(message, 'success', {
    label: t('toast.undo'),
    run: () => {
      const moved = Object.values(useData.getState().objects[calendarId] ?? {}).find((raw) => uidOf(raw) === obj.uid);
      // Changed again since, here or on another device: the old version would undo that too.
      if (!moved || !saysTheSame(moved.data, data)) toast(t('undo.changedSince'), 'error');
      else void useData.getState().moveObject(moved.url, obj.calendarId, obj.data, obj.uid).catch((err) => toast(errorMessage(err), 'error'));
    },
  });
}

export async function deleteOccurrence(occ: Occurrence): Promise<boolean> {
  const obj = getParsedObject(occ.objectUrl);
  if (!obj) return false;
  let scope: EditScope | null;
  if (occ.isRecurring) scope = await useUi.getState().askScope('delete', true);
  else {
    const ok = await useUi.getState().confirm({
      title: t('confirm.deleteEventTitle'),
      message: t('confirm.deleteEvent', { title: occ.title || t('grid.noTitle') }),
      confirmLabel: t('confirm.delete'),
      danger: true,
    });
    scope = ok ? 'all' : null;
  }
  if (!scope) return false;
  try {
    useUi.getState().openPopover(null);
    await applyWithUndo(deleteEvent(obj, occ, scope), t('toast.eventDeleted'));
    return true;
  } catch (err) {
    toast(errorMessage(err), 'error');
    return false;
  }
}

/**
 * The event data a drag of `occ` to `start`–`end` saves, and the scope it is
 * saved with. Dragged to another day for all instances or those from there
 * on, the days the rule names move with the series (ruleFollowingStart). A
 * recurrence the editor shows read-only that names days of its own cannot be
 * rewritten so; the drag then moves the instance alone rather than leave the
 * series on its old days and lose the instance dropped off them.
 */
export function movedEventData(
  base: EventData,
  occ: Pick<Occurrence, 'start' | 'recurrenceId'>,
  start: Date,
  end: Date,
  allDay: boolean,
  scope: EditScope,
): { data: EventData; scope: EditScope } {
  const data = { ...base, start, end, allDay };
  if (scope === 'single' || !occ.recurrenceId) return { data, scope };
  const timezone = base.allDay ? 'floating' : base.timezone;
  if (!daysMoved(occ.start, start, timezone)) return { data, scope };
  if (base.rrule) return { data: { ...data, rrule: ruleFollowingStart(base.rrule, occ.start, start, timezone) }, scope };
  if (base.ruleAsWritten && namesDays(base.ruleAsWritten)) return { data, scope: 'single' };
  return { data, scope };
}

/** Drag & drop / resize. Returns whether it was moved. */
export async function moveOccurrence(occ: Occurrence, start: Date, end: Date, allDay = occ.allDay): Promise<boolean> {
  const obj = getParsedObject(occ.objectUrl);
  if (!obj) return false;
  const cal = useData.getState().calendars.find((c) => c.id === occ.calendarId);
  if (cal?.readOnly) {
    toast(t('event.readOnly'), 'error');
    return false;
  }
  const chosen = await chooseScope(occ, 'edit');
  if (!chosen) return false;
  const { data, scope } = movedEventData(eventDataFor(obj, occ), occ, start, end, allDay, chosen);
  try {
    await applyWithUndo(updateEvent(obj, occ, data, scope), t('toast.eventSaved'));
    return true;
  } catch (err) {
    toast(errorMessage(err), 'error');
    return false;
  }
}

export async function duplicateOccurrence(occ: Occurrence) {
  const obj = getParsedObject(occ.objectUrl);
  if (!obj) return;
  const cal = useData.getState().calendars.find((c) => c.id === occ.calendarId);
  const target = cal && !cal.readOnly ? cal.id : defaultEventCalendarId();
  if (!target) return toast(t('editor.noCalendar'), 'error');
  const data = eventDataFor(obj, occ);
  const copy = duplicateEventIcs(obj, false);
  useUi.getState().openPopover(null);
  // Non-recurring events are copied verbatim; recurring instances become a
  // standalone copy of the clicked occurrence.
  const ics = occ.isRecurring ? createEventIcs({ ...data, uid: copy.uid, rrule: undefined, attendees: [] }) : copy.data;
  try {
    await applyWithUndo([{ type: 'create', calendarId: target, uid: copy.uid, data: ics }], t('toast.eventCreated'));
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

/** Answers an invitation (yes / maybe / no) for one instance or the whole series. */
export async function respondToOccurrence(occ: Occurrence, status: PartStat) {
  const obj = getParsedObject(occ.objectUrl);
  if (!obj) return;
  const scope: EditScope | null = occ.isRecurring ? await useUi.getState().askScope('edit', false) : 'all';
  if (!scope) return;
  try {
    await applyWithUndo(respondToEvent(obj, occ, selfEmailsFor(occ.calendarId), status, scope), t('toast.replySaved'));
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

export function occurrenceIcs(occ: Occurrence): string | undefined {
  return currentRaw(occ.objectUrl)?.data;
}

// -----------------------------------------------------------------------------
// Tasks

export function defaultTaskListId(): string | undefined {
  const { calendars } = useData.getState();
  const writable = calendarsFor('VTODO', calendars).filter((c) => !c.readOnly);
  const preferred = useSettings.getState().defaultTaskListId;
  return (writable.find((c) => c.id === preferred) ?? writable.find((c) => c.visible) ?? writable[0])?.id;
}

export function openNewTask(over: Partial<TaskData> = {}, calendarId?: string, options?: { typed?: boolean }) {
  const listId = calendarId ?? defaultTaskListId();
  if (!listId) {
    toast(t('tasks.noLists'), 'error');
    return;
  }
  useUi.getState().openTaskEditor({ mode: 'create', calendarId: listId, data: emptyTask(over), ...(options?.typed ? { typed: true } : {}) });
}

export function openEditTask(shown: Task) {
  // A later date of a repeating task opens the task itself.
  const task = shown.upcomingOf ?? shown;
  useUi.getState().openTaskEditor({ mode: 'edit', calendarId: task.calendarId, objectUrl: task.objectUrl, data: { ...task }, opened: currentRaw(task.objectUrl)?.data });
}

export async function quickAddTask(title: string, calendarId: string, due?: Date, more: Partial<Pick<TaskData, 'dueAllDay' | 'priority' | 'alarms' | 'rrule'>> = {}): Promise<boolean> {
  const data = emptyTask({ title, due, dueAllDay: true, ...more });
  try {
    await useData.getState().applyOps([{ type: 'create', calendarId, uid: data.uid, data: createTaskIcs(data) }]);
    return true;
  } catch (err) {
    toast(errorMessage(err), 'error');
    return false;
  }
}

/**
 * A task completed. Daybook: a repeating one moves on to its next date; the
 * date done stays behind as a completed task of its own (`record`), struck
 * through in the calendar and listed under Completed, as in Google Calendar.
 */
function completion(obj: ParsedObject, task: Task, calendarId: string): { data: string; record: WriteOp[] } {
  const data = setTaskCompleted(obj, true);
  if (!task.isRecurring || !task.due || /^STATUS:COMPLETED/m.test(data)) return { data, record: [] };
  const done = completedCopy(task);
  return { data, record: [{ type: 'create', calendarId, uid: done.uid, data: createTaskIcs(done) }] };
}

/** As saveEvent, for the task editor. */
export function saveTask(state: TaskEditorState, data: TaskData, calendarId: string, close: () => void): Promise<boolean> {
  const typed = data;
  const reopen = () => useUi.getState().openTaskEditor({ ...state, draft: { data: typed, calendarId } });
  return saveForm(async (send) => {
    if (state.mode === 'create') {
      await send(applyWithUndo([{ type: 'create', calendarId, uid: data.uid, data: createTaskIcs(data) }], createdMessage(calendarId, t('toast.taskCreated'))));
      return true;
    }
    const obj = getParsedObject(state.objectUrl!);
    if (!obj) throw new Error(t('data.itemMissing'));
    const now = readTask(obj);
    if (state.opened !== undefined && state.opened !== obj.data && now) data = taskEditsOnto(state.data, data, now);
    let ics = updateTaskIcs(obj, data);
    const ops: WriteOp[] = [];
    if (data.completed && !now?.completed) {
      // Done in the form as with its checkbox in a list: a repeating task moves on to its next date.
      const open = parseObject({ ...obj, etag: '', data: updateTaskIcs(obj, { ...data, completed: false, completedAt: undefined, status: now?.status ?? 'NEEDS-ACTION', percent: now?.percent ?? 0 }) });
      const task = open && readTask(open);
      if (open && task?.isRecurring) {
        const done = completion(open, task, calendarId);
        ics = done.data;
        ops.push(...done.record);
      }
    }
    if (calendarId !== state.calendarId) {
      // Found before the move: its subtasks go with it (a subtask belongs to a task of its own list).
      const below = subtasksOf(obj.uid, state.calendarId);
      await send(useData.getState().moveObject(obj.url, calendarId, ics, obj.uid));
      // The task itself is moved by now: a subtask that could not follow is said, and the others still go. So does the copy of the date done.
      let failure: unknown;
      for (const sub of below) await useData.getState().moveObject(sub.url, calendarId, sub.data, sub.uid).catch((err: unknown) => (failure = err));
      if (ops.length) await useData.getState().applyOps(ops).catch((err: unknown) => (failure = err));
      if (failure) toast(errorMessage(failure), 'error');
      else toast(t('toast.taskSaved'), 'success');
    } else {
      await send(applyWithUndo([{ type: 'update', url: obj.url, etag: obj.etag, data: ics }, ...ops], t('toast.taskSaved')));
    }
    return true;
  }, close, reopen);
}

/** Every task below the one with this UID, in its list. */
function subtasksOf(uid: string, calendarId: string): ParsedObject[] {
  const all = Object.values(useData.getState().objects[calendarId] ?? {}).flatMap((raw) => {
    const obj = parseObject(raw);
    const parent = obj?.kind === 'task' ? readTask(obj)?.parentUid : undefined;
    return obj && parent ? [{ obj, parent }] : [];
  });
  const found = new Map<string, ParsedObject>();
  // Read once each, so a circle of tasks naming one another ends too.
  for (const queue = [uid]; queue.length; ) {
    const up = queue.pop()!;
    for (const { obj, parent } of all) {
      if (parent !== up || obj.uid === uid || found.has(obj.url)) continue;
      found.set(obj.url, obj);
      queue.push(obj.uid);
    }
  }
  return [...found.values()];
}

export async function toggleTask(task: Task): Promise<boolean> {
  // A later date of a repeating task is not due yet: ticking it would complete
  // the date before it, so the task opens instead.
  if (task.upcomingOf) {
    openEditTask(task);
    return false;
  }
  const obj = getParsedObject(task.objectUrl);
  if (!obj) return false;
  const cal = useData.getState().calendars.find((c) => c.id === task.calendarId);
  if (cal?.readOnly) {
    toast(t('event.readOnly'), 'error');
    return false;
  }
  try {
    const { data, record } = task.completed ? { data: setTaskCompleted(obj, false), record: [] } : completion(obj, task, task.calendarId);
    const ops: WriteOp[] = [{ type: 'update', url: obj.url, etag: obj.etag, data }, ...record];
    await applyWithUndo(ops, task.completed ? t('toast.taskReopened') : t('toast.taskCompleted'));
    return true;
  } catch (err) {
    toast(errorMessage(err), 'error');
    return false;
  }
}

/**
 * Daybook: moves a task to `due` (a day when `allDay`), with Undo: a snooze
 * on the task card, a task dragged onto the calendar. A later date of a
 * repeating task is the task itself, which moves.
 */
export async function moveTask(shown: Task, due: Date, allDay: boolean, message: string): Promise<boolean> {
  const task = shown.upcomingOf ?? shown;
  const obj = getParsedObject(task.objectUrl);
  if (!obj) {
    toast(t('data.itemMissing'), 'error');
    return false;
  }
  try {
    const ics = moveTaskIcs(obj, movedTaskData(task, due, allDay));
    await applyWithUndo([{ type: 'update', url: obj.url, etag: obj.etag, data: ics }], message);
    return true;
  } catch (err) {
    toast(errorMessage(err), 'error');
    return false;
  }
}

/** Daybook: puts overdue tasks on `day` together, with one Undo for them all. */
export async function catchUpTasks(tasks: readonly Task[], day: Date, message: (n: number) => string): Promise<boolean> {
  const now = new Date();
  try {
    const ops = tasks.flatMap((task): WriteOp[] => {
      const obj = getParsedObject(task.objectUrl);
      if (!obj) return [];
      const { due, allDay } = caughtUp(task, day, now);
      return [{ type: 'update', url: obj.url, etag: obj.etag, data: moveTaskIcs(obj, movedTaskData(task, due, allDay)) }];
    });
    if (!ops.length) return false;
    await applyWithUndo(ops, message(ops.length));
    return true;
  } catch (err) {
    toast(errorMessage(err), 'error');
    return false;
  }
}

export async function deleteTask(task: Task): Promise<boolean> {
  const below = subtasksOf(task.uid, task.calendarId);
  const ok = await useUi.getState().confirm({
    title: t('confirm.deleteTaskTitle'),
    message: below.length ? t(below.length === 1 ? 'confirm.deleteTaskAndOne' : 'confirm.deleteTaskAndSome', { title: task.title || t('grid.noTitle'), n: below.length }) : t('confirm.deleteTask', { title: task.title || t('grid.noTitle') }),
    confirmLabel: t('confirm.delete'),
    danger: true,
  });
  if (!ok) return false;
  try {
    await applyWithUndo([{ type: 'delete', url: task.objectUrl, etag: task.etag }, ...below.map((sub) => ({ type: 'delete' as const, url: sub.url, etag: sub.etag }))], t('toast.taskDeleted'));
    return true;
  } catch (err) {
    toast(errorMessage(err), 'error');
    return false;
  }
}

// -----------------------------------------------------------------------------
// Sync

/**
 * Brings every account and feed up to date now (the hidden R key, "Try
 * again"). The app syncs by itself (lib/autoSync.ts), so a refresh that
 * works says nothing; one that fails says why, unless `silent`.
 */
export async function syncNow(silent = false) {
  try {
    await refreshNow();
  } catch (err) {
    if (!silent) toast(t('toast.syncFailed', { error: errorMessage(err) }), 'error');
  }
}
