// Daybook (Android): Settings → Account & storage, "Show in the phone's calendar".
import { useCallback, useEffect, useState } from 'react';
import { CarFront, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Toggle } from '@/components/ui/Controls';
import { GroupHeading } from '@/components/account/shared';
import { useSettings } from '@/store/settings';
import { useFormat } from '@/hooks/useFormat';
import { useUi } from '@/store/ui';
import { disablePhoneCalendar, enablePhoneCalendar, PhoneCalendar, phoneCalendarAvailable, type PhoneCalendarStatus } from './phoneCalendar';


export function PhoneCalendarSettings() {
  if (!phoneCalendarAvailable) return null;
  return <PhoneCalendarCard />;
}

function PhoneCalendarCard() {
  const on = useSettings((s) => s.phoneCalendar);
  const fmt = useFormat();
  const when = (ms: number) => (ms ? `${fmt.date(new Date(ms), { dateStyle: 'medium' })}, ${fmt.time(new Date(ms))}` : 'not yet');
  const [status, setStatus] = useState<PhoneCalendarStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => void PhoneCalendar.getStatus().then(setStatus).catch(() => {}), []);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [refresh]);

  const toggle = async (next: boolean) => {
    setBusy(true);
    try {
      if (next) {
        const granted = await enablePhoneCalendar();
        if (!granted) useUi.getState().toast('Daybook needs the Calendar permission for this. Allow it in Android settings → Apps → Daybook → Permissions.', 'error');
      } else {
        await disablePhoneCalendar();
      }
    } catch (err) {
      useUi.getState().toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const id = 'phone-calendar-toggle';
  return (
    <section aria-labelledby="phone-calendar-heading">
      <GroupHeading id="phone-calendar-heading">Phone calendar and Android Auto</GroupHeading>
      <div className="border-border-weak rounded-2xl border p-4 sm:px-5">
        <div className="flex items-start gap-3">
          <CarFront size={20} className="text-text-weak mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <label htmlFor={id} className="font-medium">
              Show in the phone’s calendar
            </label>
            <p className="text-text-weak text-[0.8125rem]">
              A read-only copy of your calendars, from 30 days back to a year ahead, so Android Auto can list them and navigate to their addresses. It updates every 30 minutes and after you change something. Reminders still come from Daybook.
            </p>
          </div>
          <Toggle id={id} checked={on} disabled={busy} onChange={(v) => void toggle(v)} label="Show in the phone’s calendar" />
        </div>
        {on && status && (
          <div className="text-text-weak mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem]">
            <span>
              {status.permission ? `${status.events} events copied · last ${when(status.lastRun)}` : 'Calendar permission is off'}
            </span>
            <Button size="sm" variant="ghost" icon={<RefreshCw size={14} />} onClick={() => void PhoneCalendar.syncNow().then(() => setTimeout(refresh, 4000))}>
              Copy now
            </Button>
            {status.lastError && <span className="text-danger w-full whitespace-pre-line">{status.lastError}</span>}
          </div>
        )}
      </div>
    </section>
  );
}
