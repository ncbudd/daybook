import { useMemo, useRef } from 'react';
import { addDays, startOfDay } from 'date-fns';
import { MapPin, Repeat, CalendarX2, Check } from 'lucide-react';
import { useCalendarMap, useOccurrences, useTasks } from '@/hooks/useCalendarData';
import { useFormat } from '@/hooks/useFormat';
import { useNow } from '@/hooks/useNow';
import { usePeriodTransition } from '@/hooks/usePeriodTransition';
import { isSameDay, viewRange } from '@/lib/date';
import { toggleTask } from '@/lib/actions';
import { useKeyboardPhone } from '@/hooks/useKeyboardPhone';
import { handleEventKeys } from '@/daybook/eventKeys';
import { openTaskCard } from '@/daybook/TaskCard';
import { taskItemKey, tasksInRange } from '@/lib/ical/tasks';
import type { Occurrence, Task } from '@/lib/ical/types';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { useT } from '@/i18n';
import { EventDot, OffNote } from './EventChip';
import { DEFAULT_TASK_COLOR, calendarColor, eventColor, readableText } from '@/lib/color';
import { shownTitle } from '@/lib/hidden';
import { DayWeather } from '@/daybook/DayWeather';

export type Row = { kind: 'event'; occ: Occurrence } | { kind: 'task'; task: Task };

/** Daybook: a narrow column breaks a range at its dash ("9:30 AM –" / "9:45 AM"), never inside a time ("9:45" / "AM"). */
function keepTimesWhole(text: string): string {
  return text.replace(/(\d) ([AaPp]\.?[Mm]\.?)/g, '$1\u00a0$2');
}

/** A day's tasks by due time (the list comes in store order, which put 12:26 before 12:11). Stable for equal times. */
export function byDue<T extends { due?: Date }>(tasks: readonly T[]): T[] {
  return [...tasks].sort((a, b) => (a.due?.getTime() ?? 0) - (b.due?.getTime() ?? 0));
}

/**
 * One day's rows in time order: all-day events, days a multi-day event passes
 * through and tasks with a date only come first; then the timed ones, events by
 * start and tasks by due time together. At the same time an event goes before a
 * task; equal rows keep the order they came in (tasks arrive by `byDue`).
 */
export function byTime(rows: readonly Row[], day: Date): Row[] {
  const dayStart = startOfDay(day).getTime();
  const rank = (row: Row): [number, number, number] => {
    if (row.kind === 'task') return row.task.dueAllDay || !row.task.due ? [0, 0, 1] : [1, row.task.due.getTime(), 1];
    const start = row.occ.start.getTime();
    return row.occ.allDay || start < dayStart ? [0, 0, 0] : [1, start, 0];
  };
  return rows
    .map((row, i) => ({ row, i, r: rank(row) }))
    .sort((a, b) => a.r[0] - b.r[0] || a.r[1] - b.r[1] || a.r[2] - b.r[2] || a.i - b.i)
    .map((x) => x.row);
}

