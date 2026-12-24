// Daybook: the event editor's "Travel time" (ENH-9, src/lib/travel.ts): none,
// 15, 30, 45 or 60 minutes, or a number of minutes of one's own.
import { useEffect, useId, useState } from 'react';
import { Car } from 'lucide-react';
import { useT } from '@/i18n';
import { IconRow } from '@/components/ui/Controls';
import { cleanTravel, MAX_TRAVEL_MINUTES, TRAVEL_PRESETS } from '@/lib/travel';

const minutesOf = (typed: string) => cleanTravel(typed === '' ? undefined : Math.min(MAX_TRAVEL_MINUTES, Number(typed)));

export function TravelTimeRow({ value, onChange, allDay }: { value: number | undefined; onChange: (minutes: number | undefined) => void; allDay: boolean }) {
  const t = useT();
  const hintId = useId();
  const preset = value === undefined || (TRAVEL_PRESETS as readonly number[]).includes(value);
  const [chosen, setCustom] = useState(false);
  const custom = chosen || !preset;
  // Kept as typed: an empty or half-typed number is not a travel time yet.
  const [typed, setTyped] = useState(value === undefined ? '' : String(value));
  // Follows a value set from outside (a title suggestion fills it in), not one the typed text already means.
  useEffect(() => {
    setTyped((cur) => (minutesOf(cur) === value ? cur : value === undefined ? '' : String(value)));
  }, [value]);
  // An all-day event has no start to leave for.
  if (allDay) return null;
  const selected = custom ? 'custom' : value === undefined ? '' : String(value);
  return (
    <IconRow icon={<Car size={18} />} label={t('travel.label')}>
      <div className="flex flex-wrap gap-2">
        <select
          className="field w-auto min-w-0 flex-1 sm:flex-none"
          value={selected}
          aria-label={t('travel.label')}
          aria-describedby={value ? hintId : undefined}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'custom') {
              setCustom(true);
              setTyped(value === undefined ? '' : String(value));
              return;
            }
            setCustom(false);
            onChange(v === '' ? undefined : Number(v));
          }}
        >
          <option value="">{t('travel.none')}</option>
          {TRAVEL_PRESETS.map((m) => (
            <option key={m} value={m}>
              {t('travel.minutes', { n: m })}
            </option>
          ))}
          <option value="custom">{t('travel.custom')}</option>
        </select>
        {custom && (
          <input
            className="field w-28"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_TRAVEL_MINUTES}
            step={1}
            value={typed}
            aria-label={t('travel.customLabel')}
            onChange={(e) => {
              setCustom(true);
              setTyped(e.target.value);
              onChange(minutesOf(e.target.value));
            }}
            onBlur={() => setTyped(value === undefined ? '' : String(value))}
          />
        )}
      </div>
      {value !== undefined && (
        <p id={hintId} className="text-text-hint mt-1 text-xs">
          {t('travel.hint')}
        </p>
      )}
    </IconRow>
  );
}
