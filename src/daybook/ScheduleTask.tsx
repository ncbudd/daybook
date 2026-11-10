// Daybook: "Schedule" on a task: suggests free times today and tomorrow, within
// working hours, from the events of the calendars shown. Choosing one hands its
// start to the caller, which gives the task that due time (the task editor
// fills its form; the task card moves the task the way a drag onto the
// calendar does, with Undo).
import { useId, useMemo, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { useOccurrences } from '@/hooks/useCalendarData';
import { useFormat } from '@/hooks/useFormat';
import { useT } from '@/i18n';
import { isSameDay } from '@/lib/date';
import { useSettings } from '@/store/settings';
import { SegmentedControl } from '@/components/ui/Controls';
import { busyFrom, freeSlots, type FreeSlot } from './freeSlots';

const LENGTHS = [30, 60] as const;

/** "Today 2:15 – 2:45 PM". */
export function useSlotLabel(): (slot: FreeSlot, now?: Date) => string {
  const t = useT();
  const fmt = useFormat();
  return (slot, now = new Date()) => {
    const day = isSameDay(slot.start, now) ? t('tasks.schedule.today') : isSameDay(slot.start, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)) ? t('tasks.schedule.tomorrow') : fmt.date(slot.start, { weekday: 'short', month: 'short', day: 'numeric' });
    return `${day} ${fmt.time(slot.start)} – ${fmt.time(slot.end)}`;
  };
}

export function ScheduleTask({ onPick, className = '' }: { onPick: (start: Date, label: string) => void; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [minutes, setMinutes] = useState<number>(30);
  const panelId = useId();
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className={`border-border hover:bg-bg-weak flex items-center gap-1.5 rounded-full border px-3 py-1 text-[0.8125rem] font-medium pointer-coarse:min-h-11 ${open ? 'bg-bg-weak' : ''}`}
      >
        <CalendarClock size={14} aria-hidden />
        {t('tasks.schedule')}
      </button>
      <div id={panelId} hidden={!open}>
        {open && <Suggestions minutes={minutes} onMinutes={setMinutes} onPick={onPick} />}
      </div>
    </div>
  );
}

function Suggestions({ minutes, onMinutes, onPick }: { minutes: number; onMinutes: (m: number) => void; onPick: (start: Date, label: string) => void }) {
  const t = useT();
  const dayStartHour = useSettings((s) => s.dayStartHour);
  const dayEndHour = useSettings((s) => s.dayEndHour);
  const label = useSlotLabel();
  // Read once when it opens: the suggestions do not move under the pointer.
  const [now] = useState(() => new Date());
  const range = useMemo(() => ({ start: new Date(now.getFullYear(), now.getMonth(), now.getDate()), end: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2) }), [now]);
  const occurrences = useOccurrences(range);
  const slots = useMemo(() => freeSlots({ now, minutes, dayStartHour, dayEndHour, busy: busyFrom(occurrences) }), [now, minutes, dayStartHour, dayEndHour, occurrences]);

  return (
    <div className="mt-2 flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className="text-text-weak text-[0.8125rem]">{t('tasks.schedule.length')}</span>
        <SegmentedControl
          label={t('tasks.schedule.length')}
          value={minutes}
          onChange={onMinutes}
          options={LENGTHS.map((m) => ({ value: m, label: t('tasks.schedule.minutes', { n: m }) }))}
        />
      </div>
      {slots.length === 0 ? (
        <p role="status" className="text-text-weak text-[0.8125rem]">
          {t('tasks.schedule.none')}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-1.5" aria-label={t('tasks.schedule.suggested')}>
          {slots.map((slot) => (
            <li key={slot.start.getTime()}>
              <button
                type="button"
                onClick={() => onPick(slot.start, label(slot, now))}
                className="border-border hover:bg-bg-weak rounded-xl border px-3 py-1.5 text-left text-[0.8125rem] tabular-nums pointer-coarse:min-h-11"
              >
                {label(slot, now)}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-text-hint text-xs">{t('tasks.schedule.hint')}</p>
    </div>
  );
}
