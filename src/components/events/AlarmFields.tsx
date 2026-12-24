import { useEffect, useId, useRef, useState } from 'react';
import { X, Plus } from 'lucide-react';
import { useT } from '@/i18n';
import { useFormat } from '@/hooks/useFormat';
import { describeAlarm } from '@/lib/describe';
import { MAX_ALARMS_PER_ITEM } from '@/lib/reminders';
import { TOUCH_MIN, TOUCH_MIN_H } from '@/components/ui/touch';
import { Toggle } from '@/components/ui/Controls';
import { IntField } from '@/components/ui/IntField';

type Unit = 'minutes' | 'hours' | 'days' | 'weeks';
const FACTOR: Record<Unit, number> = { minutes: 1, hours: 60, days: 1440, weeks: 10080 };

function split(minutes: number): { n: number; unit: Unit } {
  for (const unit of ['weeks', 'days', 'hours'] as Unit[]) {
    if (minutes >= FACTOR[unit] && minutes % FACTOR[unit] === 0) return { n: minutes / FACTOR[unit], unit };
  }
  return { n: minutes, unit: 'minutes' };
}

const TIMED_PRESETS = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080];
const ALL_DAY_PRESETS = [-720, -540, -480, 900, 960, 1440, 10080];

/**
 * Edits reminder offsets (minutes before start). Common values are offered
 * in a dropdown; other values are edited as number + unit.
 */
