import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, CalendarPlus, Check, Flag, AlignLeft, ListTodo, Repeat, Bell, ListTree, X, Gauge, Plus, Tag } from 'lucide-react';
import { errorMessage, useUi, type TaskEditorState } from '@/store/ui';
import { calendarsFor, canDeleteItems, useData } from '@/store/data';
import { useT } from '@/i18n';
import { useTasks } from '@/hooks/useCalendarData';
import { deleteTask, openEditTask, saveTask } from '@/lib/actions';
import { isSameDay, minutesOfDay, setMinutesOfDay } from '@/lib/date';
import type { Task, TaskData } from '@/lib/ical/types';
import { createTaskIcs, emptyTask } from '@/lib/ical/tasks';
import { DEFAULT_TASK_COLOR, normalizeItemColor, readableText } from '@/lib/color';
import { Modal } from '@/components/ui/Modal';
import { TOUCH_MIN } from '@/components/ui/touch';
import { Button } from '@/components/ui/Button';
import { IconRow as Row, SegmentedControl, Toggle } from '@/components/ui/Controls';
import { TagField } from '@/components/ui/TagField';
import { DateField, TimeField } from '@/components/ui/DateTimeFields';
import { RecurrenceFields } from '@/components/events/RecurrenceFields';
import { AlarmFields, PersistentToggle } from '@/components/events/AlarmFields';
import { TaskItem } from './TaskItem';
import { useDiscardGuard } from '@/components/ui/discardGuard';
import { ScheduleTask } from '@/daybook/ScheduleTask';
import { startAfterDue } from '@/daybook/taskLists';
import { movedTaskData } from '@/daybook/taskSchedule';

export function TaskEditor() {
  const state = useUi((s) => s.taskEditor);
  if (!state) return null;
  return <TaskForm key={state.objectUrl ?? state.data.uid} state={state} />;
}

const PRIORITIES = [
  { value: 0, key: 'tasks.priority.none' },
  { value: 9, key: 'tasks.priority.low' },
  { value: 5, key: 'tasks.priority.medium' },
  { value: 1, key: 'tasks.priority.high' },
] as const;

function normalizePriority(p: number) {
  if (!p) return 0;
  if (p <= 4) return 1;
  if (p === 5) return 5;
  return 9;
}

