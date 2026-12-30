// Daybook: the tasks panel's smart lists (Today, Upcoming, Anytime, Done), the
// groups inside each, and the sort choices. Pure: the panel passes the time.
//
// Every open task is in exactly one of Today, Upcoming and Anytime:
//   - a task whose start (defer) date is after today waits in Upcoming, whatever
//     its due date; it is not "due" yet;
//   - one with a due date is in Today when it is due today or is overdue, and
//     in Upcoming when it is due later;
//   - one with no due date is in Today when its start date has come, and in
//     Anytime when it has no date at all.
// A completed task is in Done.
import { addDays, startOfDay } from 'date-fns';
import type { Task, TaskData } from '@/lib/ical/types';
import { isOpenTask } from '@/lib/ical/tasks';

export type SmartList = 'today' | 'upcoming' | 'anytime' | 'done';
export const SMART_LISTS: readonly SmartList[] = ['today', 'upcoming', 'anytime', 'done'];
export type TaskSort = 'date' | 'priority' | 'title' | 'created';
export const TASK_SORTS: readonly TaskSort[] = ['date', 'priority', 'title', 'created'];

/** A stored value that is not one of ours (a damaged or newer store) is the default. */
export function smartListOr(value: unknown): SmartList {
  return SMART_LISTS.includes(value as SmartList) ? (value as SmartList) : 'today';
}
export function taskSortOr(value: unknown): TaskSort {
  return TASK_SORTS.includes(value as TaskSort) ? (value as TaskSort) : 'date';
}

/** The list a task is in at `now`. */
export function smartListOf(task: Pick<Task, 'due' | 'start' | 'completed' | 'status'>, now: Date): SmartList {
  if (!isOpenTask(task)) return 'done';
  const tomorrow = addDays(startOfDay(now), 1);
  if (task.start && task.start >= tomorrow) return 'upcoming';
  if (!task.due) return task.start ? 'today' : 'anytime';
  return task.due < tomorrow ? 'today' : 'upcoming';
}

export type GroupKind = 'overdue' | 'today' | 'started' | 'tomorrow' | 'upcoming' | 'noDate' | 'doneDay' | 'doneEarlier';

export interface TaskGroup {
  /** Unique within the list; a done day is `done:YYYY-MM-DD`. */
  id: string;
  kind: GroupKind;
  /** The day of a done group. */
  day?: Date;
  tasks: Task[];
}

/** The day a completed task was completed: its completion time, else when it was last changed. */
export function completionDay(task: Task): Date | undefined {
  const at = task.completedAt ?? task.modified;
  return at && !Number.isNaN(at.getTime()) ? startOfDay(at) : undefined;
}

/** The date a task is placed by in Upcoming: its start while that is ahead, else its due date. */
function placedBy(task: Task, tomorrow: Date): Date | undefined {
  return task.start && task.start >= tomorrow ? task.start : task.due;
}

function dayId(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Orders tasks by `sort`; ties fall back to the date, then to the newest first. Completed tasks are newest-completed first. */
export function sortBy(tasks: readonly Task[], sort: TaskSort, now = new Date()): Task[] {
  const tomorrow = addDays(startOfDay(now), 1);
  const when = (t: Task) => (placedBy(t, tomorrow) ?? t.start)?.getTime() ?? Infinity;
  const prio = (t: Task) => t.priority || 10;
  const created = (t: Task) => t.created?.getTime() ?? 0;
  // Infinity - Infinity is NaN: tasks without a date are equal.
  const byDate = (a: Task, b: Task) => (when(a) === when(b) ? 0 : when(a) < when(b) ? -1 : 1);
  const cmp = (a: Task, b: Task): number => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    if (a.completed) return doneNewestFirst(a, b);
    let r = 0;
    if (sort === 'priority') r = prio(a) - prio(b) || byDate(a, b);
    else if (sort === 'title') r = a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
    else if (sort === 'created') r = created(b) - created(a);
    else r = byDate(a, b) || prio(a) - prio(b);
    return r || created(b) - created(a) || a.title.localeCompare(b.title);
  };
  return [...tasks].sort(cmp);
}

/** The groups of `tasks` (all in `list`) in the order they are shown, empty ones left out. */
export function buildGroups(tasks: readonly Task[], list: SmartList, now: Date, sort: TaskSort = 'date'): TaskGroup[] {
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);
  const dayAfter = addDays(today, 2);
  if (list === 'done') {
    // Newest day first, tasks of a day newest first, whatever the sort says.
    const days = new Map<string, TaskGroup>();
    const earlier: Task[] = [];
    for (const task of [...tasks].sort(doneNewestFirst)) {
      const day = completionDay(task);
      if (!day) {
        earlier.push(task);
        continue;
      }
      const id = `done:${dayId(day)}`;
      const group = days.get(id) ?? { id, kind: 'doneDay' as const, day, tasks: [] };
      group.tasks.push(task);
      days.set(id, group);
    }
    const out = [...days.values()].sort((a, b) => b.day!.getTime() - a.day!.getTime());
    if (earlier.length) out.push({ id: 'done:earlier', kind: 'doneEarlier', tasks: earlier });
    return out;
  }
  const sorted = sortBy(tasks, sort, now);
  const order: GroupKind[] = list === 'today' ? ['overdue', 'today', 'started'] : list === 'upcoming' ? ['tomorrow', 'upcoming'] : ['noDate'];
  const map = new Map<GroupKind, Task[]>(order.map((k) => [k, []]));
  for (const task of sorted) {
    let kind: GroupKind;
    if (list === 'anytime') kind = 'noDate';
    else if (list === 'today') {
      if (!task.due) kind = 'started';
      else kind = (task.dueAllDay ? task.due < today : task.due < now) ? 'overdue' : 'today';
    } else {
      const at = placedBy(task, tomorrow);
      kind = at && at < dayAfter ? 'tomorrow' : 'upcoming';
    }
    map.get(kind)!.push(task);
  }
  return order.filter((k) => map.get(k)!.length).map((k) => ({ id: k, kind: k, tasks: map.get(k)! }));
}

/** The open tasks of `tasks` that are overdue at `now`, subtasks too. */
export function overdueTasks(tasks: readonly Task[], now: Date): Task[] {
  const open = tasks.filter((x) => smartListOf(x, now) === 'today');
  return buildGroups(open, 'today', now).find((g) => g.kind === 'overdue')?.tasks ?? [];
}

function doneNewestFirst(a: Task, b: Task): number {
  return ((b.completedAt ?? b.modified)?.getTime() ?? 0) - ((a.completedAt ?? a.modified)?.getTime() ?? 0);
}

/** How many open tasks are in each list (for the numbers on the buttons); `done` counts completed tasks. */
export function listCounts(tasks: readonly Task[], now: Date): Record<SmartList, number> {
  const out: Record<SmartList, number> = { today: 0, upcoming: 0, anytime: 0, done: 0 };
  for (const task of tasks) out[smartListOf(task, now)] += 1;
  return out;
}

/** Whether the start (defer) date is on a later day than the due date. */
export function startAfterDue(task: Pick<TaskData, 'start' | 'due'>): boolean {
  return !!task.start && !!task.due && startOfDay(task.start) > startOfDay(task.due);
}
