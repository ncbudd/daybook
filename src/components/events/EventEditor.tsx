import { useEffect, useMemo, useRef, useState } from 'react';
import { Repeat, Bell, Eye, Globe, Link2, Tag } from 'lucide-react';
import { useUi, type EventEditorState } from '@/store/ui';
import { calendarsFor, canDeleteItems, useData } from '@/store/data';
import { useT, type TFunction } from '@/i18n';
import { useFormat, type Formatter } from '@/hooks/useFormat';
import { deleteOccurrence, saveEvent } from '@/lib/actions';
import { defaultAlarmsFor, sameAlarms } from '@/lib/calendarAlarms';
import { isRangeInvalid } from '@/lib/eventTimes';
import { localTimezone } from '@/lib/ical/timezone';
import { presetRule } from '@/lib/ical/recurrence';
import { withScheme } from '@/lib/externalLink';
import type { EventData, EventStatus } from '@/lib/ical/types';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { IconRow as Row } from '@/components/ui/Controls';
import { TagField } from '@/components/ui/TagField';
import { CalendarRow, DateTimeRow, DescriptionRow, LocationRow, MilestoneRow, ParticipantsRow, TitleRow } from './EventFields';
import { RecurrenceFields } from './RecurrenceFields';
import { TravelTimeRow } from './TravelTimeRow';
import { useTitleAutofill } from '@/daybook/titleSuggest';
import { AlarmFields, PersistentToggle } from './AlarmFields';
import { useDiscardGuard } from '@/components/ui/discardGuard';

export function EventEditor() {
  const state = useUi((s) => s.eventEditor);
  if (!state) return null;
  return <EditorForm key={state.occurrence?.key ?? state.data.uid} state={state} />;
}

function allTimezones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone');
  } catch {
    return [localTimezone(), 'UTC'];
  }
}

/** When the event is on the clock of its zone; nothing where that clock shows what the form does. */
function timeInZone(data: EventData, fmt: Formatter, t: TFunction): string {
  try {
    const show = (d: Date, zone?: string) => d.toLocaleString('en-US', { ...(zone ? { timeZone: zone } : {}), weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: fmt.hour12 });
    if (show(data.start, data.timezone) === show(data.start) && show(data.end, data.timezone) === show(data.end)) return '';
    return t('editor.timezoneHint', { zone: data.timezone.split('/').pop()!.replace(/_/g, ' '), time: `${show(data.start, data.timezone)} – ${show(data.end, data.timezone)}` });
  } catch {
    return ''; // a zone only the event itself defines
  }
}

