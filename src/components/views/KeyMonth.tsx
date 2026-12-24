import { useMemo, useRef } from 'react';
import { addDays, addMonths, isSameMonth, startOfDay, startOfMonth } from 'date-fns';
import { Check } from 'lucide-react';
import { useCalendarMap, useOccurrences, useTasks } from '@/hooks/useCalendarData';
import { useFormat } from '@/hooks/useFormat';
import { useNow } from '@/hooks/useNow';
import { usePeriodTransition } from '@/hooks/usePeriodTransition';
import { useTextScale } from '@/hooks/useTextScale';
import { isSameDay, viewRange } from '@/lib/date';
import { DEFAULT_TASK_COLOR, calendarColor, eventColor } from '@/lib/color';
import { shownTitle } from '@/lib/hidden';
import { taskItemKey, tasksInRange } from '@/lib/ical/tasks';
import type { PartStat } from '@/lib/ical/types';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { useT } from '@/i18n';
import { handleEventKeys } from '@/daybook/eventKeys';
import { handleKeyMove } from '@/daybook/keyMove';
import { openTaskCard } from '@/daybook/TaskCard';
import { byDue, byTime, type Row } from './AgendaView';
import { EventDot, OffNote } from './EventChip';

/** Height of the weeks together, in px at the normal text size: the same for five weeks and six, so that nothing below them jumps. */
const WEEKS_PX = 150;
/** Dots a day shows at most. */
const MAX_DOTS = 4;

/** The events and tasks of the month's six weeks by day (local midnight, ms), each day's in time order. */
function useMonthDays(month: Date): { start: Date; end: Date; days: Map<number, Row[]> } {
  const weekStartsOn = useSettings((s) => s.weekStartsOn);
  const showTasks = useSettings((s) => s.showTasksInCalendar);
  const showCompleted = useSettings((s) => s.showCompletedTasks);
  const first = startOfMonth(month).getTime();
  const range = useMemo(() => viewRange('month', new Date(first), weekStartsOn), [first, weekStartsOn]);
  const occurrences = useOccurrences(range);
  const tasks = useTasks();
  return useMemo(() => {
    const days = new Map<number, Row[]>();
    const push = (day: Date, row: Row) => {
      const list = days.get(day.getTime());
      if (list) list.push(row);
      else days.set(day.getTime(), [row]);
    };
    for (const occ of occurrences) {
      let day = occ.start < range.start ? range.start : startOfDay(occ.start);
      // An event without a length is on the day it starts.
      do {
        push(day, { kind: 'event', occ });
        day = addDays(day, 1);
      } while (day < occ.end && day < range.end);
    }
    if (showTasks) for (const task of byDue(tasksInRange(tasks, range.start, range.end, showCompleted))) push(startOfDay(task.due!), { kind: 'task', task });
    for (const [day, rows] of days) days.set(day, byTime(rows, new Date(day)));
    return { ...range, days };
  }, [occurrences, tasks, range, showTasks, showCompleted]);
}

/**
 * Daybook: the month on a keyboard phone (useKeyboardPhone.ts). A day is too
 * small there for titles and showed only "+3": it has a coloured dot for each
 * event instead, and the day chosen has its events listed underneath. The
 * arrow keys move the day, Enter opens it (useShortcuts.ts); a tap chooses a
 * day and a second one opens it.
 */
export function KeyMonth({ peek = false }: { peek?: boolean }) {
  const fmt = useFormat();
  const date = useUi((s) => s.date);
  const scale = useTextScale();
  const shown = useMonthDays(date);
  const pager = useRef<HTMLDivElement>(null);
  usePeriodTransition([pager], shown.start.getTime());

  return (
    <div className="flex h-full min-h-0 flex-col overflow-x-clip select-none">
      <div className="grid shrink-0 grid-cols-7 pt-0.5">
        {Array.from({ length: 7 }, (_, i) => addDays(shown.start, i)).map((d) => (
          <div key={d.getDay()} className="text-text-weak text-center text-[0.625rem] leading-4 font-semibold uppercase">
            {fmt.weekdayNarrow(d)}
          </div>
        ))}
      </div>
      <div ref={pager} data-pager className="border-border-weak relative shrink-0 border-b" style={{ height: Math.round(WEEKS_PX * scale) }}>
        <DotWeeks month={date} chosen={date} shown={shown} />
        {peek && <PeerWeeks month={addMonths(date, -1)} side={-1} />}
        {peek && <PeerWeeks month={addMonths(date, 1)} side={1} />}
      </div>
      <DayList day={date} rows={shown.days.get(startOfDay(date).getTime()) ?? []} />
    </div>
  );
}

/** A month drawn beside the one on screen during a swipe. */
function PeerWeeks({ month, side }: { month: Date; side: -1 | 1 }) {
  return <DotWeeks month={month} shown={useMonthDays(month)} side={side} />;
}

