// Daybook: a task dropped on the calendar (see taskSchedule.ts): found by its
// object URL, moved with Undo.
import type { DragEvent } from 'react';
import { getParsedObject } from '@/hooks/useCalendarData';
import { moveTask } from '@/lib/actions';
import { readTask } from '@/lib/ical/tasks';
import type { Task } from '@/lib/ical/types';
import { useData } from '@/store/data';
import { droppedTaskUrl } from './taskSchedule';

/** The task a drop carries, unless it is in a list that cannot be changed. */
export function droppedTask(e: DragEvent): Task | undefined {
  const url = droppedTaskUrl(e);
  if (!url) return undefined;
  const obj = getParsedObject(url);
  const task = obj ? readTask(obj) : undefined;
  if (!task) return undefined;
  const list = useData.getState().calendars.find((c) => c.id === task.calendarId);
  return list?.readOnly ? undefined : task;
}

/** Moves the task dropped to `due`; `label` words where to, for the toast ("Fri, Nov 7, 3:00 PM"). */
export function dropTaskAt(e: DragEvent, due: Date, allDay: boolean, label: string): void {
  e.preventDefault();
  const task = droppedTask(e);
  if (!task) return;
  if (task.due && task.due.getTime() === due.getTime() && task.dueAllDay === allDay) return;
  void moveTask(task, due, allDay, `Moved to ${label}`);
}
