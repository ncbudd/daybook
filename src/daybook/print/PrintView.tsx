// Dedicated paper layout rendered into #print-root only between beforeprint and afterprint.
import { useMemo } from 'react';
import { addDays, addMonths, differenceInCalendarDays, endOfMonth, getISOWeek, isSameMonth, startOfDay, startOfWeek, startOfYear } from 'date-fns';
import { useCalendarMap, useOccurrences, useTasks } from '@/hooks/useCalendarData';
import { useFormat, type Formatter } from '@/hooks/useFormat';
import { useT, type TFunction } from '@/i18n';
import { calendarColor, DEFAULT_TASK_COLOR, eventColor, readableText } from '@/lib/color';
import { weekNumber, type Range, type WeekStart } from '@/lib/date';
import { shownTitle } from '@/lib/hidden';
import { taskItemKey } from '@/lib/ical/tasks';
import type { Occurrence } from '@/lib/ical/types';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import {
  dayKey,
  eventDayKeys,
  formatItemTime,
  groupByDay,
  isAllDayOn,
  monthWeeks,
  pageOrientation,
  printDays,
  printRange,
  shownCalendars,
  type PrintItem,
} from './printData';

const MAX_LEGEND_CALENDARS = 8;
const FULL_DATE = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } as const;

function itemColor(item: PrintItem, calendars: Map<string, Calendar>): string {
  if (item.kind === 'task') return calendarColor(calendars.get(item.task.calendarId)?.color ?? DEFAULT_TASK_COLOR, DEFAULT_TASK_COLOR);
  return eventColor(item.occ.color, calendars.get(item.occ.calendarId)?.color);
}

function itemKey(item: PrintItem, suffix: string): string {
  return item.kind === 'event' ? `${item.occ.key}|${suffix}` : `${taskItemKey(item.task)}|${suffix}`;
}

function isStruck(item: PrintItem): boolean {
  if (item.kind === 'task') return item.task.completed;
  return item.occ.status === 'CANCELLED' || item.occ.selfStatus === 'DECLINED';
}

function TaskBox({ completed, color }: { completed: boolean; color: string }) {
  return (
    <span
      className="print-task-box print-exact"
      data-task-box={completed ? 'done' : 'open'}
      aria-hidden="true"
      style={{ borderColor: color, backgroundColor: completed ? color : 'transparent' }}
    >
      {completed && (
        <svg viewBox="0 0 10 10" width="8" height="8" fill="none" stroke={readableText(color)} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 5.2L4.2 7.5L8.2 2.5" />
        </svg>
      )}
    </span>
  );
}

function PrintHeader({ title, calendars }: { title: string; calendars: Calendar[] }) {
  const showLegend = calendars.length > 0 && calendars.length <= MAX_LEGEND_CALENDARS;
  return (
    <header className="print-header">
      <h1 className="print-title">{title}</h1>
      {showLegend && (
        <ul className="print-calendars" data-print-legend>
          {calendars.map((cal) => (
            <li key={cal.id} className="print-cal-item">
              <span className="print-cal-dot print-exact" style={{ backgroundColor: calendarColor(cal.color) }} aria-hidden="true" />
              <span>{cal.name}</span>
            </li>
          ))}
        </ul>
      )}
    </header>
  );
}

