// Daybook: Settings for the birthdays calendar and the weather in the day
// headings. Both are off until chosen.
import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useFormat } from '@/hooks/useFormat';
import { useT } from '@/i18n';
import { changeSettings } from '@/lib/saveFeedback';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { Button } from '@/components/ui/Button';
import { SettingGroup, SettingRow, ToggleRow } from '@/components/ui/Controls';
import { SELECT_INLINE } from '@/components/settings/styles';
import { errorMessage, useUi } from '@/store/ui';
import { setBirthdaysOn, withBirthdays } from './birthdays';
import { contactsAccount, useContacts } from './contacts';
import { findWeatherPlaces, unitFor, weatherRoute, type WeatherPlace } from './weather';

export function DaybookExtras() {
  const t = useT();
  return (
    <SettingGroup title={t('settings.group.extras')}>
      <BirthdaysRow />
      <WeatherRows />
    </SettingGroup>
  );
}

function BirthdaysRow() {
  const t = useT();
  const on = useData((s) => s.calendars.some((c) => c.birthdays));
  const canHave = useData((s) => contactsAccount(s.accounts) !== undefined);
  const contacts = useContacts((s) => s.contacts);
  const loaded = useContacts((s) => s.loaded);
  const count = on && loaded ? withBirthdays(contacts).length : -1;
  // Contacts are read from a Fastmail account only. Without one the option is not offered (an existing calendar can still be switched off).
  if (!on && !canHave) return null;
  return (
    <ToggleRow
      label={t('birthdays.setting')}
      hint={count === 0 ? `${t('birthdays.hint')} ${t('birthdays.none')}` : t('birthdays.hint')}
      checked={on}
      onChange={(v) => {
        void setBirthdaysOn(v)
          .then(() => useUi.getState().toast(t(v ? 'birthdays.added' : 'birthdays.removed'), 'success'))
          .catch((err) => useUi.getState().toast(errorMessage(err), 'error'));
      }}
    />
  );
}

function WeatherRows() {
  const t = useT();
  const fmt = useFormat();
  const enabled = useSettings((s) => s.weatherEnabled);
  const place = useSettings((s) => s.weatherPlace);
  const unit = useSettings((s) => s.weatherUnit);
  const reachable = weatherRoute() !== null;
  return (
    <>
      <ToggleRow
        label={t('weather.setting')}
        hint={reachable ? t('weather.hint') : t('weather.unavailable')}
        checked={enabled && reachable}
        disabled={!reachable}
        onChange={(weatherEnabled) => changeSettings({ weatherEnabled })}
      />
      {enabled && reachable && (
        <>
          <PlaceRow current={place} onPick={(p) => changeSettings({ weatherPlace: p })} />
          <SettingRow inline label={t('weather.unit')} htmlFor="set-weather-unit">
            <select id="set-weather-unit" className={SELECT_INLINE} value={unit} onChange={(e) => changeSettings({ weatherUnit: e.target.value as 'auto' | 'f' | 'c' })}>
              <option value="auto">{`${t('weather.unit.auto')} (${unitFor('auto', fmt.locale) === 'f' ? '°F' : '°C'})`}</option>
              <option value="f">{t('weather.unit.f')}</option>
              <option value="c">{t('weather.unit.c')}</option>
            </select>
          </SettingRow>
        </>
      )}
    </>
  );
}

function PlaceRow({ current, onPick }: { current: WeatherPlace | undefined; onPick: (p: WeatherPlace) => void }) {
  const t = useT();
  const [text, setText] = useState('');
  const [results, setResults] = useState<WeatherPlace[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    abort.current?.abort();
    abort.current = null;
    setBusy(false);
    setResults(null);
    setFailed(false);
  }, [text]);
  useEffect(() => () => abort.current?.abort(), []);
  const find = async () => {
    if (text.trim().length < 2) return;
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setBusy(true);
    setFailed(false);
    try {
      const found = await findWeatherPlaces(text, ctl.signal);
      if (ctl.signal.aborted) return;
      setResults(found);
    } catch {
      if (ctl.signal.aborted) return;
      // The request failed (offline, server down): not the same as "no match".
      setFailed(true);
      setResults([]);
    } finally {
      if (abort.current === ctl) {
        abort.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <SettingRow label={t('weather.place')} htmlFor="set-weather-place" hint={current ? current.name : undefined}>
      <div className="flex w-full flex-col gap-2">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void find();
          }}
        >
          <input id="set-weather-place" className="field min-w-0 flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('weather.placeHint')} autoComplete="off" />
          <Button type="submit" variant="outline" icon={<Search size={14} />} loading={busy} disabled={text.trim().length < 2}>
            {t('weather.find')}
          </Button>
        </form>
        {results && results.length === 0 && (
          <p role="status" className="text-text-weak text-[0.8125rem]">
            {failed ? t('weather.lookupFailed') : t('weather.noMatch')}
          </p>
        )}
        {results && results.length > 0 && (
          <ul className="flex flex-col gap-1" aria-label={t('weather.place')}>
            {results.map((p) => (
              <li key={`${p.lat},${p.lon},${p.name}`}>
                <button
                  type="button"
                  className="hover:bg-bg-weak border-border w-full rounded-lg border px-3 py-2 text-left text-[0.8125rem] pointer-coarse:min-h-11"
                  onClick={() => {
                    onPick(p);
                    setResults(null);
                    setText('');
                  }}
                >
                  {p.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SettingRow>
  );
}
