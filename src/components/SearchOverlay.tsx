import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, X, MapPin, CalendarClock, CalendarDays, Repeat } from 'lucide-react';
import { useUi } from '@/store/ui';
import { onAccountRemoved, useData } from '@/store/data';
import { useT } from '@/i18n';
import { useFormat } from '@/hooks/useFormat';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';
import { useCalendarMap, useSelfEmails, useTasks } from '@/hooks/useCalendarData';
import { openEditTask } from '@/lib/actions';
import { eventColor, normalizeItemColor } from '@/lib/color';
import { shownTitle } from '@/lib/hidden';
import { fold } from '@/lib/fold';
import { knownFoldedTags } from '@/daybook/tags';
// Daybook: the whole history, filters, the match marked (ENH-5).
import { clearSearchCache, NO_FILTERS, parseQuery, searchable, searchEvents, searchTasks, type SearchFilters } from '@/lib/searchIndex';
import { Highlight, SearchFilterBar } from './SearchFilterBar';

// The folded texts hold every item's words: an account removed takes its own along.
onAccountRemoved(() => clearSearchCache());

export function SearchOverlay() {
  const open = useUi((s) => s.searchOpen);
  if (!open) return null;
  return <SearchPanel />;
}

/** Whether `el`, or something between it and `root`, is not displayed. */
function isHidden(el: HTMLElement, root: HTMLElement | null): boolean {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return true;
    if (node === root) break;
  }
  return false;
}

/**
 * Makes the page behind the overlay inert (pointer, keyboard, assistive
 * technology): `aria-modal` alone is not enforced. Only what was not inert
 * already, and not painted above the dialogs (toasts), and only until the
 * overlay goes.
 */
function inertBehind(dialog: HTMLElement): () => void {
  const made: HTMLElement[] = [];
  for (const child of document.body.children) {
    if (!(child instanceof HTMLElement) || child.contains(dialog) || child.hasAttribute('inert') || Number(getComputedStyle(child).zIndex) > 50) continue;
    child.setAttribute('inert', '');
    made.push(child);
  }
  return () => made.forEach((el) => el.removeAttribute('inert'));
}

/**
 * Where a chosen event is shown on the page now, scrolled into view: its details open beside it.
 * Undefined when the view shows it nowhere (behind "+3 more", say). The days beside the page do not count.
 */
function chipAnchor(key: string): { x: number; y: number; width: number; height: number } | undefined {
  // The month names its chips by data-keymove.
  const chip = [...document.querySelectorAll<HTMLElement>('main [data-occ], main [data-keymove]')].find((el) => (el.dataset.occ ?? el.dataset.keymove) === key && !el.closest('[inert]'));
  if (!chip) return undefined;
  chip.scrollIntoView?.({ block: 'center' });
  const { x, y, width, height } = chip.getBoundingClientRect();
  return width && height ? { x, y, width, height } : undefined;
}