function PrintMonth({
  date,
  range,
  grouped,
  calendars,
  showWeekNumbers,
  fmt,
  t,
}: {
  date: Date;
  range: Range;
  grouped: Map<string, PrintItem[]>;
  calendars: Map<string, Calendar>;
  showWeekNumbers: boolean;
  fmt: Formatter;
  t: TFunction;
}) {
  const weeks = useMemo(() => monthWeeks(range), [range]);
  const weekdays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(range.start, i)), [range.start]);
  const empty = grouped.size === 0;

  return (
    <>
      <table className="print-month-table">
        <thead>
          <tr>
            {showWeekNumbers && <th className="print-week-col" scope="col" aria-label={t('grid.week')} />}
            {weekdays.map((d) => (
              <th key={d.getDay()} scope="col" className="print-weekday-head">
                {fmt.weekdayShort(d)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => {
            const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
            return (
              <tr key={dayKey(week)} className="print-month-row">
                {showWeekNumbers && (
                  <th scope="row" className="print-week-num">
                    {weekNumber(week)}
                  </th>
                )}
                {days.map((d) => {
                  const k = dayKey(d);
                  const outside = !isSameMonth(d, date);
                  const items = grouped.get(k) ?? [];
                  return (
                    <td key={k} data-day={k} data-outside={outside ? 'true' : undefined} className={`print-month-cell ${outside ? 'print-outside' : ''}`}>
                      <div className="print-day-num">{d.getDate() === 1 ? fmt.date(d, { day: 'numeric', month: 'short' }) : d.getDate()}</div>
                      {items.length > 0 && (
                        <ul className="print-cell-list">
                          {items.map((item) => {
                            const color = itemColor(item, calendars);
                            const struck = isStruck(item);
                            const time = formatItemTime(item, d, fmt, t, 'short');
                            if (item.kind === 'task') {
                              return (
                                <li key={itemKey(item, k)} className="print-timed-item">
                                  <TaskBox completed={item.task.completed} color={color} />
                                  {time && <span className="print-time">{time}</span>}
                                  <span className={`print-item-title ${struck ? 'print-cancelled' : ''}`}>{item.task.title || t('grid.noTitle')}</span>
                                </li>
                              );
                            }
                            const allDay = isAllDayOn(item.occ, d);
                            const title = shownTitle(item.occ, t);
                            if (allDay) {
                              return (
                                <li key={itemKey(item, k)} className="print-bar-item print-exact" style={{ borderLeftColor: color }}>
                                  {time && <span className="print-time">{time}</span>}
                                  <span className={`print-item-title ${struck ? 'print-cancelled' : ''}`}>{title}</span>
                                </li>
                              );
                            }
                            return (
                              <li key={itemKey(item, k)} className="print-timed-item">
                                <span className="print-item-dot print-exact" style={{ backgroundColor: color }} aria-hidden="true" />
                                {time && <span className="print-time">{time}</span>}
                                <span className={`print-item-title ${struck ? 'print-cancelled' : ''}`}>{title}</span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {empty && <p className="print-empty">{t('print.empty')}</p>}
    </>
  );
}

function PrintColumns({
  days,
  grouped,
  calendars,
  showWeekNumbers,
  fmt,
  t,
}: {
  days: Date[];
  grouped: Map<string, PrintItem[]>;
  calendars: Map<string, Calendar>;
  showWeekNumbers: boolean;
  fmt: Formatter;
  t: TFunction;
}) {
  const hasAny = days.some((d) => (grouped.get(dayKey(d))?.length ?? 0) > 0);
  return (
    <table className="print-columns-table">
      <thead>
        <tr>
          {days.map((d, i) => {
            const isoWeek = getISOWeek(d);
            const showWeek = showWeekNumbers && (i === 0 || getISOWeek(days[i - 1]) !== isoWeek);
            return (
              <th key={dayKey(d)} scope="col" className="print-col-head">
                <span className="print-col-weekday">{fmt.weekdayShort(d)}</span>
                <span className="print-col-date">{fmt.date(d, { month: 'short', day: 'numeric' })}</span>
                {showWeek && <span className="print-col-week">{t('grid.week')}{isoWeek}</span>}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {!hasAny ? (
          <tr>
            <td colSpan={days.length} className="print-empty-cell">
              {t('print.empty')}
            </td>
          </tr>
        ) : (
          <tr>
            {days.map((d) => {
              const k = dayKey(d);
              const items = grouped.get(k) ?? [];
              return (
                <td key={k} data-day={k} className="print-col-cell">
                  {items.length > 0 && (
                    <ul className="print-col-list">
                      {items.map((item) => {
                        const color = itemColor(item, calendars);
                        const struck = isStruck(item);
                        const time = formatItemTime(item, d, fmt, t, 'range');
                        const title = item.kind === 'task' ? item.task.title || t('grid.noTitle') : shownTitle(item.occ, t);
                        const location = item.kind === 'event' && !item.occ.hidden ? item.occ.location : '';
                        return (
                          <li key={itemKey(item, k)} className="print-col-item print-exact" style={{ borderLeftColor: color }}>
                            {time && <div className="print-col-time">{time}</div>}
                            <div className="print-col-title-row">
                              {item.kind === 'task' && <TaskBox completed={item.task.completed} color={color} />}
                              <span className={`print-item-title ${struck ? 'print-cancelled' : ''}`}>{title}</span>
                            </div>
                            {location && <div className="print-place">{location}</div>}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </td>
              );
            })}
          </tr>
        )}
      </tbody>
    </table>
  );
}

function PrintList({
  days,
  grouped,
  calendars,
  single,
  showWeekNumbers,
  fmt,
  t,
}: {
  days: Date[];
  grouped: Map<string, PrintItem[]>;
  calendars: Map<string, Calendar>;
  /** One day: its date is the page's title, and there is room for the notes. */
  single: boolean;
  showWeekNumbers: boolean;
  fmt: Formatter;
  t: TFunction;
}) {
  const sections = days
    .map((day) => ({ day, key: dayKey(day), items: grouped.get(dayKey(day)) ?? [] }))
    .filter((s) => s.items.length > 0);

  if (!sections.length) {
    return <p className="print-empty">{t('print.empty')}</p>;
  }

  return (
    <div className="print-days">
      {sections.map(({ day, key, items }) => (
        <section key={key} data-day={key} className="print-day-section">
          {!single && (
            <h2 className="print-day-heading">
              <span>{fmt.date(day, FULL_DATE)}</span>
              {showWeekNumbers && <span className="print-heading-week">{t('grid.week')}{getISOWeek(day)}</span>}
            </h2>
          )}
          <ul className="print-list">
            {items.map((item) => {
              const color = itemColor(item, calendars);
              const struck = isStruck(item);
              const time = formatItemTime(item, day, fmt, t, 'range');
              const title = item.kind === 'task' ? item.task.title || t('grid.noTitle') : shownTitle(item.occ, t);
              const location = item.kind === 'event' && !item.occ.hidden ? item.occ.location : '';
              const notes = single ? (item.kind === 'task' ? item.task.description.trim() : item.occ.hidden ? '' : item.occ.description.trim()) : '';
              return (
                <li key={itemKey(item, key)} className="print-list-item print-exact" style={{ borderLeftColor: color }}>
                  <div className="print-list-time">{time}</div>
                  <div className="print-list-body">
                    <div className="print-list-title-row">
                      {item.kind === 'task' && <TaskBox completed={item.task.completed} color={color} />}
                      <span className={`print-item-title ${struck ? 'print-cancelled' : ''}`}>{title}</span>
                    </div>
                    {location && <div className="print-place">{location}</div>}
                    {notes && <p className="print-notes">{notes}</p>}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function PrintYear({
  date,
  occurrences,
  range,
  weekStartsOn,
  fmt,
  t,
}: {
  date: Date;
  occurrences: readonly Occurrence[];
  range: Range;
  weekStartsOn: WeekStart;
  fmt: Formatter;
  t: TFunction;
}) {
  const year = startOfYear(date);
  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => addMonths(year, i)), [year.getTime()]); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = useMemo(() => eventDayKeys(occurrences, range), [occurrences, range]);

  return (
    <>
      <div className="print-year-grid">
        {months.map((m) => {
          const start = startOfWeek(m, { weekStartsOn });
          const weeks = Math.ceil((differenceInCalendarDays(endOfMonth(m), start) + 1) / 7);
          const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i));
          return (
            <section key={m.getMonth()} data-month={m.getMonth()} className="print-year-month">
              <h2 className="print-year-month-title">{fmt.monthLong(m)}</h2>
              <div className="print-year-weekdays">
                {days.slice(0, 7).map((d) => (
                  <span key={d.getDay()}>{fmt.weekdayNarrow(d)}</span>
                ))}
              </div>
              <div className="print-year-days">
                {days.map((d) => {
                  const inMonth = isSameMonth(d, m);
                  if (!inMonth) return <span key={dayKey(d)} className="print-year-day" />;
                  const k = dayKey(d);
                  const hasEvent = busy.has(k);
                  return (
                    <span key={k} data-day={k} className="print-year-day">
                      {hasEvent ? <strong data-has-event="true">{d.getDate()}</strong> : d.getDate()}
                    </span>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      {busy.size === 0 && <p className="print-empty">{t('print.empty')}</p>}
    </>
  );
}

export function PrintView() {
  const t = useT();
  const fmt = useFormat();
  const view = useUi((s) => s.view);
  const date = useUi((s) => s.date);
  const weekStartsOn = useSettings((s) => s.weekStartsOn);
  const customDays = useSettings((s) => s.customDays);
  const showWeekends = useSettings((s) => s.showWeekends);
  const showWeekNumbers = useSettings((s) => s.showWeekNumbers);
  const showTasksInCalendar = useSettings((s) => s.showTasksInCalendar);
  const showCompletedTasks = useSettings((s) => s.showCompletedTasks);
  const allCalendars = useData((s) => s.calendars);
  const calendars = useCalendarMap();

  const range = useMemo(() => printRange(view, date, weekStartsOn, customDays), [view, date, weekStartsOn, customDays]);
  const occurrences = useOccurrences(range);
  const tasks = useTasks();

  const days = useMemo(
    () => (view === 'year' ? [] : printDays(view, date, weekStartsOn, showWeekends, customDays)),
    [view, date, weekStartsOn, showWeekends, customDays],
  );
  const grouped = useMemo(
    () => (view === 'year' ? new Map<string, PrintItem[]>() : groupByDay(occurrences, tasks, range, { showTasks: showTasksInCalendar, showCompletedTasks })),
    [view, occurrences, tasks, range, showTasksInCalendar, showCompletedTasks],
  );
  const legend = useMemo(() => shownCalendars(allCalendars, showTasksInCalendar), [allCalendars, showTasksInCalendar]);

  const orientation = pageOrientation(view);
  // On paper there is no going back a week to see which one it is: the title has the days and the year.
  const dated = (d: Date) => fmt.date(d, { month: 'short', day: 'numeric', year: 'numeric' });
  const title = view === 'day' ? fmt.date(date, FULL_DATE) : (view === 'week' || view === 'days') && days.length > 1 ? `${dated(days[0])} – ${dated(days[days.length - 1])}` : fmt.title(view, range, date);

  return (
    <>
      <style data-print-page="">{`@page { size: ${orientation}; margin: 12mm; }`}</style>
      <div className="print-sheet" data-print-view={view}>
        <PrintHeader title={title} calendars={legend} />
        {view === 'month' && (
          <PrintMonth date={date} range={range} grouped={grouped} calendars={calendars} showWeekNumbers={showWeekNumbers} fmt={fmt} t={t} />
        )}
        {(view === 'week' || view === 'days') && (
          <PrintColumns days={days} grouped={grouped} calendars={calendars} showWeekNumbers={showWeekNumbers} fmt={fmt} t={t} />
        )}
        {(view === 'day' || view === 'agenda') && (
          <PrintList
            days={view === 'day' ? [startOfDay(date)] : days}
            grouped={grouped}
            calendars={calendars}
            single={view === 'day'}
            showWeekNumbers={showWeekNumbers}
            fmt={fmt}
            t={t}
          />
        )}
        {view === 'year' && <PrintYear date={date} occurrences={occurrences} range={range} weekStartsOn={weekStartsOn} fmt={fmt} t={t} />}
      </div>
    </>
  );
}
