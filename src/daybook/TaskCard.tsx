// Daybook: a task tapped in the calendar opens a card, as in Google Calendar:
// the task with its date, list and notes, a button to mark it completed (or
// not), and edit / delete / close in the corner. The editor is one tap away.
// On a phone it is a sheet from the bottom; on a wide screen a card beside
// the task.
import { useEffect, useMemo, useRef } from 'react';
import { create } from 'zustand';
import { autoUpdate, flip, offset, shift, useFloating, FloatingPortal } from '@floating-ui/react';
import { AlarmClock, AlignLeft, CalendarDays, Check, ListTodo, Pencil, Repeat, Tag, Trash2, Undo2, X } from 'lucide-react';
import { useTasks, useCalendarMap } from '@/hooks/useCalendarData';
import { useFormat } from '@/hooks/useFormat';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { deleteTask, moveTask, openEditTask, toggleTask } from '@/lib/actions';
import { snoozeChoices } from './taskSchedule';
import { ScheduleTask } from './ScheduleTask';
import { DEFAULT_TASK_COLOR, calendarColor } from '@/lib/color';
import type { Task } from '@/lib/ical/types';
import { BACK_DEPTH, useBackButtonLayer } from '@/components/onboarding/back';
import { useBackdropDismiss } from '@/components/ui/backdrop';
import { useSheetDrag } from '@/components/ui/sheetDrag';
import { usePanelFocus } from '@/components/ui/panelFocus';
import { isModalOpen } from '@/components/ui/Modal';
import { useKeyboardUi } from '@/hooks/useKeyboardUi';
import { keepInViewport, placedStyle, popIn } from '@/components/ui/floating';
import { IconButton } from '@/components/ui/Button';
import { TOUCH_AREA, TOUCH_HIT } from '@/components/ui/touch';
import { useUi } from '@/store/ui';
import { useT } from '@/i18n';
import { tagSearchToken } from './tags';

interface CardState {
  /** The task's object URL (the card follows the task through edits). */
  url: string | null;
  /** A later date of a repeating task: shown as that date. */
  shownDue?: Date;
  anchor: { x: number; y: number; width: number; height: number } | null;
}

const useTaskCard = create<CardState>(() => ({ url: null, anchor: null }));

/** Opens the card for `task`, beside `from` (the chip tapped) on a wide screen. */
export function openTaskCard(task: Task, from?: Element | null): void {
  const base = task.upcomingOf ?? task;
  const r = from?.getBoundingClientRect();
  useTaskCard.setState({ url: base.objectUrl, shownDue: task.upcomingOf ? task.due : undefined, anchor: r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null });
}

export function closeTaskCard(): void {
  useTaskCard.setState({ url: null, anchor: null, shownDue: undefined });
}

export function isTaskCardOpen(): boolean {
  return !!useTaskCard.getState().url;
}

export function TaskCardHost() {
  const { url, anchor, shownDue } = useTaskCard();
  // With no card open nothing reads the tasks: the host stays mounted all the time.
  return url ? <TaskCardLoader url={url} anchor={anchor} shownDue={shownDue} /> : null;
}

function TaskCardLoader({ url, anchor, shownDue }: { url: string } & Pick<CardState, 'anchor' | 'shownDue'>) {
  const tasks = useTasks({ includeHidden: true });
  const task = useMemo(() => tasks.find((x) => x.objectUrl === url), [tasks, url]);
  // Gone (deleted here or elsewhere): the card goes too.
  useEffect(() => {
    if (!task) closeTaskCard();
  }, [url, task]);
  if (!task) return null;
  return <TaskCardView task={task} shownDue={shownDue} anchor={anchor} />;
}

