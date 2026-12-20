// Daybook: the dialogs of the event tools (src/daybook/eventActions.ts):
// "Move to calendar" and "New from template".
import { useRef, useState } from 'react';
import { Bell, Car, MapPin, Repeat, Users } from 'lucide-react';
import { useT } from '@/i18n';
import { useFormat } from '@/hooks/useFormat';
import { describeRule } from '@/lib/describe';
import { normalizeItemColor, eventColor } from '@/lib/color';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { moveTargets, moveToCalendar, newFromTemplate, useEventTools, dayForNew } from './eventActions';
import { ruleFor, templateStart, templatesOf, type EventTemplate } from './templates';

export function EventToolDialogs() {
  const moveTarget = useEventTools((s) => s.moveTarget);
  const picker = useEventTools((s) => s.templatePicker);
  return (
    <>
      {moveTarget && <MoveToCalendarDialog key={moveTarget.key} />}
      {picker && <TemplatePickerDialog />}
    </>
  );
}

const ROW = 'hover:bg-bg-weak focus-visible:bg-bg-weak flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left pointer-coarse:min-h-11';

function MoveToCalendarDialog() {
  const t = useT();
  const occ = useEventTools((s) => s.moveTarget)!;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const close = () => useEventTools.setState({ moveTarget: null });
  // Read once: the list does not change under the open dialog.
  const [targets] = useState(() => moveTargets(occ));
  const choose = async (id: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const ok = await moveToCalendar(occ, id);
      if (ok) close();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={close} title={t('event.moveToCalendarTitle')} size="sm">
      {occ.isRecurring && <p className="text-text-weak mb-2 text-[0.8125rem]">{t('event.moveSeriesNote')}</p>}
      <ul className="flex flex-col gap-0.5 pb-2" aria-label={t('event.moveToCalendarTitle')}>
        {targets.map((c) => (
          <li key={c.id}>
            <button type="button" className={ROW} disabled={busy} onClick={() => void choose(c.id)}>
              <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: normalizeItemColor(c.color) }} aria-hidden />
              <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

/** What a template holds, in a line: its time and length, how it repeats, its place. */
export function TemplateSummary({ tpl }: { tpl: EventTemplate }) {
  const t = useT();
  const fmt = useFormat();
  const day = templateStart(tpl, new Date());
  const rule = ruleFor(tpl.rrule, day);
  const hours = Math.floor(tpl.duration / 60);
  const minutes = tpl.duration % 60;
  const length = tpl.allDay ? t('editor.allDay') : `${fmt.time(day)} · ${hours ? `${hours} h ` : ''}${minutes ? t('travel.minutes', { n: minutes }) : ''}`.trim();
  return (
    <span className="text-text-weak flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[0.8125rem]">
      <span>{length}</span>
      {rule && (
        <span className="flex items-center gap-1">
          <Repeat size={12} aria-hidden />
          {describeRule(rule, t, fmt)}
        </span>
      )}
      {tpl.location && (
        <span className="flex min-w-0 items-center gap-1">
          <MapPin size={12} aria-hidden />
          <span className="truncate">{tpl.location}</span>
        </span>
      )}
      {tpl.alarms.length > 0 && <Bell size={12} aria-label={t('editor.notifications')} />}
      {tpl.attendees.length > 0 && <Users size={12} aria-label={t('editor.participants')} />}
      {tpl.travel && <Car size={12} aria-label={t('travel.label')} />}
    </span>
  );
}

function TemplatePickerDialog() {
  const t = useT();
  const stored = useSettings((s) => s.eventTemplates);
  const calendars = useData((s) => s.calendars);
  const templates = templatesOf(stored);
  const close = () => useEventTools.setState({ templatePicker: false });
  const day = dayForNew();
  return (
    <Modal open onClose={close} title={t('template.pickTitle')} size="sm" footer={<Button onClick={close}>{t('editor.cancel')}</Button>}>
      {templates.length === 0 ? (
        <p className="text-text-weak py-4 text-center text-[0.875rem]">{t('template.none')}</p>
      ) : (
        <ul className="flex flex-col gap-0.5 pb-2" aria-label={t('template.pickTitle')}>
          {templates.map((tpl) => {
            const cal = calendars.find((c) => c.id === tpl.calendarId);
            return (
              <li key={tpl.id}>
                <button type="button" className={`${ROW} items-start`} onClick={() => newFromTemplate(tpl, day)}>
                  <span className="mt-1.5 h-3 w-3 shrink-0 rounded-full" style={{ background: eventColor(tpl.color, cal?.color) }} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{tpl.name}</span>
                    <TemplateSummary tpl={tpl} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
