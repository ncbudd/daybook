// Daybook: "Quick add": one line for an event or a task, a preview of what was
// understood, Enter to save (offline too: it goes through the same outbox as
// any edit). Opened from the New event menu or with the Q key.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Bell, CalendarClock, Flag, Link2, MapPin, Mic, Repeat, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { SegmentedControl } from '@/components/ui/Controls';
import { Modal } from '@/components/ui/Modal';
import { useDiscardGuard } from '@/components/ui/discardGuard';
import { defaultEventCalendarId, defaultTaskListId, newEventDraft, openNewTask, quickAddTask, saveEvent } from '@/lib/actions';
import { defaultAlarmsFor } from '@/lib/calendarAlarms';
import { calendarColor } from '@/lib/color';
import { describeAlarm, describeRule } from '@/lib/describe';
import { calendarsFor, useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { useFormat, type Formatter } from '@/hooks/useFormat';
import { useKeyboardPhone } from '@/hooks/useKeyboardPhone';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useT, type TFunction } from '@/i18n';
import { parseQuickLine } from './quickTokens';
import { hasTaskPrefix, parseQuickTask, stripTaskPrefix } from './quickTask';
import { speechAvailable, startListening, type Listening } from './speech';

export const QUICK_ADD_EVENT = 'daybook:quick-add-event';

export function openQuickAddEvent(): void {
  window.dispatchEvent(new Event(QUICK_ADD_EVENT));
}

type QuickMode = 'event' | 'task';

/** In the app's language and 12/24-hour setting, as everywhere else. */
function describeWhen(fmt: Formatter, start: Date, end: Date, allDay: boolean): string {
  const day = (d: Date) => fmt.date(d, { weekday: 'short', month: 'short', day: 'numeric' });
  const time = (d: Date) => fmt.time(d);
  if (allDay) {
    const last = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);
    return last.getTime() > start.getTime() ? `${day(start)} – ${day(last)} · all day` : `${day(start)} · all day`;
  }
  const sameDay = start.toDateString() === end.toDateString();
  return sameDay ? `${day(start)} · ${time(start)} – ${time(end)}` : `${day(start)} ${time(start)} – ${day(end)} ${time(end)}`;
}

function describeTaskDue(fmt: Formatter, due: Date | undefined, timed: boolean, noDate: string): string {
  if (!due) return noDate;
  const day = fmt.date(due, { weekday: 'short', month: 'short', day: 'numeric' });
  return timed ? `${day} · ${fmt.time(due)}` : day;
}

function priorityLabel(priority: number, t: TFunction): string {
  if (!priority) return '';
  if (priority <= 4) return t('tasks.priority.high');
  if (priority === 5) return t('tasks.priority.medium');
  return t('tasks.priority.low');
}

export function QuickAddEventHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(QUICK_ADD_EVENT, show);
    return () => window.removeEventListener(QUICK_ADD_EVENT, show);
  }, []);
  return open ? <QuickAddEventDialog onClose={() => setOpen(false)} /> : null;
}

function QuickAddEventDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [chosenMode, setChosenMode] = useState<QuickMode>('event');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const minutes = useSettings((s) => s.defaultEventDuration);
  const fmt = useFormat();
  const t = useT();
  const allCalendars = useData((s) => s.calendars);
  // The calendars and task lists an item can go to (#name matches these).
  const writable = useMemo(() => calendarsFor('VEVENT', allCalendars).filter((c) => !c.readOnly), [allCalendars]);
  const writableLists = useMemo(() => calendarsFor('VTODO', allCalendars).filter((c) => !c.readOnly), [allCalendars]);
  const canAddTask = writableLists.length > 0;
  // A leading "todo:", "to-do:" or "task:" forces task mode while it is there.
  const mode: QuickMode = canAddTask && (hasTaskPrefix(text) || chosenMode === 'task') ? 'task' : 'event';
  const taskInput = stripTaskPrefix(text).trim();
  const parsed = useMemo(() => (mode === 'event' && text.trim() ? parseQuickLine(text, writable, new Date(), minutes) : null), [mode, text, minutes, writable]);
  const parsedTask = useMemo(() => (mode === 'task' && taskInput ? parseQuickTask(text, writableLists, new Date()) : null), [mode, text, taskInput, writableLists]);
  // Daybook: chosen with Tab on a keyboard phone, where a # takes two keys.
  const keyboardPhone = useKeyboardPhone();
  const tiny = useMediaQuery('(max-height: 220px)');
  const [picked, setPicked] = useState<string | null>(null);
  const [pickedList, setPickedList] = useState<string | null>(null);
  // Where the event or task goes: the one named with #, else the one chosen with Tab, else the default.
  const target = writable.find((c) => c.id === (parsed?.calendar?.id ?? picked ?? defaultEventCalendarId()));
  const nextCalendar = () => setPicked(writable[(writable.findIndex((c) => c.id === target?.id) + 1) % writable.length].id);
  const targetList = writableLists.find((c) => c.id === (parsedTask?.list?.id ?? pickedList ?? defaultTaskListId()));
  const nextList = () => setPickedList(writableLists[(writableLists.findIndex((c) => c.id === targetList?.id) + 1) % writableLists.length].id);

  const taskTitle = parsedTask ? parsedTask.title || taskInput : '';
  const ready = mode === 'task' ? !!(parsedTask && targetList) : !!parsed;

  const draftFor = () => {
    if (!parsed) return null;
    const draft = newEventDraft(parsed.start, parsed.end, parsed.allDay);
    if (!draft) return null;
    draft.data = { ...draft.data, title: parsed.title || text.trim(), location: parsed.location, ...(parsed.url ? { url: parsed.url } : {}) };
    const into = parsed.calendar?.id ?? picked;
    if (into) {
      draft.calendarId = into;
      draft.data.alarms = defaultAlarmsFor(into, parsed.allDay);
    }
    if (parsed.alarms.length) draft.data.alarms = [...parsed.alarms];
    if (parsed.rrule) draft.data.rrule = parsed.rrule;
    return draft;
  };

  const add = async () => {
    if (busyRef.current) return;
    if (mode === 'task') {
      if (!parsedTask || !targetList) return;
      busyRef.current = true;
      setBusy(true);
      try {
        const ok = await quickAddTask(taskTitle, targetList.id, parsedTask.due, {
          dueAllDay: !parsedTask.timed,
          priority: parsedTask.priority,
          alarms: parsedTask.alarms,
          rrule: parsedTask.rrule,
        });
        if (!ok) return;
        useUi.getState().toast(t('tasks.addedTo', { list: targetList.name }), 'success');
        onClose();
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
      return;
    }
    const draft = draftFor();
    if (!draft) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await saveEvent(draft, draft.data, draft.calendarId, onClose);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  // What a screen reader hears of the preview: a short line, said once typing pauses (not on every key).
  const alarmText = parsed?.alarms.map((m) => describeAlarm(m, parsed.allDay, t, fmt)).join(', ') ?? '';
  const repeatText = parsed?.rrule ? describeRule(parsed.rrule, t, fmt) : '';
  const calendarText = !target ? '' : parsed?.unknownCalendar ? t('quick.calendarUnknown', { name: parsed.unknownCalendar, fallback: target.name }) : parsed?.calendar || picked ? t('quick.calendarLine', { name: target.name }) : t('quick.calendarDefault', { name: target.name });
  const eventSummary = parsed
    ? `${parsed.title || text.trim()}, ${describeWhen(fmt, parsed.start, parsed.end, parsed.allDay)}${parsed.location ? `, ${parsed.location}` : ''}${parsed.url ? `, ${parsed.url}` : ''}${calendarText ? `, ${calendarText}` : ''}${repeatText ? `, ${t('quick.repeatLine', { rule: repeatText })}` : ''}${alarmText ? `, ${t('quick.reminderLine', { when: alarmText })}` : ''}`
    : '';

  const taskDueText = parsedTask ? describeTaskDue(fmt, parsedTask.due, parsedTask.timed, t('tasks.group.noDate')) : '';
  const taskRepeatText = parsedTask?.rrule ? describeRule(parsedTask.rrule, t, fmt) : '';
  const taskAlarmText = parsedTask?.alarms.map((m) => describeAlarm(m, !parsedTask.timed, t, fmt)).join(', ') ?? '';
  const taskPriorityText = parsedTask ? priorityLabel(parsedTask.priority, t) : '';
  const listText = !targetList ? '' : parsedTask?.unknownList ? t('quick.listUnknown', { name: parsedTask.unknownList, fallback: targetList.name }) : parsedTask?.list || pickedList ? t('quick.listLine', { name: targetList.name }) : t('quick.listDefault', { name: targetList.name });
  const taskSummary = parsedTask
    ? `${taskTitle}, ${taskDueText}${listText ? `, ${listText}` : ''}${taskRepeatText ? `, ${t('quick.repeatLine', { rule: taskRepeatText })}` : ''}${taskAlarmText ? `, ${t('quick.reminderLine', { when: taskAlarmText })}` : ''}${taskPriorityText ? `, ${t('quick.priorityLine', { level: taskPriorityText })}` : ''}`
    : '';

  const summary = mode === 'task' ? taskSummary : eventSummary;
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSpoken(summary), 600);
    return () => clearTimeout(timer);
  }, [summary]);

  // Speaking it: the words go into the line (after what is typed there), to check before adding.
  const [canSpeak, setCanSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const [micError, setMicError] = useState('');
  useEffect(() => {
    let alive = true;
    void speechAvailable().then((ok) => alive && setCanSpeak(ok));
    return () => {
      alive = false;
    };
  }, []);
  // While listening the words go into the line as they come (after what was typed), so the preview follows along.
  const [level, setLevel] = useState(0);
  const session = useRef<Listening | null>(null);
  /** The mic was tapped and the recognizer is not up yet (a permission question can take long). */
  const starting = useRef(false);
  /** False once the dialog is gone: a session that comes up after that is dropped at once. */
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      session.current?.cancel();
    };
  }, []);
  const speak = async () => {
    // A second tap: done talking.
    if (session.current) {
      session.current.stop();
      return;
    }
    // A second tap before the first one has started: one recognizer is enough.
    if (starting.current) return;
    starting.current = true;
    setMicError('');
    const base = text.trim();
    const join = (words: string) => (base && words ? `${base} ${words}` : base || words);
    setListening(true);
    setLevel(0);
    try {
      const s = await startListening({ partial: (words) => alive.current && setText(join(words.trim())), level: (v) => alive.current && setLevel(v) }, mode === 'task' ? t('quick.sayTask') : 'Say the event');
      // The dialog closed while it started: do not leave the microphone open.
      if (!alive.current) {
        s.cancel();
        void s.done.catch(() => {});
        return;
      }
      session.current = s;
      const heard = await s.done;
      if (alive.current) setText(join(heard));
    } catch (err) {
      if (alive.current) {
        setText(base);
        setMicError(err instanceof Error ? err.message : "Couldn't hear that. Try again.");
      }
    } finally {
      starting.current = false;
      session.current = null;
      if (alive.current) {
        setListening(false);
        setLevel(0);
        document.getElementById('quick-add-event-input')?.focus();
      }
    }
  };

  // A sentence typed or dictated is asked about before it is thrown away (Escape, backdrop, Back); an empty line closes at once.
  const dismiss = useDiscardGuard(text.trim() !== '', onClose);

  const switchMode = (next: QuickMode) => {
    setChosenMode(next);
    // The word that asked for a task would keep it one.
    if (next === 'event' && hasTaskPrefix(text)) setText(stripTaskPrefix(text).trimStart());
    document.getElementById('quick-add-event-input')?.focus();
  };
  // On a keyboard phone's short screen the preview needs the room of the switch: a small button in the line does it there.
  const smallSwitch = keyboardPhone && canAddTask;

  const more = () => {
    if (mode === 'task') {
      if (!parsedTask || !targetList) return;
      onClose();
      openNewTask(
        {
          title: taskTitle,
          due: parsedTask.due,
          dueAllDay: !parsedTask.timed,
          priority: parsedTask.priority,
          alarms: parsedTask.alarms,
          rrule: parsedTask.rrule,
        },
        targetList.id,
        { typed: true },
      );
      return;
    }
    const draft = draftFor();
    if (!draft) return;
    onClose();
    useUi.getState().openEventEditor({ ...draft, typed: true });
  };

  return (
    <Modal
      open
      onClose={() => void dismiss()}
      title={t('quick.title')}
      size="md"
      initialFocus="#quick-add-event-input"
      // An on-screen keyboard over a keyboard phone leaves 140 px: the preview needs them more than the buttons (Enter adds).
      footer={keyboardPhone && tiny ? undefined : (
        <div className="flex w-full flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={more} disabled={!ready}>
            {t('editor.moreOptions')}
          </Button>
          <Button variant="primary" onClick={() => void add()} loading={busy} disabled={!ready}>
            {mode === 'task' ? t('quick.addTask') : t('quick.addEvent')}
          </Button>
        </div>
      )}
    >
      {canAddTask && !smallSwitch && (
        <div className="mb-3 short:mb-1.5">
          <SegmentedControl<QuickMode>
            label={t('quick.mode')}
            value={mode}
            onChange={switchMode}
            options={[
              { value: 'event', label: t('quick.mode.event') },
              { value: 'task', label: t('quick.mode.task') },
            ]}
          />
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <label htmlFor="quick-add-event-input" className="sr-only">
          {mode === 'task' ? t('quick.mode.task') : t('quick.mode.event')}
        </label>
        <div className="relative">
          <input
            id="quick-add-event-input"
            className={`field w-full ${smallSwitch ? (canSpeak ? 'pr-28' : 'pr-20') : canSpeak ? 'pr-12' : ''}`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (!keyboardPhone || e.key !== 'Tab' || e.shiftKey) return;
              if (mode === 'task') {
                if (!parsedTask || parsedTask.list || writableLists.length < 2) return;
                e.preventDefault();
                nextList();
                return;
              }
              if (!parsed || parsed.calendar || writable.length < 2) return;
              e.preventDefault();
              nextCalendar();
            }}
            readOnly={listening}
            placeholder={listening ? 'Listening…' : mode === 'task' ? t('quick.taskPlaceholder') : 'Lunch with Ola fri 12:30 at Panera'}
            autoComplete="off"
            enterKeyHint="done"
          />
          {smallSwitch && (
            <button
              type="button"
              data-quick-switch
              onClick={() => switchMode(mode === 'task' ? 'event' : 'task')}
              aria-label={`${t('quick.mode')}: ${mode === 'task' ? t('quick.mode.task') : t('quick.mode.event')}`}
              className={`text-text-weak hover:text-text absolute top-1/2 flex h-10 -translate-y-1/2 items-center gap-1 rounded-lg px-1.5 text-[0.75rem] font-medium ${canSpeak ? 'right-11' : 'right-1.5'}`}
            >
              {mode === 'task' ? t('quick.mode.task') : t('quick.mode.event')}
              <ArrowLeftRight size={12} aria-hidden />
            </button>
          )}
          {canSpeak && (
            <button
              type="button"
              data-quick-mic
              onClick={() => void speak()}
              aria-label={listening ? 'Stop listening' : 'Say it'}
              aria-pressed={listening}
              title={listening ? 'Stop listening' : 'Say it'}
              className={`absolute top-1/2 right-1 flex size-10 -translate-y-1/2 items-center justify-center rounded-full transition-[background-color,color,box-shadow] duration-100 ${listening ? 'bg-primary text-primary-contrast' : 'text-text-weak hover:bg-bg-weak hover:text-text'}`}
              style={listening ? { boxShadow: `0 0 0 ${3 + Math.round(level * 9)}px color-mix(in srgb, var(--primary) 22%, transparent)` } : undefined}
            >
              <Mic size={18} aria-hidden />
            </button>
          )}
        </div>
        {listening && (
          <p data-quick-listening className="text-primary mt-1.5 flex items-center gap-1.5 text-[0.8125rem] font-medium" aria-live="polite">
            <span className="bg-primary size-2 animate-pulse rounded-full" aria-hidden />
            Listening… tap the mic when you’re done
          </p>
        )}
        {micError && <p role="alert" className="text-danger mt-1.5 text-[0.8125rem]">{micError}</p>}
      </form>
      <div className="sr-only" aria-live="polite">
        {spoken}
      </div>
      <div className="mt-3 min-h-16 text-[0.8125rem] short:mt-1.5 short:min-h-0">
        {mode === 'task' ? (
          parsedTask ? (
            <div className="bg-bg-weak flex flex-col gap-1.5 rounded-xl p-3 short:gap-1 short:p-2">
              <span data-quick-title className="font-semibold">{taskTitle}</span>
              {/* A short screen shows the start of the preview: when it is comes first there, the title is in the line above. */}
              <span data-quick-due className="text-text-weak flex items-center gap-1.5 short:order-first">
                <CalendarClock size={14} aria-hidden />
                {taskDueText}
              </span>
              {targetList && (
                <span data-quick-list className={`flex items-center gap-1.5 short:order-first ${parsedTask.unknownList ? 'text-warning' : 'text-text-weak'}`}>
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: calendarColor(targetList.color) }} aria-hidden />
                  {listText}
                  {keyboardPhone && !parsedTask.list && writableLists.length > 1 && <kbd className="bg-bg border-border-weak ml-auto rounded border px-1 font-mono text-[0.6875rem]">Tab</kbd>}
                </span>
              )}
              {taskRepeatText && (
                <span data-quick-repeat className="text-text-weak flex items-center gap-1.5 short:order-first">
                  <Repeat size={14} aria-hidden />
                  {t('quick.repeatLine', { rule: taskRepeatText })}
                </span>
              )}
              {taskAlarmText && (
                <span data-quick-alarm className="text-text-weak flex items-center gap-1.5 short:order-first">
                  <Bell size={14} aria-hidden />
                  {t('quick.reminderLine', { when: taskAlarmText })}
                </span>
              )}
              {taskPriorityText && (
                <span data-quick-priority className="text-text-weak flex items-center gap-1.5 short:order-first">
                  <Flag size={14} aria-hidden />
                  {t('quick.priorityLine', { level: taskPriorityText })}
                </span>
              )}
            </div>
          ) : (
            <p data-quick-hint className="text-text-weak flex items-start gap-1.5">
              <Sparkles size={14} className="mt-0.5 shrink-0" aria-hidden />
              {t('quick.taskHint')}
            </p>
          )
        ) : parsed ? (
          <div className="bg-bg-weak flex flex-col gap-1.5 rounded-xl p-3 short:gap-1 short:p-2">
            <span data-quick-title className="font-semibold">{parsed.title || text.trim()}</span>
            <span data-quick-when className="text-text-weak flex items-center gap-1.5 short:order-first">
              <CalendarClock size={14} aria-hidden />
              {describeWhen(fmt, parsed.start, parsed.end, parsed.allDay)}
              {!parsed.understood && <span className="text-text-hint">(no date or time found: the next hour)</span>}
            </span>
            {parsed.location && (
              <span className="text-text-weak flex items-center gap-1.5">
                <MapPin size={14} aria-hidden />
                {parsed.location}
              </span>
            )}
            {parsed.url && (
              <span data-quick-url className="text-text-weak flex min-w-0 items-center gap-1.5">
                <Link2 size={14} className="shrink-0" aria-hidden />
                <span className="truncate">{parsed.url}</span>
              </span>
            )}
            {target && (
              <span data-quick-calendar className={`flex items-center gap-1.5 short:order-first ${parsed.unknownCalendar ? 'text-warning' : 'text-text-weak'}`}>
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: calendarColor(target.color) }} aria-hidden />
                {calendarText}
                {keyboardPhone && !parsed.calendar && writable.length > 1 && <kbd className="bg-bg border-border-weak ml-auto rounded border px-1 font-mono text-[0.6875rem]">Tab</kbd>}
              </span>
            )}
            {repeatText && (
              <span data-quick-repeat className="text-text-weak flex items-center gap-1.5 short:order-first">
                <Repeat size={14} aria-hidden />
                {t('quick.repeatLine', { rule: repeatText })}
              </span>
            )}
            {alarmText && (
              <span data-quick-alarm className="text-text-weak flex items-center gap-1.5 short:order-first">
                <Bell size={14} aria-hidden />
                {t('quick.reminderLine', { when: alarmText })}
              </span>
            )}
          </div>
        ) : (
          <p data-quick-hint className="text-text-weak flex items-start gap-1.5">
            <Sparkles size={14} className="mt-0.5 shrink-0" aria-hidden />
            Type it the way you’d say it: a day (fri, tomorrow, nov 12, 11/12), a time (3pm, 3-4:30pm, noon), a length (for 2h) and a place (at Panera, @ 123 Main St). {t('quick.tokensHint')}
            {canAddTask && ` ${t('quick.todoHint')}`}
          </p>
        )}
      </div>
    </Modal>
  );
}