export function AlarmFields({
  alarms,
  allDay,
  onChange,
  label,
  task,
}: {
  alarms: number[];
  allDay: boolean;
  onChange: (a: number[]) => void;
  /** What names each notification's field; "Notifications" unless the list sits among others of its kind. */
  label?: string;
  /** The list is a task's: "At due time" where an event says "At time of event". */
  task?: boolean;
}) {
  const t = useT();
  const fieldLabel = label ?? t('editor.notifications');
  const fmt = useFormat();
  const describe = (m: number) => (task && m === 0 && !allDay ? t('alarm.atDue') : describeAlarm(m, allDay, t, fmt));
  const presets = allDay ? ALL_DAY_PRESETS : TIMED_PRESETS;

  // Row being edited as number + unit. While it is, values are neither sorted
  // nor de-duplicated, so the row keeps its place (and focus) during typing.
  // Its unit is the one chosen: worked out again from the minutes, "7 days" would
  // turn into "1 week" while "75 days" is being typed.
  const [editing, setEditing] = useState<{ row: number; unit: Unit } | null>(null);
  const custom = editing?.row ?? null;
  const normalize = (list: number[]) => [...new Set(list)].sort((a, b) => a - b);

  const update = (i: number, value: number, typing = false) => {
    const next = [...alarms];
    next[i] = value;
    onChange(typing ? next : normalize(next));
  };

  // The last row takes its remove button, and the focus on it, with it.
  const add = useRef<HTMLButtonElement>(null);
  const removed = useRef(false);
  useEffect(() => {
    if (removed.current && document.activeElement === document.body) add.current?.focus();
    removed.current = false;
  }, [alarms]);

  return (
    <div className="flex flex-col gap-2">
      {alarms.map((m, i) => {
        // One after the start (written by another app) is only listed: "minutes before" cannot say it.
        const isPreset = (presets.includes(m) || m < 0) && custom !== i;
        const shown = split(Math.max(0, m));
        const unit = editing?.row === i ? editing.unit : shown.unit;
        const n = editing?.row === i ? Math.max(0, m) / FACTOR[unit] : shown.n;
        return (
          <div
            key={i}
            className="flex items-center gap-2"
            onBlur={(e) => {
              if (custom !== i || e.currentTarget.contains(e.relatedTarget)) return;
              setEditing(null);
              onChange(normalize(alarms));
            }}
          >
            {isPreset || allDay ? (
              <select className="field" value={m} onChange={(e) => {
                  const v = Number(e.target.value);
                  // "Custom" switches the row to number + unit editing.
                  if (v === -1) {
                    setEditing({ row: i, unit: 'minutes' });
                    update(i, 45, true);
                  } else update(i, v);
                }} aria-label={fieldLabel}>
                {[...new Set([...presets, m])].sort((a, b) => a - b).map((p) => (
                  <option key={p} value={p}>
                    {describe(p)}
                  </option>
                ))}
                {!allDay && <option value={-1}>{t('repeat.custom')}</option>}
              </select>
            ) : (
              <div className="flex flex-1 items-center gap-2">
                <IntField min={0} value={n} autoFocus={custom === i} className="field w-20" onFocus={() => custom !== i && setEditing({ row: i, unit })} onChange={(v) => update(i, v * FACTOR[unit], true)} aria-label={fieldLabel} />
                <select className="field" aria-label={t('alarm.unitLabel')} value={unit} onFocus={() => custom !== i && setEditing({ row: i, unit })} onChange={(e) => {
                  const next = e.target.value as Unit;
                  setEditing({ row: i, unit: next });
                  update(i, n * FACTOR[next], true);
                }}>
                  {(Object.keys(FACTOR) as Unit[]).map((u) => (
                    <option key={u} value={u}>
                      {t(`alarm.unit.${u}`)}
                    </option>
                  ))}
                </select>
                <span className="text-text-weak shrink-0">{t('alarm.before')}</span>
              </div>
            )}
            <button type="button" aria-label={`${t('alarm.remove')}: ${describe(m)}`} title={t('alarm.remove')} className={`text-text-weak hover:bg-bg-weak flex shrink-0 items-center justify-center rounded-lg p-2 disabled:opacity-50 ${TOUCH_MIN}`} onClick={() => {
              setEditing(null);
              removed.current = true;
              onChange(normalize(alarms.filter((_, j) => j !== i)));
            }}>
              <X size={16} />
            </button>
          </div>
        );
      })}
      {/* No more than the reminders go off for; one written by another app stays listed and kept. */}
      {alarms.length >= MAX_ALARMS_PER_ITEM ? (
        <p className="text-text-hint text-xs">{t('editor.notificationsMax', { n: MAX_ALARMS_PER_ITEM })}</p>
      ) : (
        <button
          ref={add}
          type="button"
          className={`text-primary flex w-fit items-center gap-1.5 rounded-lg text-[0.8125rem] font-semibold hover:underline disabled:opacity-50 disabled:hover:no-underline ${TOUCH_MIN_H} ${alarms.length ? 'py-1' : 'h-[var(--field-h)]'}`}
          onClick={() => {
            setEditing(null);
            const next = presets.find((p) => !alarms.includes(p)) ?? 15;
            onChange(normalize([...alarms, next]));
          }}
        >
          <Plus size={16} />
          {t('editor.addNotification')}
        </button>
      )}
    </div>
  );
}

/**
 * Daybook: "Persistent notification" below an item's notifications: they stay
 * until the task is done or the event is dismissed (src/lib/persistent.ts).
 */
export function PersistentToggle({ checked, onChange, task, disabled }: { checked: boolean; onChange: (v: boolean) => void; task?: boolean; disabled?: boolean }) {
  const id = useId();
  const t = useT();
  return (
    <div className="flex items-center justify-between gap-3 pt-1">
      <div className="min-w-0">
        <div id={`${id}-label`} className="text-[0.8125rem] font-medium">
          {t('alarm.persistent')}
        </div>
        <div id={`${id}-hint`} className="text-text-weak text-xs">
          {disabled ? t('alarm.persistent.needAlarm') : task ? t('alarm.persistent.task') : t('alarm.persistent.event')}
        </div>
      </div>
      <Toggle checked={checked} disabled={disabled} onChange={onChange} labelledBy={`${id}-label`} describedBy={`${id}-hint`} />
    </div>
  );
}