export function AgendaView() {
  const t = useT();
  const fmt = useFormat();
  const now = useNow();
  const date = useUi((s) => s.date);
  const openPopover = useUi((s) => s.openPopover);
  const goTo = useUi((s) => s.goTo);
  const settings = useSettings();
  const range = useMemo(() => viewRange('agenda', date, settings.weekStartsOn), [date, settings.weekStartsOn]);
  const occurrences = useOccurrences(range);
  const tasks = useTasks();
  const calendars = useCalendarMap();
  const list = useRef<HTMLDivElement>(null);
  const keyboardPhone = useKeyboardPhone();
  // Another stretch of days fades in.
  usePeriodTransition([list], range.start.getTime(), 'fade');

  const groups = useMemo(() => {
    const map = new Map<number, Row[]>();
    const push = (day: Date, row: Row) => {
      const k = startOfDay(day).getTime();
      map.set(k, [...(map.get(k) ?? []), row]);
    };
    for (const occ of occurrences) {
      // Multi-day events are listed on each day they cover within the range.
      let d = occ.start < range.start ? range.start : startOfDay(occ.start);
      let guard = 0;
      do {
        push(d, { kind: 'event', occ });
        d = addDays(d, 1);
      } while (d < occ.end && d < range.end && guard++ < 60);
    }
    if (settings.showTasksInCalendar) {
      for (const task of byDue(tasksInRange(tasks, range.start, range.end, settings.showCompletedTasks))) push(task.due!, { kind: 'task', task });
    }
    return [...map.entries()].map(([k, rows]): [number, Row[]] => [k, byTime(rows, new Date(k))]).sort((a, b) => a[0] - b[0]);
  }, [occurrences, tasks, range, settings.showTasksInCalendar, settings.showCompletedTasks]);

  if (!groups.length) {
    return (
      <div ref={list} data-pager className="text-text-weak flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <CalendarX2 size={48} strokeWidth={1.25} className="text-text-hint" />
        <p>{t('grid.agendaEmpty')}</p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-x-hidden overflow-y-auto">
      {/* At the bottom on a phone, room for the last day to scroll out from under the new-event button. */}
      <div ref={list} data-pager className="mx-auto max-w-3xl px-3 pt-2 pb-20 kp:pt-0 kp:pb-1 sm:px-6 sm:pb-2">
        {groups.map(([k, rows]) => {
          const day = new Date(k);
          const today = isSameDay(day, now);
          return (
            // Days off screen are not laid out (weeks of rows took a phone a second or two), and count with about the height they will have.
            // The margin leaves the outline of a focused row room at the edge.
            <section
              key={k}
              className="border-border-weak -mx-1 flex gap-4 border-b px-1 py-3 [content-visibility:auto] last:border-b-0 kp:gap-2 kp:py-1.5"
              style={{ containIntrinsicBlockSize: `auto ${rows.length * (keyboardPhone ? 28 : 40) + 24}px` }}
            >
              {/* Daybook: the date stays at the top of the screen while its day scrolls past. */}
              <div className="sticky top-2 flex w-14 shrink-0 flex-col items-stretch gap-1 self-start sm:w-24">
              <button type="button" data-agenda-day-header onClick={() => goTo(day, 'day')} className="flex flex-col items-center gap-0.5 pt-0.5 sm:flex-row sm:gap-2.5">
                <span
                  className={`flex h-9 w-9 shrink-0 db-serif items-center justify-center rounded-full text-xl font-semibold ${today ? 'bg-primary text-primary-contrast' : ''}`}
                >
                  {day.getDate()}
                </span>
                <span className={`flex flex-col text-[0.6875rem] leading-tight font-semibold uppercase max-sm:items-center ${today ? 'text-primary' : 'text-text-weak'}`}>
                  <span>{fmt.weekdayShort(day)}</span>
                  <span className="font-normal">{fmt.date(day, { month: 'short' }).replace('.', '')}</span>
                </span>
              </button>
              <DayWeather day={day} className="sm:justify-start" />
              </div>
              <ul className="min-w-0 flex-1">
                {rows.map((row) => {
                  if (row.kind === 'task') {
                    // A task reads like an event: a ring where an event has its dot (ticked off when done), the time, the title.
                    const task = row.task;
                    const readOnly = !!calendars.get(task.calendarId)?.readOnly;
                    const c = calendarColor(calendars.get(task.calendarId)?.color ?? DEFAULT_TASK_COLOR, DEFAULT_TASK_COLOR);
                    return (
                      <li key={taskItemKey(task)} data-agenda-task className="@container hover:bg-bg-weak flex items-start gap-3 rounded-lg px-2 py-2 kp:py-1">
                        {/* The ring ticks the task off; its hit area reaches beyond it (44 px for a finger). */}
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={task.completed}
                          aria-label={task.title || t('grid.noTitle')}
                          disabled={readOnly}
                          onClick={() => { if (!readOnly) void toggleTask(task); }}
                          className="relative mt-1.5 flex h-2.5 w-2.5 shrink-0 items-center justify-center rounded-full after:absolute after:-inset-2 disabled:cursor-default disabled:opacity-50 pointer-coarse:after:-inset-[17px]"
                          style={{ boxShadow: `inset 0 0 0 1.5px ${c}`, background: task.completed ? c : 'transparent' }}
                        >
                          {task.completed && <Check size={7} strokeWidth={4} color={readableText(c)} />}
                        </button>
                        <button type="button" className="flex min-w-0 flex-1 flex-wrap items-start gap-x-3 text-left @max-[15rem]:gap-y-0.5" onClick={(e) => openTaskCard(task, e.currentTarget)}>
                          {/* When the row is narrow (a small screen, large text) the time sits above the title and the title may take two lines. */}
                          <span className="text-text-weak w-[5.5rem] shrink-0 pt-px kp:w-[4.25rem] text-[0.8125rem] tabular-nums sm:w-28 @max-[15rem]:w-auto @max-[15rem]:min-w-0 @max-[15rem]:shrink @max-[15rem]:grow @max-[15rem]:basis-0">{task.dueAllDay ? '' : fmt.time(task.due!)}</span>
                          <span className={`block min-w-0 flex-1 truncate font-semibold @max-[15rem]:basis-full @max-[15rem]:line-clamp-2 @max-[15rem]:break-words @max-[15rem]:whitespace-normal ${task.completed ? 'text-text-weak line-through' : ''}`}>{task.title || t('grid.noTitle')}</span>
                        </button>
                      </li>
                    );
                  }
                  const occ = row.occ;
                  const color = eventColor(occ.color, calendars.get(occ.calendarId)?.color);
                  const declined = occ.selfStatus === 'DECLINED';
                  // Past ones keep their contrast: weaker text, not faded out.
                  const past = (settings.dimPastEvents && occ.end < now) || declined;
                  const multiDay = occ.end > occ.start && !isSameDay(occ.start, new Date(occ.end.getTime() - 1));
                  let time: string;
                  if (occ.allDay) time = t('grid.allDay');
                  else if (multiDay && !isSameDay(occ.start, day)) time = isSameDay(new Date(occ.end.getTime() - 1), day) ? `– ${fmt.time(occ.end)}` : t('grid.allDay');
                  // The start alone on a keyboard phone: a range (or a dash) takes a second line there, and half the days on screen.
                  else if (multiDay) time = keyboardPhone ? fmt.time(occ.start) : `${fmt.time(occ.start)} –`;
                  else time = keyboardPhone ? fmt.time(occ.start) : fmt.timeRange(occ.start, occ.end);
                  return (
                    <li key={occ.key + k} className="@container">
                      <button
                        type="button"
                        data-occ={occ.key}
                        onKeyDown={(e) => void handleEventKeys(e, occ)}
                        className="hover:bg-bg-weak flex w-full flex-wrap items-start gap-x-3 rounded-lg px-2 py-2 text-left kp:py-1 @max-[15rem]:gap-y-0.5"
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          openPopover({ occurrence: occ, anchor: { x: r.left, y: r.top, width: Math.min(r.width, 320), height: r.height }, viaKeyboard: e.detail === 0 });
                        }}
                      >
                        <EventDot color={color} reply={occ.selfStatus} className="mt-1.5 h-2.5 w-2.5" />
                        {/* When the row is narrow (a small screen, large text) the time sits above the title and the title may take two lines. */}
                        <span className="text-text-weak w-[5.5rem] shrink-0 pt-px kp:w-[4.25rem] text-[0.8125rem] tabular-nums sm:w-28 @max-[15rem]:w-auto @max-[15rem]:min-w-0 @max-[15rem]:shrink @max-[15rem]:grow @max-[15rem]:basis-0">{keepTimesWhole(time)}</span>
                        <span className="min-w-0 flex-1 @max-[15rem]:basis-full @max-[15rem]:pl-[1.375rem]">
                          <span className={`block truncate font-semibold @max-[15rem]:line-clamp-2 @max-[15rem]:break-words @max-[15rem]:whitespace-normal ${past ? 'text-text-weak' : ''} ${occ.status === 'CANCELLED' || declined ? 'line-through' : ''}`}>
                            {shownTitle(occ, t)}
                            <OffNote cancelled={occ.status === 'CANCELLED'} reply={occ.selfStatus} />
                            {occ.isRecurring && <Repeat size={12} className="text-text-hint ml-1.5 inline-block" />}
                          </span>
                          {!occ.hidden && occ.location && (
                            <span className="text-text-weak flex items-center gap-1 truncate text-[0.8125rem]">
                              <MapPin size={12} className="shrink-0" />
                              <span className="truncate">{occ.location}</span>
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
