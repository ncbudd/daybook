import { useEffect, useMemo, useRef, useState } from 'react';
import { X, Plus, ChevronDown, ListTodo, CheckCircle2, ArrowUpDown, CalendarArrowDown } from 'lucide-react';
import { useTasks, useCalendarMap } from '@/hooks/useCalendarData';
import { useIsCompact } from '@/hooks/useMediaQuery';
import { useSettings } from '@/store/settings';
import { calendarsFor, useData } from '@/store/data';
import { useUi } from '@/store/ui';
import { useT } from '@/i18n';
import { isOpenTask, MAX_TASK_DEPTH, taskKey, taskTree } from '@/lib/ical/tasks';
import { parseQuickTask } from '@/daybook/quickTask';
import { normalizeItemColor } from '@/lib/color';
import { catchUpTasks, defaultTaskListId, deleteTask, openEditTask, openNewTask, quickAddTask, toggleTask } from '@/lib/actions';
import { isTaskCardOpen, openTaskCard } from '@/daybook/TaskCard';
import { undoLast } from '@/lib/undoStack';
import { isModalOpen } from '@/components/ui/Modal';
import { keyboardPhone, useKeyboardPhone } from '@/hooks/useKeyboardPhone';
import type { Task } from '@/lib/ical/types';
import { IconButton } from '@/components/ui/Button';
import { Menu } from '@/components/ui/Menu';
import { useBackdropDismiss } from '@/components/ui/backdrop';
import { usePanelFocus } from '@/components/ui/panelFocus';
import { TOUCH_AREA } from '@/components/ui/touch';
import { TaskItem } from './TaskItem';
import { SegmentedControl } from '@/components/ui/Controls';
import { useFormat } from '@/hooks/useFormat';
import { useNow } from '@/hooks/useNow';
import { isSameDay } from '@/lib/date';
import { addDays } from 'date-fns';
import { SMART_LISTS, TASK_SORTS, buildGroups, listCounts, overdueTasks, smartListOf, smartListOr, sortBy, taskSortOr, type SmartList, type TaskGroup } from '@/daybook/taskLists';

export function TasksPanel() {
  const open = useSettings((s) => s.tasksPanelOpen);
  const narrow = useIsCompact();
  const update = useSettings((s) => s.update);
  const surface = useSettings((s) => s.surface);
  const backdrop = useBackdropDismiss(() => update({ tasksPanelOpen: false }));
  if (!open) return null;
  if (narrow) return <TasksSheet backdrop={backdrop} onClose={() => update({ tasksPanelOpen: false })} />;
  return (
    <aside className={`${TOUCH_AREA} bg-bg text-text border-border-weak ml-2 flex w-[340px] shrink-0 flex-col overflow-hidden border xl:w-[360px] ${surface === 'card' ? 'mb-2 rounded-xl' : 'rounded-t-xl border-b-0'}`}>
      <PanelContent />
    </aside>
  );
}


/**
 * Daybook: the list's keys on a keyboard phone. J, K and the arrows go from
 * task to task, Space ticks one off, E edits it, S opens its card, where 1 to
 * 4 snooze it (TaskCard.tsx), Backspace deletes it, N goes to the line for a
 * new one, M moves all overdue ones, U undoes the last change and G closes
 * the list.
 */