function DotWeeks({ month, chosen, shown, side }: { month: Date; chosen?: Date; shown: ReturnType<typeof useMonthDays>; side?: -1 | 1 }) {
  const t = useT();
  const fmt = useFormat();
  const now = useNow();
  const calendars = useCalendarMap();
  const all: Date[] = [];
  for (let d = shown.start; d < shown.end; d = addDays(d, 1)) all.push(d);

  const dot = (row: Row): { color: string; reply?: PartStat } =>
    row.kind === 'event'
      ? { color: eventColor(row.occ.color, calendars.get(row.occ.calendarId)?.color), reply: row.occ.selfStatus }
      : { color: calendarColor(calendars.get(row.task.calendarId)?.color, DEFAULT_TASK_COLOR) };

  return (
    <div
      data-pager-peer={side}
      inert={!!side}
      aria-hidden={side ? true : undefined}
      className={`grid h-full grid-cols-7 ${side ? `absolute inset-y-0 w-full ${side === -1 ? 'right-full' : 'left-full'}` : ''}`}
      style={{ gridAutoRows: 'minmax(0, 1fr)' }}
    >
      {all.map((d) => {
        const rows = shown.days.get(d.getTime()) ?? [];
        const today = isSameDay(d, now);
        const on = !!chosen && isSameDay(d, chosen);
        return (
          <button
            key={d.getTime()}
            type="button"
            // The arrows move between the days, not Tab: 42 stops would be in the way.
            tabIndex={-1}
            data-day={side ? undefined : d.getTime()}
            aria-label={`${fmt.date(d, { weekday: 'long', month: 'long', day: 'numeric' })}${today ? `, ${t('nav.today')}` : ''}`}
            aria-current={today ? 'date' : undefined}
            aria-pressed={on}
            onClick={() => {
              const ui = useUi.getState();
              if (on) ui.goTo(d, 'day');
              else ui.setDate(d);
            }}
            className={`flex min-w-0 flex-col items-center justify-center gap-px rounded-md ${on ? 'ring-text ring-[1.5px] ring-inset' : ''}`}
          >
            <span className={`db-serif flex h-4 min-w-4 items-center justify-center rounded-full px-0.5 text-[0.75rem] leading-none font-semibold ${today ? 'bg-primary text-primary-contrast' : isSameMonth(d, month) ? '' : 'text-text-hint'}`}>
              {d.getDate()}
            </span>
            <span className="flex h-[5px] gap-0.5">
              {rows.slice(0, MAX_DOTS).map((row, i) => (
                <EventDot key={i} {...dot(row)} className="h-[5px] w-[5px]" />
              ))}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** The chosen day's events and tasks, one line each. */
function DayList({ day, rows }: { day: Date; rows: Row[] }) {
  const t = useT();
  const fmt = useFormat();
  const now = useNow();
  const calendars = useCalendarMap();
  const dim = useSettings((s) => s.dimPastEvents);
  const line = 'relative flex w-full items-center gap-2 rounded-md px-1.5 py-[3px] text-left text-[0.8125rem] leading-[1.125rem]';
  const time = 'text-text-weak w-[4.25rem] shrink-0 truncate text-[0.75rem] tabular-nums';
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pt-1 pb-1">
      <h2 className="db-serif px-1.5 text-[0.8125rem] leading-5 font-semibold" aria-live="polite">
        {fmt.date(day, { weekday: 'short', month: 'short', day: 'numeric' })}
        {rows.length === 0 && <span className="text-text-weak font-normal"> · {t('hint.nothing')}</span>}
      </h2>
      {rows.map((row) => {
        if (row.kind === 'task') {
          const { task } = row;
          const c = calendarColor(calendars.get(task.calendarId)?.color, DEFAULT_TASK_COLOR);
          return (
            <div key={taskItemKey(task)} data-task>
              <button type="button" className={line} onClick={(e) => openTaskCard(task, e.currentTarget)}>
                <span className={time}>{task.dueAllDay ? '' : fmt.time(task.due!)}</span>
                <span aria-hidden className="flex h-2.5 w-2.5 shrink-0 items-center justify-center rounded-full" style={{ boxShadow: `inset 0 0 0 1.5px ${c}` }}>
                  {task.completed && <Check size={8} strokeWidth={4} color={c} />}
                </span>
                <span className={`truncate ${task.completed ? 'text-text-weak line-through' : ''}`}>{task.title || t('grid.noTitle')}</span>
              </button>
            </div>
          );
        }
        const { occ } = row;
        const off = occ.status === 'CANCELLED' || occ.selfStatus === 'DECLINED';
        const before = occ.start < startOfDay(day);
        return (
          <button
            key={occ.key}
            type="button"
            data-occ={occ.key}
            className={line}
            onKeyDown={(e) => void (handleKeyMove(e, occ, { byWeek: true, resizable: false }) || handleEventKeys(e, occ))}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              useUi.getState().openPopover({ occurrence: occ, anchor: { x: r.left, y: r.top, width: r.width, height: r.height }, viaKeyboard: e.detail === 0 });
            }}
          >
            {/* The last day of one that began before: when it ends. */}
            <span className={time}>{occ.allDay || (before && occ.end >= addDays(startOfDay(day), 1)) ? t('grid.allDay') : before ? `– ${fmt.time(occ.end)}` : fmt.time(occ.start)}</span>
            <EventDot color={eventColor(occ.color, calendars.get(occ.calendarId)?.color)} reply={occ.selfStatus} className="h-2.5 w-2.5" />
            <span className={`truncate ${(dim && occ.end < now) || off ? 'text-text-weak' : ''} ${off ? 'line-through' : ''}`}>{shownTitle(occ, t)}</span>
            <OffNote cancelled={occ.status === 'CANCELLED'} reply={occ.selfStatus} />
          </button>
        );
      })}
    </div>
  );
}