/** The full event form: the quick-create rows plus everything else an event can carry. */
function EditorForm({ state }: { state: EventEditorState }) {
  const t = useT();
  const fmt = useFormat();
  const close = () => useUi.getState().openEventEditor(null);
  const calendars = useData((s) => s.calendars);
  const writable = useMemo(() => calendarsFor('VEVENT', calendars).filter((c) => !c.readOnly || c.id === state.calendarId), [calendars, state.calendarId]);
  const first = state.draft ?? state;
  const [data, setData] = useState<EventData>(first.data);
  const [calendarId, setCalendarId] = useState(first.calendarId);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  // Bumped when a birth date makes the event yearly: the repeat control then starts again from the rule.
  const [repeatSet, setRepeatSet] = useState(0);
  const [showTz, setShowTz] = useState(!first.data.allDay && first.data.timezone !== localTimezone() && first.data.timezone !== 'floating');
  const [tagDraft, setTagDraft] = useState(false);
  const flushTagsRef = useRef<(() => void) | null>(null);
  const dataRef = useRef(data);
  const timezones = useMemo(allTimezones, []);
  const calendar = calendars.find((c) => c.id === calendarId);

  // A new event's notifications are its calendar's defaults (lib/calendarAlarms.ts)
  // until they are changed here: while untouched, they follow the calendar
  // chosen and the kind of event (timed or all-day). Changed ones stay, and an
  // existing event's are never touched. A draft that comes with others than
  // the defaults counts as changed.
  const [alarmsTouched, setAlarmsTouched] = useState(() => state.mode !== 'create' || !sameAlarms(first.data.alarms, defaultAlarmsFor(first.calendarId, first.data.allDay)));
  const updateData = (fn: (d: EventData) => EventData) => {
    const next = fn(dataRef.current);
    dataRef.current = next;
    setData(next);
  };
  const set = (patch: Partial<EventData>) =>
    updateData((d) => {
      const allDayChanged = patch.allDay !== undefined && patch.allDay !== d.allDay;
      return { ...d, ...patch, ...(allDayChanged && !alarmsTouched ? { alarms: defaultAlarmsFor(calendarId, patch.allDay!) } : {}) };
    });
  const chooseCalendar = (id: string) => {
    setCalendarId(id);
    if (!alarmsTouched) updateData((d) => ({ ...d, alarms: defaultAlarmsFor(id, d.allDay) }));
  };
  // Daybook: a new event's title suggests past ones and fills in what they had (src/daybook/titleSuggest.tsx).
  const titleSuggest = useTitleAutofill({
    enabled: state.mode === 'create',
    data,
    initial: state.data,
    calendarId,
    initialCalendarId: state.calendarId,
    alarmsTouched,
    apply: ({ patch, calendarId: id }) => {
      if (id) setCalendarId(id);
      if (patch.alarms) setAlarmsTouched(true);
      updateData((d) => ({ ...d, ...patch }));
    },
  });
  const invalid = isRangeInvalid(data);
  // The fields show the device's own time whatever the zone: said, with the time in that zone, where the two differ.
  const elsewhere = !data.allDay && !invalid && data.timezone !== 'floating' ? timeInZone(data, fmt, t) : '';
  // Daybook: closing with changes asks first, and so does a form opened again after its save was refused.
  const dirty = !!state.typed || !!state.draft || JSON.stringify(data) !== JSON.stringify(state.data) || calendarId !== state.calendarId || tagDraft;
  const requestClose = useDiscardGuard(dirty, close);

  const submit = async () => {
    // Enter and Ctrl+Enter bypass the disabled button; a prompt may be open.
    if (invalid || calendar?.readOnly || savingRef.current || useUi.getState().scopePrompt || useUi.getState().confirmPrompt) return;
    // Commit any half-typed tag before reading the latest form data.
    flushTagsRef.current?.();
    savingRef.current = true;
    setSaving(true);
    try {
      // A link typed here gets the https:// left out of it; one the event had stays as it was written.
      const { url } = dataRef.current;
      const link = url && url !== state.data.url ? withScheme(url) : url;
      await saveEvent(state, link === url ? dataRef.current : { ...dataRef.current, url: link }, calendarId, close);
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

  return (
    <Modal
      open
      onClose={() => void requestClose()}
      size="lg"
      fullscreenOnMobile
      initialFocus="input[name=title]"
      title={state.mode === 'create' ? t('editor.create') : t('editor.editTitle')}
      footer={
        <>
          {state.mode === 'edit' && state.occurrence && canDeleteItems(calendars.find((c) => c.id === state.occurrence!.calendarId)) && (
            <Button
              variant="ghost"
              className="text-danger mr-auto"
              onClick={async () => {
                if (await deleteOccurrence(state.occurrence!)) close();
              }}
            >
              {t('editor.delete')}
            </Button>
          )}
          {calendar?.readOnly && <span className="text-text-weak mr-auto text-xs">{t('event.readOnly')}</span>}
          <Button onClick={() => void requestClose()}>{t('editor.cancel')}</Button>
          <Button variant="primary" onClick={() => void submit()} loading={saving} disabled={invalid || calendar?.readOnly}>
            {t('editor.save')}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="flex flex-col gap-4 pb-2"
      >
        <TitleRow data={data} set={set} suggest={titleSuggest} />

        <DateTimeRow data={data} set={set}>
          {!data.allDay && !showTz && (
            <button type="button" className="text-text-weak hover:text-text flex min-w-0 items-center gap-1.5 text-[0.8125rem]" onClick={() => setShowTz(true)}>
              <Globe size={14} className="shrink-0" />
              <span className="truncate">{(data.timezone === 'floating' ? localTimezone() : data.timezone).replace(/_/g, ' ')}</span>
            </button>
          )}
        </DateTimeRow>
        {!data.allDay && showTz && (
          <Row icon={<Globe size={18} />} label={t('editor.timezone')}>
            <select className="field" value={data.timezone} onChange={(e) => set({ timezone: e.target.value })} aria-label={t('editor.timezone')}>
              {[...new Set([data.timezone, localTimezone(), ...timezones])].map((tz) => (
                <option key={tz} value={tz}>
                  {tz.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
            {elsewhere && <p className="text-text-weak mt-1.5 text-xs">{elsewhere}</p>}
          </Row>
        )}

        <MilestoneRow
          data={data}
          set={set}
          repeats={!!data.rrule || !!data.ruleAsWritten}
          repeatYearly={() => {
            set({ rrule: presetRule('yearly', data.start) });
            setRepeatSet((n) => n + 1);
          }}
        />

        <Row icon={<Repeat size={18} />} label={t('editor.repeat')}>
          <RecurrenceFields
            key={repeatSet}
            rule={data.rrule}
            asWritten={data.ruleAsWritten}
            start={data.start}
            onChange={(rrule, ruleAsWritten) => set({ rrule, ruleAsWritten })}
            initialCustom={!repeatSet && state.customRepeat}
            follow={state.mode === 'edit' && !repeatSet}
            timezone={data.allDay ? 'floating' : data.timezone}
          />
        </Row>

        <CalendarRow data={data} set={set} calendars={writable} calendarId={calendarId} onCalendar={chooseCalendar} />
        {state.occurrence?.isRecurring && calendarId !== state.calendarId && (
          <p role="status" className="text-text-weak -mt-2 pl-[2.625rem] text-xs">
            {t('editor.wholeSeriesMoves', { calendar: calendar?.name ?? '' })}
          </p>
        )}
        <ParticipantsRow data={data} set={set} calendarId={calendarId} hint />
        <LocationRow data={data} set={set} />
        {/* Daybook: travel time and its "Leave now" reminder (src/lib/travel.ts). */}
        <TravelTimeRow value={data.travel} allDay={data.allDay} onChange={(travel) => set({ travel })} />

        <Row icon={<Bell size={18} />} label={t('editor.notifications')}>
          <AlarmFields
            alarms={data.alarms}
            allDay={data.allDay}
            onChange={(alarms) => {
              setAlarmsTouched(true);
              set({ alarms });
            }}
          />
          <PersistentToggle checked={!!data.persistent} disabled={data.alarms.length === 0 && !data.persistent} onChange={(persistent) => set({ persistent })} />
        </Row>

        <DescriptionRow data={data} set={set} rows={3} />

        <Row icon={<Eye size={18} />} label={t('editor.showAs')}>
          <div className="flex flex-wrap gap-2">
            <select className="field w-auto" value={data.busy ? 'busy' : 'free'} onChange={(e) => set({ busy: e.target.value === 'busy' })} aria-label={t('editor.showAs')}>
              <option value="busy">{t('event.busy')}</option>
              <option value="free">{t('event.free')}</option>
            </select>
            <select
              className="field w-auto"
              value={data.status ?? ''}
              onChange={(e) => set({ status: (e.target.value || undefined) as EventStatus | undefined })}
              aria-label={t('editor.status')}
            >
              <option value="">{t('editor.status')}: —</option>
              <option value="CONFIRMED">{t('event.confirmed')}</option>
              <option value="TENTATIVE">{t('event.tentative')}</option>
              <option value="CANCELLED">{t('event.cancelled')}</option>
            </select>
          </div>
        </Row>

        <Row icon={<Link2 size={18} />} label={t('editor.url')}>
          <input className="field" type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={data.url ?? ''} onChange={(e) => set({ url: e.target.value || undefined })} placeholder="https://" aria-label={t('editor.url')} />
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
        <button type="submit" hidden />
      </form>
      {/* Only with a keyboard, which is what it is about. */}
      <p className="text-text-hint keys:block hidden pb-2 text-right text-[0.6875rem]">{t('editor.saveHint')}</p>
    </Modal>
  );
}
