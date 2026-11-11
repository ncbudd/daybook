// Daybook: the search's filters (ENH-5): events or tasks, a calendar, a
// stretch of time; and the matched words marked in a result.
import { useId } from 'react';
import { useT } from '@/i18n';
import { splitMatch } from '@/lib/fold';
import type { SearchFilters, SearchKind, SearchWhen } from '@/lib/searchIndex';
import type { Calendar } from '@/store/data';

const KINDS: { value: SearchKind; label: 'search.filter.all' | 'search.filter.events' | 'search.filter.tasks' }[] = [
  { value: 'all', label: 'search.filter.all' },
  { value: 'events', label: 'search.filter.events' },
  { value: 'tasks', label: 'search.filter.tasks' },
];

const WHENS: { value: SearchWhen; label: 'search.filter.anyTime' | 'search.filter.upcoming' | 'search.filter.past' | 'search.filter.lastYear' | 'search.filter.custom' }[] = [
  { value: 'any', label: 'search.filter.anyTime' },
  { value: 'upcoming', label: 'search.filter.upcoming' },
  { value: 'past', label: 'search.filter.past' },
  { value: 'year', label: 'search.filter.lastYear' },
  { value: 'custom', label: 'search.filter.custom' },
];

const CHIP = 'h-8 rounded-full border px-3 text-[0.8125rem] font-medium transition-colors pointer-coarse:h-11';
const SMALL_SELECT = 'field h-8 w-auto min-w-0 max-w-[11rem] py-0 text-[0.8125rem] pointer-coarse:h-11 short:shrink-0';

export function SearchFilterBar({ filters, onChange, calendars }: { filters: SearchFilters; onChange: (f: SearchFilters) => void; calendars: readonly Calendar[] }) {
  const t = useT();
  const id = useId();
  const set = (patch: Partial<SearchFilters>) => onChange({ ...filters, ...patch });
  return (
    <div role="group" aria-label={t('search.filters')} className="border-border-weak flex flex-wrap items-center gap-2 border-b px-4 py-2 short:shrink-0 short:flex-nowrap short:overflow-x-auto short:py-1 tiny:hidden">
      <div className="flex gap-1.5 short:shrink-0">
        {KINDS.map((k) => (
          <button
            key={k.value}
            type="button"
            aria-pressed={filters.kind === k.value}
            onClick={() => set({ kind: k.value })}
            className={`${CHIP} ${filters.kind === k.value ? 'bg-primary-weak text-primary border-transparent' : 'border-border text-text-weak hover:bg-bg-weak'}`}
          >
            {t(k.label)}
          </button>
        ))}
      </div>
      <select className={SMALL_SELECT} aria-label={t('search.filter.calendar')} value={filters.calendarId ?? ''} onChange={(e) => set({ calendarId: e.target.value || undefined })}>
        <option value="">{t('search.filter.allCalendars')}</option>
        {calendars.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <select className={SMALL_SELECT} aria-label={t('search.filter.when')} value={filters.when} onChange={(e) => set({ when: e.target.value as SearchWhen })}>
        {WHENS.map((w) => (
          <option key={w.value} value={w.value}>
            {t(w.label)}
          </option>
        ))}
      </select>
      {filters.when === 'custom' && (
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <label htmlFor={`${id}-from`} className="text-text-weak text-[0.8125rem]">
            {t('search.filter.from')}
          </label>
          <input id={`${id}-from`} type="date" className={SMALL_SELECT} value={filters.from ?? ''} onChange={(e) => set({ from: e.target.value })} />
          <label htmlFor={`${id}-to`} className="text-text-weak text-[0.8125rem]">
            {t('search.filter.to')}
          </label>
          <input id={`${id}-to`} type="date" className={SMALL_SELECT} value={filters.to ?? ''} onChange={(e) => set({ to: e.target.value })} />
        </div>
      )}
    </div>
  );
}

/** `text` with the first match of `query` marked (folded: "lodz" marks "Łódź"). */
export function Highlight({ text, query }: { text: string; query: string }) {
  const words = query.split(/\s+/).filter(Boolean);
  // The longest word that matches is the one marked.
  for (const w of [...words].sort((a, b) => b.length - a.length)) {
    const parts = splitMatch(text, w);
    if (!parts) continue;
    return (
      <>
        {parts.before}
        <mark className="bg-primary-weak text-text decoration-primary rounded-sm underline decoration-2 underline-offset-2">{parts.match}</mark>
        {parts.after}
      </>
    );
  }
  return <>{text}</>;
}