function onTaskKeys(e: KeyboardEvent, panel: HTMLElement, tasks: Task[], readOnly: (task: Task) => boolean, close: () => void) {
  if (!keyboardPhone() || e.defaultPrevented || isModalOpen() || isTaskCardOpen() || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  const target = e.target as HTMLElement;
  // Not while typing, and not from a menu opened from here. With a ticked-off row gone the page itself has the focus.
  if ((target !== document.body && !panel.contains(target)) || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const rows = [...panel.querySelectorAll<HTMLElement>('[data-task-title]')];
  const at = rows.indexOf(target);
  const task = at < 0 ? undefined : tasks.find((x) => x.objectUrl === target.dataset.taskTitle);
  const go = (row?: HTMLElement) => {
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
  };
  if (k === 'j' || k === 'ArrowDown') go(rows[at + 1]);
  else if (k === 'k' || k === 'ArrowUp') go(at < 0 ? rows[rows.length - 1] : rows[at - 1]);
  else if (k === 'g') close();
  else if (k === 'n') panel.querySelector<HTMLElement>('[data-task-add]')?.focus();
  // The calendar's own U does not reach under this panel.
  else if (k === 'u') undoLast();
  else if (k === 'm' && panel.querySelector('[data-move-all]')) {
    const button = panel.querySelector<HTMLElement>('[data-move-all]')!;
    button.focus();
    button.click();
  }
  else if (task && !readOnly(task) && k === ' ') {
    // The row goes with the task: the next one takes the keyboard.
    go(rows[at + 1] ?? rows[at - 1]);
    void toggleTask(task);
  } else if (task && k === 's') openTaskCard(task, target);
  else if (task && !readOnly(task) && k === 'e') openEditTask(task);
  else if (task && !readOnly(task) && (k === 'Backspace' || k === 'Delete')) void deleteTask(task);
  else return;
  e.preventDefault();
}

/** The panel over the page on a phone or a narrow window: keyboard focus stays in it while it is open. */
function TasksSheet({ backdrop, onClose }: { backdrop: ReturnType<typeof useBackdropDismiss>; onClose: () => void }) {
  const t = useT();
  const panel = useRef<HTMLElement>(null);
  usePanelFocus(panel, onClose);
  return (
      <div className="animate-fade fixed inset-0 z-40" style={{ background: 'var(--backdrop)' }} {...backdrop}>
        <aside
          ref={panel}
          role="dialog"
          aria-modal="true"
          aria-label={t('tasks.title')}
          className={`${TOUCH_AREA} animate-slide-right bg-bg text-text pt-safe pb-safe absolute inset-y-0 right-0 flex w-[min(400px,100vw)] flex-col shadow-2xl`}
          onClick={(e) => e.stopPropagation()}
        >
          <PanelContent />
        </aside>
      </div>
  );
}

function PanelContent() {
  const t = useT();
  const keyboardPhone = useKeyboardPhone();
  const content = useRef<HTMLDivElement>(null);
  // On the window: the focus starts on the sheet around this, not in it.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const tasks = useTasks();
  const calendarMap = useCalendarMap();
  const calendars = useData((s) => s.calendars);
  const taskLists = useMemo(() => calendarsFor('VTODO', calendars), [calendars]);
  const update = useSettings((s) => s.update);
  const fmt = useFormat();
  // The groups and counts follow the clock (the header's badge does): at midnight Today becomes Overdue.
  const now = useNow();
  const smartList = smartListOr(useSettings((s) => s.tasksSmartList));
  const sort = taskSortOr(useSettings((s) => s.tasksSort));
  const [listFilter, setListFilter] = useState<string>('all');
  const [input, setInput] = useState('');
  // Daybook: a group folded stays folded until the panel closes.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const filtered = useMemo(() => tasks.filter((x) => listFilter === 'all' || x.calendarId === listFilter), [tasks, listFilter]);

  // A subtask nests under its parent when it is in the same list; one that is not (due today under a parent with no date) is a task of its own there.
  const { groups, childrenOf, counts } = useMemo(() => {
    const counts = listCounts(filtered, now);
    const inList = filtered.filter((x) => smartListOf(x, now) === smartList);
    if (smartList === 'done') return { groups: buildGroups(inList, smartList, now, sort), childrenOf: new Map<string, Task[]>(), counts };
    // Cycle-safe: a task naming itself or a cycle of tasks is shown as a root.
    const { roots, childrenOf } = taskTree(sortBy(inList, sort, now));
    return { groups: buildGroups(roots, smartList, now, sort), childrenOf, counts };
  }, [filtered, smartList, sort, now]);

  const writableLists = useMemo(() => taskLists.filter((c) => !c.readOnly), [taskLists]);
  const targetList = listFilter !== 'all' ? listFilter : defaultTaskListId();
  const writableTarget = targetList && !calendarMap.get(targetList)?.readOnly;

  const submit = async () => {
    const text = input.trim();
    if (!text || !targetList) return;
    // Without the event fallback so everything quickParse reads today stays the same; an unknown #name stays in the title.
    const parsed = parseQuickTask(text, writableLists, new Date(), { eventFallback: false, keepUnknownList: true });
    const destId = parsed.list?.id ?? targetList;
    setInput('');
    // Added in Today without a date it is for today, or it would vanish into Anytime.
    const due = parsed.due ?? (smartList === 'today' ? new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()) : undefined);
    const ok = await quickAddTask(parsed.title || text, destId, due, { dueAllDay: !parsed.timed, priority: parsed.priority, alarms: parsed.alarms, rrule: parsed.rrule });
    if (!ok) return setInput(text);
    // One that goes to another list than the one on screen would seem lost: said where it went.
    const list = smartListOf({ due, completed: false, status: 'NEEDS-ACTION' }, new Date());
    if (list !== smartList) useUi.getState().toast(t('tasks.addedTo', { list: t(`tasks.list.${list}` as 'tasks.list.today') }), 'success');
    else if (listFilter !== 'all' && destId !== listFilter && parsed.list) useUi.getState().toast(t('tasks.addedTo', { list: parsed.list.name }), 'success');
  };

  // `above` holds the keys of the tasks this one is shown under, so no path through the tree comes back to one.
  const renderTask = (task: Task, depth: number, above: ReadonlySet<string> = new Set()): React.ReactNode => {
    const key = taskKey(task);
    const path = new Set(above).add(key);
    const kids =
      depth + 1 < MAX_TASK_DEPTH && smartList !== 'done' ? (childrenOf.get(key) ?? []).filter((k) => isOpenTask(k) && !path.has(taskKey(k))) : [];
    return (
      <div key={task.objectUrl}>
        <TaskItem task={task} calendar={calendarMap.get(task.calendarId)} showList={listFilter === 'all' && taskLists.length > 1} subtaskCount={kids.length} depth={depth} />
        {kids.map((k) => renderTask(k, depth + 1, path))}
      </div>
    );
  };

  // Those on screen under Overdue, with their subtasks that are overdue too; not the ones that cannot be changed.
  const late = useMemo(() => (smartList === 'today' ? overdueTasks(filtered, now).filter((x) => !calendarMap.get(x.calendarId)?.readOnly) : []), [filtered, smartList, now, calendarMap]);
  const catchUp = (days: 0 | 1) => {
    const today = new Date();
    void catchUpTasks(late, new Date(today.getFullYear(), today.getMonth(), today.getDate() + days), (n) => (n === 1 ? t(days ? 'tasks.movedOneTomorrow' : 'tasks.movedOneToday') : t(days ? 'tasks.movedTomorrow' : 'tasks.movedToday', { n })));
  };

  const filterName = listFilter === 'all' ? t('tasks.allLists') : calendarMap.get(listFilter)?.name;
  const openCount = counts.today + counts.upcoming + counts.anytime;
  const groupTitle = (g: TaskGroup): string => {
    if (g.kind !== 'doneDay') return t(`tasks.group.${g.kind}` as 'tasks.group.today');
    if (isSameDay(g.day!, now)) return t('tasks.group.today');
    if (isSameDay(g.day!, addDays(now, -1))) return t('tasks.group.yesterday');
    return fmt.date(g.day!, { weekday: 'long', month: 'short', day: 'numeric', ...(g.day!.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  };

  keys.current = (e) => {
    const panel = content.current?.closest<HTMLElement>('aside');
    if (panel) onTaskKeys(e, panel, tasks, (x) => !!calendarMap.get(x.calendarId)?.readOnly, () => update({ tasksPanelOpen: false }));
  };

  return (
    <div ref={content} className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-1 pr-2 pl-4 kp:h-10">
        <h2 className="text-base font-semibold">{t('tasks.title')}</h2>
        {openCount > 0 && <span className="bg-bg-strong text-text-weak ml-1 rounded-full px-2 text-xs font-semibold">{openCount}</span>}
        <div className="flex-1" />
        <IconButton label={t('tasks.newTitle')} onClick={() => openNewTask({}, writableTarget ? targetList : undefined)}>
          <Plus size={20} />
        </IconButton>
        <IconButton label={t('tasks.close')} onClick={() => update({ tasksPanelOpen: false })}>
          <X size={20} />
        </IconButton>
      </div>

      {taskLists.length === 0 ? (
        <div className="text-text-weak flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <ListTodo size={44} strokeWidth={1.25} className="text-text-hint" />
          <p>{t('tasks.noLists')}</p>
        </div>
      ) : (
        <>
          <div className="px-3 pb-2 kp:pb-1">
            <SegmentedControl<SmartList>
              full
              fit
              label={t('tasks.lists')}
              value={smartList}
              onChange={(v) => update({ tasksSmartList: v })}
              options={SMART_LISTS.map((id) => ({
                value: id,
                name: id === 'done' ? t('tasks.list.done') : t('tasks.list.named', { name: t(`tasks.list.${id}` as 'tasks.list.today'), n: counts[id] }),
                label: (
                  <span className="flex min-w-0 items-baseline gap-1">
                    <span className="truncate">{t(`tasks.list.${id}` as 'tasks.list.today')}</span>
                    {id !== 'done' && counts[id] > 0 && <span className="text-text-hint text-[0.6875rem] font-normal tabular-nums">{counts[id]}</span>}
                  </span>
                ),
              }))}
            />
          </div>
          <div className="flex items-center justify-between gap-2 px-4 pb-2 kp:pb-0 kp:[&_button]:min-h-8">
            <Menu
              placement="bottom-start"
              trigger={
                <button type="button" className="hover:bg-bg-weak pointer-coarse:min-h-11 -ml-2 flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-[0.8125rem] font-medium">
                  {listFilter !== 'all' && <span className="h-2.5 w-2.5 rounded-full" style={{ background: normalizeItemColor(calendarMap.get(listFilter)?.color) }} />}
                  <span className="truncate">{filterName}</span>
                  <ChevronDown size={14} />
                </button>
              }
              items={[
                { label: t('tasks.allLists'), checked: listFilter === 'all', onSelect: () => setListFilter('all') },
                'separator',
                ...taskLists.map((c) => ({
                  label: (
                    <span className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: normalizeItemColor(c.color) }} />
                      {c.name}
                    </span>
                  ),
                  checked: listFilter === c.id,
                  onSelect: () => setListFilter(c.id),
                })),
              ]}
            />
            {/* Done is always newest first, in groups by day: a sort choice would do nothing there. */}
            {smartList !== 'done' && (
            <Menu
              placement="bottom-end"
              trigger={
                <button type="button" aria-label={`${t('tasks.sort')}: ${t(`tasks.sort.${sort}` as 'tasks.sort.date')}`} className="hover:bg-bg-weak text-text-weak -mr-2 flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[0.8125rem] font-medium pointer-coarse:min-h-11">
                  <ArrowUpDown size={14} aria-hidden />
                  <span>{t(`tasks.sort.${sort}` as 'tasks.sort.date')}</span>
                </button>
              }
              items={TASK_SORTS.map((id) => ({ label: t(`tasks.sort.${id}` as 'tasks.sort.date'), checked: sort === id, onSelect: () => update({ tasksSort: id }) }))}
            />
            )}
          </div>
          {writableTarget && (
            <form
              className="px-3 pb-2"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <div className="field flex items-center gap-2 py-1.5 kp:min-h-9 kp:py-0.5">
                <Plus size={18} className="text-primary shrink-0" />
                <input data-task-add className="field-plain py-0.5" value={input} onChange={(e) => setInput(e.target.value)} placeholder={t('tasks.addPlaceholder')} aria-label={t('tasks.add')} />
              </div>
            </form>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-4">
            {groups.length === 0 && (
              <div className="text-text-weak flex flex-col items-center gap-3 px-6 py-12 text-center">
                <CheckCircle2 size={44} strokeWidth={1.25} className="text-success" />
                <p>{t(`tasks.empty.${smartList}` as 'tasks.empty.today')}</p>
              </div>
            )}
            {groups.map((g) => (
              <section key={g.id} className="mb-1">
                <div className="flex items-center">
                  <button
                    type="button"
                    className={`hover:bg-bg-weak pointer-coarse:min-h-11 kp:min-h-7! kp:py-0.5 flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-3 py-1.5 text-left text-[0.75rem] font-semibold tracking-wide uppercase ${g.kind === 'overdue' ? 'text-danger' : 'text-text-weak'}`}
                    onClick={() => setCollapsed((c) => ({ ...c, [g.id]: !c[g.id] }))}
                    aria-expanded={!collapsed[g.id]}
                  >
                    <ChevronDown size={14} className={`transition-transform ${collapsed[g.id] ? '-rotate-90' : ''}`} />
                    {groupTitle(g)}
                    <span className="text-text-hint font-normal">{g.tasks.length}</span>
                  </button>
                  {g.kind === 'overdue' && late.length > 0 && (
                    <Menu
                      placement="bottom-end"
                      trigger={
                        <button type="button" data-move-all aria-label={t('tasks.moveAllOverdue')} className="hover:bg-bg-weak text-text-weak mr-1 flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[0.8125rem] font-medium pointer-coarse:min-h-11 kp:min-h-7! kp:py-0.5">
                          <CalendarArrowDown size={14} aria-hidden />
                          {t('tasks.moveAll')}
                          {keyboardPhone && <span className="text-text-weak text-xs font-normal" aria-hidden>M</span>}
                        </button>
                      }
                      items={[
                        { label: t('tasks.toToday'), onSelect: () => catchUp(0) },
                        { label: t('tasks.toTomorrow'), onSelect: () => catchUp(1) },
                      ]}
                    />
                  )}
                </div>
                {!collapsed[g.id] && g.tasks.map((task) => renderTask(task, 0))}
              </section>
            ))}
          </div>
          {keyboardPhone && (
            <div data-key-hints className="bg-bg-weak text-text-weak flex h-6 shrink-0 flex-wrap content-start justify-center gap-x-3 overflow-hidden px-2 text-[0.6875rem] whitespace-nowrap">
              {(
                [
                  ['J K', 'hint.select'],
                  ['Space', 'hint.done'],
                  ['S', 'hint.snooze'],
                  ['N', 'hint.add'],
                  ['G', 'hint.close'],
                ] as const
              ).map(([key, label]) => (
                <span key={key} className="leading-6">
                  <b className="text-text font-semibold">{key}</b> {t(label)}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
