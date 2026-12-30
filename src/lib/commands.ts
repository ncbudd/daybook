// Daybook: the commands of the command palette (ENH-12) and the filter that
// finds them. The list is built when the palette opens, from the state of the
// app then: the views, the calendars (hide / show), settings sections, and a
// "go to" line when what is typed reads as a date.
import type { TFunction, MessageKey } from '@/i18n';
import type { Formatter } from '@/hooks/useFormat';
import { useData } from '@/store/data';
import { useSettings, VIEWS } from '@/store/settings';
import { useUi, type SettingsSection } from '@/store/ui';
import { openNewTask, startNewEvent } from './actions';
import { parseJumpDate } from './dateJump';
import { isNative } from './platform';
import { openQuickAddEvent } from '@/daybook/QuickAddEvent';
import { printCalendar } from '@/daybook/print/print';

export interface Command {
  id: string;
  label: string;
  /** Heading it is listed under. */
  group: string;
  /** More words that find it ("hide" for a calendar, "preferences" for settings). */
  keywords?: string;
  /** Its shortcut, shown at the end of the line. */
  hint?: string;
  /** Colour dot of a calendar. */
  color?: string;
  run: () => void;
}

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/ł/g, 'l');

/** The data attribute of the header's date button: the "go to date" command and the `Shift+G` key click it. */
export const DATE_PICKER_ATTR = 'data-date-picker';

/** Opens the header's date picker with its typing field (a no-op when the header is not on screen). */
export function openDatePicker(): boolean {
  const button = document.querySelector<HTMLElement>(`[${DATE_PICKER_ATTR}]`);
  if (!button) return false;
  button.click();
  return true;
}

/**
 * How well `query` matches a command: 0 for none. Every word of the query has
 * to be found. A word that starts the label counts most, then one that starts
 * a word of it, then one inside it; the other words (keywords, heading) count
 * least.
 */
export function scoreCommand(command: Pick<Command, 'label' | 'keywords' | 'group'>, query: string): number {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const label = fold(command.label);
  const rest = fold(`${command.keywords ?? ''} ${command.group}`);
  let score = 0;
  for (const w of words) {
    if (label.startsWith(w)) score += 6;
    else if (label.includes(` ${w}`) || label.includes(`:${w}`)) score += 4;
    else if (label.includes(w)) score += 2;
    else if (rest.includes(w)) score += 1;
    else return 0;
  }
  return score;
}

