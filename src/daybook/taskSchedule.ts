// Daybook: moving a task to another day or time — the snooze choices on the
// task card, and a task dragged from the task list (or from its place in the
// calendar) onto a day or an hour.
import { addDays, differenceInCalendarDays, startOfDay } from 'date-fns';
import { minutesOfDay, setMinutesOfDay } from '@/lib/date';
import type { DragEvent } from 'react';
import type { Task, TaskData } from '@/lib/ical/types';

export interface SnoozeChoice {
  id: 'later' | 'tomorrow' | 'weekend' | 'nextWeek';
  label: string;
  due: Date;
  allDay: boolean;
}

/** "Later today" is three hours from now, on the next half hour… */
const LATER_MS = 3 * 3600000;
/** …and is not offered after this time of day (it would fall at night). */
const LATER_UNTIL_MIN = 20 * 60;

/** The same task, due at `due` (a day when `allDay`); its start moves with it, so it stays before the due date. */
export function movedTaskData(task: TaskData, due: Date, allDay: boolean): TaskData {
  let start = task.start;
  if (start && task.due) {
    // By days and minutes on the clock: a day of 23 or 25 hours in between does not move it to another hour, or day.
    const moved = addDays(start, differenceInCalendarDays(due, task.due));
    const minutes = minutesOfDay(due) - minutesOfDay(task.due);
    // A day-long task has no hour, and the start of a timed one at midnight is a day: an earlier time never pulls either to the day before.
    if (allDay || (!task.dueAllDay && !minutesOfDay(start))) start = startOfDay(moved);
    else start = minutes ? new Date(moved.getTime() + minutes * 60000) : moved;
  }
  if (start && start > due) start = due;
  return { ...task, due, dueAllDay: allDay, start };
}

/**
 * An overdue task put on `day`: as {@link onDay}, but one whose time of day has passed today is due today without a
 * time, or it would be overdue again at once.
 */
export function caughtUp(task: Task, day: Date, now = new Date()): { due: Date; allDay: boolean } {
  const at = onDay(task, day);
  return at.allDay || at.due > now ? at : { due: startOfDay(day), allDay: true };
}

/** On `day`: a day-long task stays day-long, a timed one keeps its time of day. */
function onDay(task: Task, day: Date): { due: Date; allDay: boolean } {
  if (!task.due || task.dueAllDay) return { due: startOfDay(day), allDay: true };
  return { due: setMinutesOfDay(startOfDay(day), minutesOfDay(task.due)), allDay: false };
}

/**
 * The snooze choices for `task` now: later today (until 8 PM), tomorrow,
 * this weekend (Saturday; Monday to Thursday only) and next week (Monday).
 * A day-long task stays day-long; a timed one keeps its time of day.
 */
export function snoozeChoices(task: Task, now = new Date()): SnoozeChoice[] {
  const out: SnoozeChoice[] = [];
  const today = startOfDay(now);
  if (minutesOfDay(now) < LATER_UNTIL_MIN) {
    const halfHour = 30 * 60000;
    const later = new Date(Math.ceil((now.getTime() + LATER_MS) / halfHour) * halfHour);
    out.push({ id: 'later', label: 'Later today', due: later, allDay: false });
  }
  const tomorrow = onDay(task, addDays(today, 1));
  out.push({ id: 'tomorrow', label: 'Tomorrow', ...tomorrow });
  const dow = now.getDay(); // 0 Sunday … 6 Saturday
  if (dow >= 1 && dow <= 4) out.push({ id: 'weekend', label: 'This weekend', ...onDay(task, addDays(today, 6 - dow)) });
  // On a Sunday the coming Monday is tomorrow: next week is the Monday after.
  const toMonday = dow === 0 ? 8 : ((8 - dow) % 7) || 7;
  out.push({ id: 'nextWeek', label: 'Next week', ...onDay(task, addDays(today, toMonday)) });
  // A choice that leaves the task where it is (one due tomorrow, "Tomorrow") is no choice.
  return out.filter((c) => !task.due || c.due.getTime() !== task.due.getTime() || c.allDay !== task.dueAllDay);
}

// -----------------------------------------------------------------------------
// Drag and drop (mouse; a phone moves tasks with the snooze choices)

export const TASK_DRAG_TYPE = 'application/x-daybook-task';

/** Puts `task` on a drag that starts at its row or chip. A later date of a repeating task does not move. */
export function startTaskDrag(e: DragEvent, task: Task): void {
  if (task.upcomingOf) {
    e.preventDefault();
    return;
  }
  e.dataTransfer.setData(TASK_DRAG_TYPE, task.objectUrl);
  e.dataTransfer.setData('text/plain', task.title);
  e.dataTransfer.effectAllowed = 'move';
  e.stopPropagation();
}

/** Whether a drag carries a task (its data can only be read on the drop). */
export function carriesTask(e: DragEvent): boolean {
  return Array.from(e.dataTransfer.types).includes(TASK_DRAG_TYPE);
}

/** The object URL of the task dropped, if a task was. */
export function droppedTaskUrl(e: DragEvent): string | undefined {
  return e.dataTransfer.getData(TASK_DRAG_TYPE) || undefined;
}

/** Where a task dropped on a day (month view, the all-day row) goes: that day, keeping a time it had. */
export function dropOnDay(task: Task, day: Date): { due: Date; allDay: boolean } {
  return onDay(task, day);
}