function TaskForm({ state }: { state: TaskEditorState }) {
  const t = useT();
  const close = () => useUi.getState().openTaskEditor(null);
  const calendars = useData((s) => s.calendars);
  const lists = useMemo(() => calendarsFor('VTODO', calendars).filter((c) => !c.readOnly || c.id === state.calendarId), [calendars, state.calendarId]);
  const allTasks = useTasks({ includeHidden: true });
  const [data, setData] = useState<TaskData>((state.draft ?? state).data);
  const [calendarId, setCalendarId] = useState((state.draft ?? state).calendarId);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [subtaskInput, setSubtaskInput] = useState('');
  const [tagDraft, setTagDraft] = useState(false);
  const flushTagsRef = useRef<(() => void) | null>(null);
  const dataRef = useRef(data);
  const updateData = (fn: (d: TaskData) => TaskData) => {
    const next = fn(dataRef.current);
    dataRef.current = next;
    setData(next);
  };
  const set = (patch: Partial<TaskData>) => updateData((d) => ({ ...d, ...patch }));
  const list = calendars.find((c) => c.id === calendarId);
  // Daybook: closing with changes asks first.
  const dirty = !!state.typed || !!state.draft || JSON.stringify(data) !== JSON.stringify(state.data) || calendarId !== state.calendarId || subtaskInput.trim() !== '' || tagDraft;
  const requestClose = useDiscardGuard(dirty, close);
  const pendingSubtask = useRef<Task | null>(null);
  const confirmOpenSubtask = useDiscardGuard(dirty, () => {
    const next = pendingSubtask.current;
    pendingSubtask.current = null;
    if (next) openEditTask(next);
  });
  const openSubtask = (sub: Task) => {
    pendingSubtask.current = sub;
    void confirmOpenSubtask();
  };
  // Daybook: a task cannot start after it is due.
  const badStart = startAfterDue(data);

  // The subtasks live in the list the task is stored in until Save moves it, not in the list picked in the form.
  const storedIn = state.mode === 'edit' ? state.calendarId : calendarId;
  const storedList = calendars.find((c) => c.id === storedIn);
  const subtasks = allTasks.filter((x) => x.calendarId === storedIn && x.parentUid === data.uid);
  const parentCandidates = allTasks.filter((x) => x.calendarId === calendarId && x.uid !== data.uid && x.parentUid !== data.uid && !x.completed);

  const submit = async () => {
    // Enter and Ctrl+Enter bypass the disabled button.
    if (savingRef.current || !dataRef.current.title.trim() || list?.readOnly || badStart || useUi.getState().confirmPrompt) return;
    // Commit any half-typed tag before reading the latest form data.
    flushTagsRef.current?.();
    savingRef.current = true;
    setSaving(true);
    try {
      // A subtask typed but not entered yet is meant too; one that cannot be added keeps the form open.
      if (state.mode === 'edit' && !(await addSubtask())) return;
      const current = dataRef.current;
      await saveTask(state, { ...current, title: current.title.trim() }, calendarId, close);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void submit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /** Adds the subtask typed; false when it could not be. */
  const addSubtask = async (): Promise<boolean> => {
    const title = subtaskInput.trim();
    if (!title || storedList?.readOnly) return true;
    const child = emptyTask({ title, parentUid: data.uid });
    setSubtaskInput('');
    try {
      await useData.getState().applyOps([{ type: 'create', calendarId: storedIn, uid: child.uid, data: createTaskIcs(child) }]);
      return true;
    } catch (err) {
      setSubtaskInput(title);
      useUi.getState().toast(errorMessage(err), 'error');
      return false;
    }
  };

  return (
    <Modal
      open
      onClose={() => void requestClose()}
      size="md"
      fullscreenOnMobile
      initialFocus="input[name=title]"
      title={state.mode === 'create' ? t('tasks.newTitle') : t('tasks.editTitle')}
      footer={
        <>
          {state.mode === 'edit' && state.objectUrl && canDeleteItems(calendars.find((c) => c.id === state.calendarId)) && (
            <Button
              variant="ghost"
              className="text-danger mr-auto"
              onClick={async () => {
                const task = allTasks.find((x) => x.objectUrl === state.objectUrl);
                if (task && (await deleteTask(task))) close();
              }}
            >
              {t('editor.delete')}
            </Button>
          )}
          {list?.readOnly && <span className="text-text-weak mr-auto text-xs">{t('event.readOnly')}</span>}
          <Button onClick={() => void requestClose()}>{t('editor.cancel')}</Button>
          <Button variant="primary" onClick={() => void submit()} loading={saving} disabled={!data.title.trim() || list?.readOnly || badStart}>
            {t('editor.save')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4 pb-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            role="checkbox"
            aria-checked={data.completed}
            aria-label={data.completed ? t('tasks.reopen') : t('tasks.complete')}
            title={data.completed ? t('tasks.reopen') : t('tasks.complete')}
            onClick={() =>
              set({
                completed: !data.completed,
                status: data.completed ? 'NEEDS-ACTION' : 'COMPLETED',
                completedAt: data.completed ? undefined : new Date(),
                // Reopened, a task starts again from nothing, not from the 100 its completion wrote.
                percent: data.completed && data.percent >= 100 ? 0 : data.percent,
              })
            }
            className="pointer-coarse:after:absolute pointer-coarse:after:-inset-3 relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2"
            style={{ borderColor: normalizeItemColor(list?.color), background: data.completed ? normalizeItemColor(list?.color) : 'transparent' }}
          >
            {data.completed && <Check size={14} strokeWidth={3.5} color={readableText(normalizeItemColor(list?.color) ?? DEFAULT_TASK_COLOR)} aria-hidden />}
          </button>
          <input
            name="title"
            value={data.title}
            onChange={(e) => set({ title: e.target.value })}
            placeholder={t('tasks.taskTitle')}
            aria-label={t('tasks.taskTitle')}
            className={`border-border focus:border-primary min-w-0 flex-1 border-b-2 bg-transparent pb-2 text-xl font-semibold outline-none ${data.completed ? 'text-text-hint line-through' : ''}`}
          />
        </div>

        <Row icon={<ListTodo size={18} />}>
          <div className="flex items-center gap-2">
            <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: normalizeItemColor(list?.color) }} />
            <select
              className="field"
              value={calendarId}
              onChange={(e) => {
                const nextId = e.target.value;
                setCalendarId(nextId);
                if (data.parentUid && !allTasks.some((x) => x.calendarId === nextId && x.uid === data.parentUid)) {
                  set({ parentUid: undefined });
                }
              }}
              aria-label={t('tasks.list')}
            >
              {lists.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </Row>

        <Row icon={<CalendarClock size={18} />}>
          <div className="flex flex-wrap items-center gap-2">
            <DateField
              className="w-auto min-w-[9rem] flex-1"
              label={t('tasks.due')}
              placeholder={t('tasks.due')}
              value={data.due}
              // A timed task keeps its time when the day changes.
              onChange={(d) => set({ due: data.due && !data.dueAllDay ? setMinutesOfDay(d, minutesOfDay(data.due)) : d })}
            />
            {data.due && !data.dueAllDay && (
              <TimeField className="w-[6.75rem] sm:w-[7.5rem]" label={t('tasks.dueTime')} value={data.due} onChange={(m) => set({ due: setMinutesOfDay(data.due!, m) })} />
            )}
            {data.due && (
              <label className="flex items-center gap-2 text-[0.8125rem]">
                <Toggle
                  checked={!data.dueAllDay}
                  onChange={(v) => {
                    const d = data.due!;
                    set({ dueAllDay: !v, due: v ? new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9) : new Date(d.getFullYear(), d.getMonth(), d.getDate()) });
                  }}
                  label={t('tasks.dueTime')}
                />
                {t('tasks.dueTime')}
              </label>
            )}
            {data.due && (
              <button type="button" aria-label={t('tasks.clearDue')} title={t('tasks.clearDue')} className={`text-text-weak hover:bg-bg-weak ${TOUCH_MIN} flex items-center justify-center rounded-lg p-2`} onClick={() => set({ due: undefined, rrule: undefined, ruleAsWritten: undefined, alarms: [] })}>
                <X size={16} />
              </button>
            )}
          </div>
          {/* With a due date too: an overdue task is put on another day with one tap. Its time, its repeating and its reminders stay. */}
          {!data.completed && !list?.readOnly && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[0, 1, 7].map((n) => {
                const now = new Date();
                const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
                if (data.due && isSameDay(data.due, d)) return null;
                const timed = !!data.due && !data.dueAllDay;
                return (
                  <button
                    key={n}
                    type="button"
                    className={`border-border hover:bg-bg-weak ${TOUCH_MIN} rounded-full border px-3 py-1 text-[0.8125rem]`}
                    onClick={() => updateData((was) => movedTaskData(was, timed ? setMinutesOfDay(d, minutesOfDay(was.due!)) : d, !timed))}
                  >
                    {n === 0 ? t('tasks.group.today') : n === 1 ? t('tasks.group.tomorrow') : t('tasks.nextWeek')}
                  </button>
                );
              })}
            </div>
          )}
        </Row>

        <Row icon={<CalendarPlus size={18} />}>
          <div className="flex flex-wrap items-center gap-2">
            <DateField
              className="w-auto min-w-[9rem] flex-1"
              label={t('tasks.start')}
              placeholder={t('tasks.start')}
              value={data.start}
              // A start that has a time keeps it when the day changes.
              onChange={(d) => set({ start: data.start && (data.start.getHours() || data.start.getMinutes()) ? setMinutesOfDay(d, minutesOfDay(data.start)) : d })}
            />
            {data.start && (
              <button type="button" aria-label={t('tasks.clearStart')} title={t('tasks.clearStart')} className={`text-text-weak hover:bg-bg-weak ${TOUCH_MIN} flex items-center justify-center rounded-lg p-2`} onClick={() => set({ start: undefined })}>
                <X size={16} />
              </button>
            )}
          </div>
          {badStart ? (
            <p role="alert" className="text-danger mt-1 text-xs">
              {t('tasks.startAfterDue')}
            </p>
          ) : (
            data.start && <p className="text-text-hint mt-1 text-xs">{t('tasks.startHint')}</p>
          )}
        </Row>

        {!list?.readOnly && !data.completed && (
          <Row icon={<CalendarClock size={18} />} align="center">
            <ScheduleTask onPick={(start) => set({ due: start, dueAllDay: false })} />
          </Row>
        )}

        {data.due && (
          <Row icon={<Repeat size={18} />}>
            <RecurrenceFields rule={data.rrule} asWritten={data.ruleAsWritten} start={data.due} onChange={(rrule, ruleAsWritten) => set({ rrule, ruleAsWritten })} follow={state.mode === 'edit'} ruleStart={state.data.ruleDate?.due ?? state.data.ruleDate?.start} />
          </Row>
        )}

        {data.due && (
          <Row icon={<Bell size={18} />}>
            <div className="flex flex-col gap-2">
              <AlarmFields task alarms={data.alarms} allDay={data.dueAllDay} onChange={(alarms) => set({ alarms })} />
              <PersistentToggle task checked={!!data.persistent} disabled={data.alarms.length === 0 && !data.persistent} onChange={(persistent) => set({ persistent })} />
            </div>
          </Row>
        )}

        <Row icon={<Flag size={18} />} align="center">
          <SegmentedControl
            value={normalizePriority(data.priority)}
            onChange={(priority) => set({ priority })}
            options={PRIORITIES.map((p) => ({
              value: p.value,
              label: (
                <span className="flex items-center gap-1.5">
                  {p.value > 0 && <Flag size={12} fill="currentColor" style={{ color: p.value === 1 ? 'var(--danger)' : p.value === 5 ? 'var(--warning)' : 'var(--primary)' }} />}
                  {t(p.key)}
                </span>
              ),
            }))}
          />
        </Row>

        <Row icon={<Gauge size={18} />} align="center">
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={0}
              max={100}
              step={10}
              value={data.completed ? 100 : data.percent}
              disabled={data.completed}
              onChange={(e) => {
                const percent = Number(e.target.value);
                // 100 % is done: the same patch as the check circle, so the task leaves Today and Overdue.
                if (percent >= 100) set({ percent, completed: true, status: 'COMPLETED', completedAt: new Date() });
                else set({ percent, status: percent > 0 ? 'IN-PROCESS' : 'NEEDS-ACTION' });
              }}
              className="pointer-coarse:h-10 flex-1 accent-[var(--primary)]"
              aria-label={t('tasks.progress')}
            />
            <span className="text-text-weak w-10 text-right text-[0.8125rem] tabular-nums">{data.completed ? 100 : data.percent}%</span>
          </div>
        </Row>

        <Row icon={<AlignLeft size={18} />}>
          <textarea className="field min-h-24 resize-y" rows={3} value={data.description} onChange={(e) => set({ description: e.target.value })} placeholder={t('tasks.notes')} aria-label={t('tasks.notes')} />
        </Row>

        <Row icon={<Tag size={18} />} label={t('editor.categories')}>
          <TagField
            value={data.categories}
            onChange={(categories) => set({ categories })}
            label={t('editor.categories')}
            placeholder={t('editor.categoriesHint')}
            flushRef={flushTagsRef}
            onDraftChange={setTagDraft}
          />
        </Row>

        <Row icon={<ListTree size={18} />}>
          <div className="flex flex-col gap-2">
            {parentCandidates.length > 0 && (
              <select className="field" value={data.parentUid ?? ''} onChange={(e) => set({ parentUid: e.target.value || undefined })} aria-label={t('tasks.subtaskOf')}>
                <option value="">{t('tasks.subtaskOf')}: —</option>
                {parentCandidates.map((p) => (
                  <option key={p.uid} value={p.uid}>
                    {p.title}
                  </option>
                ))}
              </select>
            )}
            {state.mode !== 'edit' && <p className="text-text-hint text-xs">{t('tasks.subtasksAfterSave')}</p>}
            {state.mode === 'edit' && (
              <div>
                <div className="text-text-weak mb-1 text-xs font-semibold">{t('tasks.subtasks')}</div>
                <div className="-mx-3">
                  {subtasks.map((s) => (
                    <TaskItem key={s.objectUrl} task={s} calendar={storedList} showList={false} onOpen={openSubtask} />
                  ))}
                </div>
                {!storedList?.readOnly && (
                  <div className="field mt-1 flex items-center gap-2 py-1">
                    <Plus size={16} className="text-primary shrink-0" />
                    <input
                      className="field-plain py-0.5"
                      value={subtaskInput}
                      onChange={(e) => setSubtaskInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void addSubtask();
                        }
                      }}
                      placeholder={t('tasks.addSubtask')}
                      aria-label={t('tasks.addSubtask')}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </Row>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
