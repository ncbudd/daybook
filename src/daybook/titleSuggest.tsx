// Daybook: title autocomplete for a new event (ENH-4), in the quick-create
// popover and the full editor. Typing a title offers the events of the last
// two years with it (titleIndex.ts); picking one fills in what its most
// recent event had (length, place, calendar, reminders, colour,
// participants, travel time), never the date, and never a field the user
// already changed.
import { useEffect, useMemo, useRef, useState } from 'react';
import { History } from 'lucide-react';
import { t as translate, useT } from '@/i18n';
import { useFormat } from '@/hooks/useFormat';
import type { EventData } from '@/lib/ical/types';
import { calendarsFor, useData } from '@/store/data';
import { announce } from './announce';
import { SuggestionList, useSuggestionKeys, type SuggestionItem } from './Suggestions';
import { autofill, suggestTitles, titleIndex, type TitleSuggestion } from './titleIndex';

export interface TitleSuggest {
  /** Called once the field is first focused: builds the index. */
  onFocus: () => void;
  suggestions: (typed: string) => TitleSuggestion[];
  pick: (s: TitleSuggestion) => void;
}

/**
 * The suggestions of a form, for TitleRow's `suggest`. `apply` receives what
 * a pick changes: fields of the event, and the calendar when that changes.
 * Off (undefined) unless `enabled` (a new event).
 */
export function useTitleAutofill(opts: {
  enabled: boolean;
  data: EventData | null;
  initial: EventData | undefined;
  calendarId: string;
  initialCalendarId: string;
  alarmsTouched: boolean;
  apply: (change: { patch: Partial<EventData>; calendarId?: string }) => void;
}): TitleSuggest | undefined {
  const revision = useData((s) => s.revision);
  const [index, setIndex] = useState<Map<string, TitleSuggestion> | null>(null);
  const [wanted, setWanted] = useState(false);
  const filled = useRef<{ patch: Partial<EventData>; calendarId?: string } | undefined>(undefined);
  const latest = useRef(opts);
  latest.current = opts;
  // Built once the field has been focused, and again after the data changed.
  useEffect(() => {
    if (!wanted || !opts.enabled) return;
    let live = true;
    void titleIndex().then((map) => live && setIndex(map));
    return () => {
      live = false;
    };
  }, [wanted, revision, opts.enabled]);
  if (!opts.enabled) return undefined;
  return {
    onFocus: () => setWanted(true),
    suggestions: (typed) => (index ? suggestTitles(typed, index) : []),
    pick: (s) => {
      const o = latest.current;
      if (!o.data || !o.initial) return;
      const { calendars, accounts } = useData.getState();
      const writable = calendarsFor('VEVENT', calendars)
        .filter((c) => !c.readOnly)
        .map((c) => c.id);
      const change = autofill(s, { current: o.data, initial: o.initial, calendarId: o.calendarId, initialCalendarId: o.initialCalendarId, alarmsTouched: o.alarmsTouched, writable, filled: filled.current });
      if (change.patch.attendees && !o.data.organizer) {
        // As the participants field does: the account of the calendar organises it.
        const account = accounts.find((a) => a.id === calendars.find((c) => c.id === (change.calendarId ?? o.calendarId))?.accountId);
        if (account?.email) change.patch.organizer = { email: account.email, name: account.name };
      }
      filled.current = change;
      o.apply(change);
      announce(translate('suggest.filled', { title: s.title }));
    },
  };
}

/** The title field with its suggestions under it. */
export function SuggestingTitleInput({
  value,
  onChange,
  suggest,
  autoFocus,
  placeholder,
  label,
}: {
  value: string;
  onChange: (title: string) => void;
  suggest: TitleSuggest;
  autoFocus?: boolean;
  placeholder: string;
  label: string;
}) {
  const t = useT();
  const fmt = useFormat();
  const calendars = useData((s) => s.calendars);
  const [open, setOpen] = useState(false);
  const found = useMemo(() => (open ? suggest.suggestions(value) : []), [open, value, suggest]);
  const items: SuggestionItem[] = found.map((s) => {
    const cal = calendars.find((c) => c.id === s.calendarId);
    const hours = Math.floor(s.duration / 60);
    const minutes = s.duration % 60;
    const length = s.allDay ? t('editor.allDay') : [hours ? `${hours} h` : '', minutes ? t('travel.minutes', { n: minutes }) : ''].filter(Boolean).join(' ');
    return {
      key: s.key,
      title: s.title,
      detail: [length, cal?.name, s.location, fmt.date(new Date(s.at), { month: 'short', day: 'numeric', year: 'numeric' })].filter(Boolean).join(' · '),
      icon: <History size={14} />,
    };
  });
  const shown = open && items.length > 0;
  const pick = (key: string) => {
    const s = found.find((x) => x.key === key);
    if (!s) return;
    setOpen(false);
    suggest.pick(s);
  };
  const keys = useSuggestionKeys(items, shown, pick, () => setOpen(false));
  return (
    <div className="relative min-w-0 flex-1">
      <input
        name="title"
        className="field w-full"
        autoFocus={autoFocus}
        value={value}
        autoComplete="off"
        maxLength={255}
        placeholder={placeholder}
        aria-label={label}
        {...keys.inputProps}
        onFocus={suggest.onFocus}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          keys.onKeyDown(e);
        }}
      />
      <SuggestionList items={items} open={shown} onPick={pick} onClose={() => setOpen(false)} listId={keys.listId} active={keys.active} setActive={keys.setActive} footer={t('suggest.fromPast')} />
    </div>
  );
}