/** The commands that match, best first; as listed when the query is empty. */
export function filterCommands<T extends Pick<Command, 'label' | 'keywords' | 'group'>>(commands: readonly T[], query: string): T[] {
  return commands
    .map((c, i) => ({ c, i, s: scoreCommand(c, query) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.c);
}

const SETTINGS_SECTIONS: { id: SettingsSection; key: MessageKey }[] = [
  { id: 'account', key: 'storage.section' },
  { id: 'general', key: 'settings.section.general' },
  { id: 'appearance', key: 'settings.section.appearance' },
  { id: 'calendars', key: 'settings.section.calendars' },
  { id: 'tasks', key: 'settings.section.tasks' },
  { id: 'notifications', key: 'settings.section.notifications' },
  { id: 'import', key: 'settings.section.import' },
  { id: 'shortcuts', key: 'settings.section.shortcuts' },
  { id: 'about', key: 'settings.section.about' },
];

/** The fixed commands, from the state of the app now. */
export function buildCommands(t: TFunction): Command[] {
  const ui = useUi.getState();
  const { customDays, tasksPanelOpen } = useSettings.getState();
  const go = t('palette.group.go');
  const view = t('palette.group.view');
  const calendars = t('palette.group.calendars');
  const create = t('palette.group.create');
  const settings = t('palette.group.settings');
  const out: Command[] = [
    { id: 'go.today', group: go, label: t('nav.today'), hint: 'T', run: () => ui.setDate(new Date()) },
    { id: 'go.date', group: go, label: t('palette.goToDate'), keywords: 'jump go to date calendar', hint: 'Shift G', run: () => void openDatePicker() },
    { id: 'go.previous', group: go, label: t('nav.previous'), keywords: 'back earlier', hint: '←', run: () => ui.step(-1) },
    { id: 'go.next', group: go, label: t('nav.next'), keywords: 'forward later', hint: '→', run: () => ui.step(1) },
  ];
  for (const v of VIEWS) {
    out.push({ id: `view.${v.id}`, group: view, label: t('palette.showView', { view: t(`view.${v.id}`, { n: customDays }) }), keywords: 'switch view', hint: v.key, run: () => ui.setView(v.id) });
  }
  // Android's WebView cannot print, so the command exists on the web only.
  if (!isNative) {
    out.push({ id: 'print', group: view, label: t('nav.print'), keywords: 'paper pdf page', hint: 'Ctrl P', run: printCalendar });
  }
  out.push(
    { id: 'create.event', group: create, label: t('sidebar.newEvent'), keywords: 'add create', hint: 'N', run: () => startNewEvent() },
    { id: 'create.quick', group: create, label: t('palette.quickAdd'), keywords: 'add create one line', hint: 'Q', run: () => openQuickAddEvent() },
    { id: 'create.task', group: create, label: t('sidebar.newTask'), keywords: 'add create todo', hint: 'Shift N', run: () => openNewTask() },
    { id: 'go.search', group: go, label: t('nav.search'), keywords: 'find', hint: '/', run: () => useUi.getState().setSearch(true) },
    { id: 'go.tasks', group: go, label: tasksPanelOpen ? t('palette.hideTasks') : t('palette.showTasks'), keywords: 'tasks panel todo', hint: 'G', run: () => useSettings.getState().update({ tasksPanelOpen: !tasksPanelOpen }) },
  );
  for (const c of useData.getState().calendars) {
    if (!c.components.includes('VEVENT') && !c.components.includes('VTODO')) continue;
    out.push({
      id: `calendar.${c.id}`,
      group: calendars,
      label: t(c.visible ? 'palette.hideCalendar' : 'palette.showCalendar', { name: c.name }),
      keywords: 'calendar visible toggle',
      color: c.color,
      run: () => useData.getState().setCalendarVisible(c.id, !c.visible),
    });
  }
  for (const s of SETTINGS_SECTIONS) {
    out.push({ id: `settings.${s.id}`, group: settings, label: t('palette.openSettings', { section: t(s.key) }), keywords: 'preferences options', hint: s.id === 'general' ? 'S' : undefined, run: () => useUi.getState().openSettings(s.id) });
  }
  out.push({ id: 'help.shortcuts', group: settings, label: t('nav.shortcuts'), keywords: 'keys help', hint: '?', run: () => useUi.getState().setShortcutsOpen(true) });
  return out;
}

/** Lines that depend on what is typed: a date to go to, a search to run. */
export function queryCommands(query: string, t: TFunction, fmt: Formatter, now = new Date()): Command[] {
  const q = query.trim();
  if (!q) return [];
  const out: Command[] = [];
  const date = parseJumpDate(q, now);
  if (date) {
    out.push({ id: 'query.date', group: t('palette.group.go'), label: t('palette.goTo', { date: fmt.date(date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) }), run: () => useUi.getState().goTo(date) });
  }
  if (q.length >= 2) out.push({ id: 'query.search', group: t('palette.group.go'), label: t('palette.searchFor', { q }), run: () => useUi.getState().setSearch(true, q) });
  return out;
}

/** What the palette lists for `query`: a date to go to first, then the commands that match, then the search line. */
export function paletteItems(commands: readonly Command[], query: string, t: TFunction, fmt: Formatter, now = new Date()): Command[] {
  const extra = queryCommands(query, t, fmt, now);
  const date = extra.filter((c) => c.id === 'query.date');
  const search = extra.filter((c) => c.id === 'query.search');
  return [...date, ...filterCommands(commands, query), ...search];
}