function SearchPanel() {
  const t = useT();
  const fmt = useFormat();
  const query = useUi((s) => s.searchQuery);
  const setSearch = useUi((s) => s.setSearch);
  const calendars = useData((s) => s.calendars);
  const objects = useData((s) => s.objects);
  // The views' addresses, so that search and the views share the read of each event.
  const self = useSelfEmails();
  const calendarMap = useCalendarMap();
  // The hidden lists too: one of them can be chosen, as a hidden calendar can.
  const tasks = useTasks({ includeHidden: true });
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const listId = useId();
  const optionId = (i: number) => `${listId}-${i}`;
  // Typing stays instant: the search catches up when the keystrokes pause.
  const deferredQuery = useDeferredValue(query);
  const close = () => setSearch(false);
  const visible = useVisibleHeight();

  // Taken while rendering, once: a strict-mode double run of the effect would otherwise find the input itself focused.
  const openerRef = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);
  useEffect(() => {
    const opener = openerRef.current;
    const release = dialogRef.current ? inertBehind(dialogRef.current) : () => {};
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) close();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // Before the focus goes back: an inert element cannot take it.
      release();
      // The focus goes back to where it was (not to the page's body).
      if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body || dialogRef.current?.contains(document.activeElement))) opener.focus({ preventScroll: true });
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Daybook: every year loaded, within the filters (src/lib/searchIndex.ts).
  const [filters, setFilters] = useState<SearchFilters>(NO_FILTERS);
  const parsed = useMemo(() => parseQuery(deferredQuery, calendars), [deferredQuery, calendars]);
  const results = useMemo(() => {
    const now = new Date();
    let knownTags: Set<string> | undefined;
    if (parsed.tags?.length) {
      knownTags = knownFoldedTags(objects);
      for (const task of tasks) for (const tag of task.categories) knownTags.add(fold(tag.trim()));
    }
    const found = searchEvents({ calendars, objects, self, now, query: parsed, filters, knownTags });
    return { events: found.events, more: found.more, tasks: searchTasks(tasks, calendars, parsed, filters, now, undefined, knownTags) };
  }, [parsed, filters, calendars, objects, tasks, self]);

  const flat = [...results.events.map((e) => ({ kind: 'event' as const, e })), ...results.tasks.map((task) => ({ kind: 'task' as const, task }))];
  // The cursor stays on a result when a sync or a filter leaves fewer of them.
  const current = Math.max(0, Math.min(active, flat.length - 1));

  // The highlighted result stays in view as the arrows move it.
  useEffect(() => {
    document.getElementById(optionId(current))?.scrollIntoView?.({ block: 'nearest' });
  }, [current, results]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (i: number, viaKeyboard = false) => {
    const item = flat[i];
    if (!item) return;
    const ui = useUi.getState();
    close();
    if (item.kind === 'task') {
      openEditTask(item.task);
      return;
    }
    ui.goTo(item.e.start, ui.view === 'year' || ui.view === 'agenda' ? 'week' : ui.view);
    setTimeout(() => {
      ui.openPopover({ occurrence: item.e, anchor: chipAnchor(item.e.key) ?? { x: window.innerWidth / 2 - 190, y: 120, width: 0, height: 0 }, viaKeyboard });
    }, 50);
  };

  /** Enter was pressed before the search had caught up with the typing: what is listed then answers fewer letters. */
  const enterWaits = useRef(false);
  useEffect(() => {
    if (query !== deferredQuery || !enterWaits.current) return;
    enterWaits.current = false;
    choose(current, true);
  }, [query, deferredQuery]); // eslint-disable-line react-hooks/exhaustive-deps

  return createPortal(
    // The height is the visible part of the page, so that the results keep the room an on-screen keyboard leaves.
    <div className="animate-fade fixed inset-0 z-50 flex items-start justify-center p-3 pt-[8vh] short:py-0! short:pr-[var(--safe-right)]! short:pl-[var(--safe-left)]! short:pt-[var(--safe-top)]!" style={{ background: 'var(--backdrop)', height: visible }} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={dialogRef}
        className="animate-pop bg-bg-elevated text-text shadow-elevated flex max-h-[80vh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl short:max-h-full! short:rounded-none"
        role="dialog"
        aria-modal="true"
        aria-label={t('nav.search')}
        onKeyDown={(e) => {
          // Tab stays between the field and the close button; the results are reached with the arrows.
          if (e.key !== 'Tab') return;
          // Not the controls that are hidden (the filter bar on a tiny screen): focusing those does nothing.
          const stops = [...(dialogRef.current?.querySelectorAll<HTMLElement>('input, select, button:not([role="option"])') ?? [])].filter((el) => !isHidden(el, dialogRef.current));
          if (!stops.length) return;
          const at = stops.indexOf(document.activeElement as HTMLElement);
          const next = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : at === stops.length - 1 ? 0 : at + 1;
          e.preventDefault();
          stops[next].focus();
        }}
      >
        <div className="border-border-weak flex items-center gap-3 border-b px-4 tiny:border-b-0">
          <Search size={20} className="text-text-weak shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              enterWaits.current = false;
              setSearch(true, e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive(Math.min(flat.length - 1, current + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive(Math.max(0, current - 1));
              } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                if (query === deferredQuery) choose(current, true);
                else enterWaits.current = true;
              }
            }}
            placeholder={t('search.placeholder')}
            aria-label={t('search.placeholder')}
            role="combobox"
            aria-expanded={flat.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={flat.length > 0 ? optionId(current) : undefined}
            className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none tiny:h-10"
          />
          <button type="button" aria-label={t('search.close')} className="text-text-weak hover:bg-bg-weak flex items-center justify-center rounded-lg p-1.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11 tiny:min-h-8! tiny:min-w-8! tiny:p-1" onClick={close}>
            <X size={18} />
          </button>
        </div>
        <SearchFilterBar
          filters={filters}
          calendars={calendars.filter((c) => c.components.includes('VEVENT') || c.components.includes('VTODO'))}
          onChange={(f) => {
            setFilters(f);
            setActive(0);
          }}
        />
        <div id={listId} role="listbox" aria-label={t('nav.search')} className="min-h-0 flex-1 overflow-y-auto p-2 tiny:p-0.5">
          {!searchable(parsed, filters) ? (
            <p className="text-text-weak px-3 py-6 text-center text-[0.8125rem] tiny:hidden">{t('search.hint')}</p>
          ) : flat.length === 0 ? (
            <p className="text-text-weak px-3 py-6 text-center">{query.trim() ? t('search.noResults', { q: query }) : t('search.nothing')}</p>
          ) : (
            <>
              {results.events.length > 0 && (
                <h3 role="presentation" className="text-text-weak px-3 pt-2 pb-1 text-xs font-semibold tracking-wide uppercase tiny:hidden">
                  {t('search.events')}
                </h3>
              )}
              {results.events.map((e, i) => {
                const color = eventColor(e.color, calendarMap.get(e.calendarId)?.color);
                return (
                  <button
                    key={e.key}
                    id={optionId(i)}
                    type="button"
                    role="option"
                    aria-selected={current === i}
                    tabIndex={-1}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => choose(i)}
                    className={`flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left tiny:py-1 ${current === i ? 'bg-bg-weak' : ''}`}
                  >
                    <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />
                    <span className="min-w-0 flex-1">
                      {/* Daybook: the words found are marked; a hidden event's name is not shown, so nothing is. */}
                      <span className="block truncate font-semibold">{e.hidden ? shownTitle(e, t) : <Highlight text={e.title || t('grid.noTitle')} query={parsed.text} />}</span>
                      <span className="text-text-weak flex flex-wrap gap-x-3 text-[0.8125rem] tiny:hidden">
                        <span>
                          {fmt.date(e.start, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}
                          {!e.allDay && `, ${fmt.time(e.start)}`}
                        </span>
                        {/* Daybook: the calendar it is in. */}
                        <span className="flex min-w-0 items-center gap-1">
                          <CalendarDays size={12} aria-hidden />
                          <span className="truncate">{calendarMap.get(e.calendarId)?.name}</span>
                        </span>
                        {e.isRecurring && (
                          <span className="flex items-center gap-1">
                            <Repeat size={12} aria-hidden />
                            {t('search.repeats')}
                          </span>
                        )}
                        {!e.hidden && e.location && (
                          <span className="flex min-w-0 items-center gap-1">
                            <MapPin size={12} />
                            <span className="truncate">
                              <Highlight text={e.location} query={parsed.text} />
                            </span>
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                );
              })}
              {results.tasks.length > 0 && (
                <h3 role="presentation" className="text-text-weak px-3 pt-3 pb-1 text-xs font-semibold tracking-wide uppercase tiny:hidden">
                  {t('search.tasks')}
                </h3>
              )}
              {results.tasks.map((task, j) => {
                const i = results.events.length + j;
                return (
                  <button
                    key={task.objectUrl}
                    id={optionId(i)}
                    type="button"
                    role="option"
                    aria-selected={current === i}
                    tabIndex={-1}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => choose(i)}
                    className={`flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left tiny:py-1 ${current === i ? 'bg-bg-weak' : ''}`}
                  >
                    <span className="mt-1 h-3.5 w-3.5 shrink-0 rounded-full border-2" style={{ borderColor: normalizeItemColor(calendarMap.get(task.calendarId)?.color) }} />
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate font-semibold ${task.completed ? 'text-text-hint line-through' : ''}`}>
                        <Highlight text={task.title} query={parsed.text} />
                      </span>
                      <span className="text-text-weak flex flex-wrap items-center gap-x-3 text-[0.8125rem]">
                        {task.due && (
                          <span className="flex items-center gap-1">
                            <CalendarClock size={12} />
                            {fmt.date(task.due, { day: 'numeric', month: 'short', year: 'numeric' })}
                          </span>
                        )}
                        {/* Daybook: the list it is in. */}
                        <span className="truncate">{calendarMap.get(task.calendarId)?.name}</span>
                      </span>
                    </span>
                  </button>
                );
              })}
              {results.more && <p className="text-text-weak px-3 pt-3 text-xs tiny:hidden">{t('search.more', { n: results.events.length })}</p>}
              <p className="text-text-hint px-3 pt-3 pb-1 text-xs tiny:hidden">{t('search.range')}</p>
              <p className="text-text-hint keys:block hidden px-3 pb-1 text-xs tiny:hidden!">{t('search.tokens')}</p>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