function TaskCardView({ task, shownDue, anchor }: { task: Task; shownDue?: Date; anchor: CardState['anchor'] }) {
  const t = useT();
  const mobile = useIsMobile();
  const backdrop = useBackdropDismiss(closeTaskCard);
  // Android Back (and the web Back) close the card before anything behind it moves.
  useBackButtonLayer(BACK_DEPTH.sheet, () => {
    closeTaskCard();
    return true;
  });
  const { refs, floatingStyles, isPositioned } = useFloating({
    open: true,
    placement: 'right-start',
    middleware: [offset(8), flip({ fallbackPlacements: ['left-start', 'bottom', 'top'] }), shift({ padding: 12 }), keepInViewport(12)],
    whileElementsMounted: autoUpdate,
    transform: false,
  });
  useEffect(() => {
    const a = anchor ?? { x: window.innerWidth / 2 - 190, y: 120, width: 0, height: 0 };
    refs.setPositionReference({ getBoundingClientRect: () => ({ x: a.x, y: a.y, left: a.x, top: a.y, width: a.width, height: a.height, right: a.x + a.width, bottom: a.y + a.height }) });
  }, [anchor, refs]);

  const card = useRef<HTMLDivElement | null>(null);
  const drag = useSheetDrag(card, closeTaskCard);
  usePanelFocus(card, closeTaskCard);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (mobile || !card.current || card.current.contains(target) || target.closest('[role="dialog"],[role="menu"],[data-task]')) return;
      closeTaskCard();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [mobile]);

  const body = <CardBody task={task} shownDue={shownDue} />;
  if (mobile) {
    return (
      <FloatingPortal>
        <div className="animate-fade fixed inset-0 z-40" style={{ background: 'var(--backdrop)' }} {...backdrop}>
          <div
            ref={card}
            role="dialog"
            aria-modal="true"
            aria-label={task.title || t('grid.noTitle')}
            className={`animate-slide-up bg-bg-elevated pb-safe px-safe absolute inset-x-0 bottom-0 max-h-[85%] overflow-y-auto rounded-t-2xl ${TOUCH_AREA}`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* The handle: pulled down, the sheet goes, as an event's does. */}
            <div data-sheet-handle aria-hidden className="flex h-5 cursor-grab touch-none justify-center pt-2 active:cursor-grabbing" {...drag}>
              <div className="bg-border h-1 w-10 rounded-full" />
            </div>
            {body}
          </div>
        </div>
      </FloatingPortal>
    );
  }
  return (
    <FloatingPortal>
      <div
        ref={(el) => {
          card.current = el;
          refs.setFloating(el);
        }}
        style={placedStyle(floatingStyles, isPositioned)}
        className={`${popIn(isPositioned)} bg-bg-elevated border-border-weak shadow-elevated text-text z-40 max-h-[calc(100dvh-24px-var(--safe-top)-var(--safe-bottom))] w-[360px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-2xl border`}
        role="dialog"
        aria-label={task.title || t('grid.noTitle')}
      >
        {body}
      </div>
    </FloatingPortal>
  );
}

function CardBody({ task, shownDue }: { task: Task; shownDue?: Date }) {
  const t = useT();
  const fmt = useFormat();
  const calendars = useCalendarMap();
  const list = calendars.get(task.calendarId);
  const readOnly = !!list?.readOnly;
  const color = calendarColor(list?.color, DEFAULT_TASK_COLOR);
  const due = shownDue ?? task.due;
  const upcoming = !!shownDue;
  const when = due ? `${fmt.date(due, { weekday: 'long', month: 'long', day: 'numeric' })}${task.dueAllDay ? '' : ` · ${fmt.time(due)}`}` : 'No date';

  return (
    <div className="px-4 pt-2 pb-4 sm:pt-3">
      <div className="flex justify-end gap-0.5">
        {!readOnly && (
          <IconButton
            label={t('event.edit')}
            onClick={() => {
              closeTaskCard();
              openEditTask(task);
            }}
          >
            <Pencil size={18} />
          </IconButton>
        )}
        {!readOnly && (
          <IconButton
            label={t('editor.delete')}
            onClick={() => {
              void deleteTask(task).then((gone) => gone && closeTaskCard());
            }}
          >
            <Trash2 size={18} />
          </IconButton>
        )}
        <IconButton label={t('common.close')} onClick={closeTaskCard}>
          <X size={18} />
        </IconButton>
      </div>
      <div className="flex items-start gap-3 pr-2">
        <span aria-hidden className="mt-1.5 h-3.5 w-3.5 shrink-0 rounded-[4px]" style={{ background: color }} />
        <div className="min-w-0 flex-1">
          <h2 className={`text-[1.25rem] leading-snug font-semibold break-words ${task.completed && !upcoming ? 'text-text-weak line-through' : ''}`}>{task.title || t('grid.noTitle')}</h2>
          <p className="text-text-weak mt-0.5 flex items-center gap-1.5 text-[0.875rem]">
            <CalendarDays size={14} aria-hidden className="shrink-0" />
            {when}
          </p>
          {task.completed && task.completedAt && !upcoming && (
            <p className="text-text-weak mt-0.5 flex items-center gap-1.5 text-[0.875rem]">
              <Check size={14} aria-hidden className="shrink-0" />
              Completed {fmt.date(task.completedAt, { month: 'short', day: 'numeric' })}
            </p>
          )}
          {task.rrule && (
            <p className="text-text-weak mt-0.5 flex items-center gap-1.5 text-[0.875rem]">
              <Repeat size={14} aria-hidden className="shrink-0" />
              Repeats
            </p>
          )}
        </div>
      </div>
      {task.description.trim() && (
        <div className="mt-3 flex items-start gap-3 text-[0.875rem]">
          <AlignLeft size={14} aria-hidden className="text-text-weak mt-1 ml-[1px] shrink-0" />
          <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">{task.description}</p>
        </div>
      )}
      {task.categories.length > 0 && (
        <div className="mt-3 flex items-start gap-3">
          <Tag size={14} aria-hidden className="text-text-weak mt-1 ml-[1px] shrink-0" />
          <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
            {task.categories.map((tag, i) => (
              <button
                key={`${tag}-${i}`}
                type="button"
                aria-label={t('tags.searchBy', { tag })}
                className={`bg-bg-weak text-text-weak hover:bg-bg-strong hover:text-text ${TOUCH_HIT} pointer-coarse:min-w-11 inline-flex max-w-full items-center justify-center rounded-full px-2.5 py-0.5 text-xs break-all transition-colors`}
                onClick={() => {
                  closeTaskCard();
                  useUi.getState().setSearch(true, tagSearchToken(tag));
                }}
              >
                {tag}
              </button>
            ))}
          </div>
        </div>
      )}
      {list && (
        <div className="text-text-weak mt-3 flex items-center gap-3 text-[0.875rem]">
          <ListTodo size={14} aria-hidden className="ml-[1px] shrink-0" />
          {list.name}
        </div>
      )}
      {!task.completed && !upcoming && !readOnly && <SnoozeRow task={task} />}
      {!task.completed && !upcoming && !readOnly && (
        <ScheduleTask
          className="mt-3"
          onPick={(start, label) => {
            closeTaskCard();
            void moveTask(task, start, false, t('tasks.schedule.done', { when: label }));
          }}
        />
      )}
      <div className="mt-4 flex justify-end">
        {upcoming ? (
          <span className="text-text-hint text-[0.8125rem]">A later date of a repeating task: it can be completed when it is due.</span>
        ) : readOnly ? (
          <span className="text-text-weak text-[0.8125rem]">{t('event.readOnly')}</span>
        ) : (
          <button
            type="button"
            onClick={() => {
              void toggleTask(task);
              closeTaskCard();
            }}
            className={`pointer-coarse:h-11 flex h-10 items-center gap-2 rounded-full px-5 text-[0.875rem] font-semibold ${task.completed ? 'border-border hover:bg-bg-weak border' : 'bg-primary text-primary-contrast hover:bg-primary-hover'}`}
          >
            {task.completed ? <Undo2 size={16} /> : <Check size={16} />}
            {task.completed ? 'Mark uncompleted' : 'Mark completed'}
          </button>
        )}
      </div>
    </div>
  );
}

/** Daybook: snooze — the task moves to later today, tomorrow, the weekend or next week. */
function SnoozeRow({ task }: { task: Task }) {
  const fmt = useFormat();
  const choices = snoozeChoices(task);
  const keys = useKeyboardUi();
  const row = useRef<HTMLDivElement>(null);
  // 1 to 4 pick a choice, as numbered.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || !/^[1-9]$/.test(e.key) || isModalOpen()) return;
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
      const button = row.current?.querySelectorAll('button')[Number(e.key) - 1];
      if (!button) return;
      e.preventDefault();
      button.click();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (!choices.length) return null;
  const describe = (due: Date, allDay: boolean, label: string) =>
    label === 'Later today' ? fmt.time(due) : `${fmt.date(due, { weekday: 'short' })}${allDay ? '' : ` ${fmt.time(due)}`}`;
  return (
    <div className="mt-4">
      <div className="text-text-weak mb-1.5 flex items-center gap-1.5 text-[0.8125rem]">
        <AlarmClock size={14} aria-hidden className="ml-[1px] shrink-0" />
        Snooze
      </div>
      <div ref={row} className="flex flex-wrap gap-1.5">
        {choices.map((c, i) => (
          <button
            key={c.id}
            type="button"
            onClick={() => {
              closeTaskCard();
              void moveTask(task, c.due, c.allDay, `Snoozed to ${c.id === 'later' ? fmt.time(c.due) : fmt.date(c.due, { weekday: 'long', month: 'short', day: 'numeric' })}`);
            }}
            className="border-border hover:bg-bg-weak flex flex-col items-start rounded-xl border px-3 py-1.5 text-left text-[0.8125rem]"
          >
            <span className="font-semibold">
              {keys && <kbd className="text-text-weak mr-1.5 font-mono text-[0.6875rem]">{i + 1}</kbd>}
              {c.label}
            </span>
            <span className="text-text-weak text-[0.75rem]">{describe(c.due, c.allDay, c.label)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
