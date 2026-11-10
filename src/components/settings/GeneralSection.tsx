import { useId, useMemo } from 'react';
import { MAX_CUSTOM_DAYS, MIN_CUSTOM_DAYS, useSettings, VIEWS, type ViewType } from '@/store/settings';
import { LANGS, LANGUAGE_NAMES, languageChoice, useT, type Lang } from '@/i18n';
import { useFormat } from '@/hooks/useFormat';
import { describeAlarm } from '@/lib/describe';
import { localTimezone } from '@/lib/ical/timezone';
import { changeSettings, resetSettings } from '@/lib/saveFeedback';
import { Button } from '@/components/ui/Button';
import { SegmentedControl, SettingGroup, SettingRow, ToggleRow } from '@/components/ui/Controls';
import { SELECT, SELECT_INLINE } from './styles';
import { TemplatesGroup } from './TemplatesGroup';
import { MAPS_PROVIDERS, type MapsProvider } from '@/daybook/maps';
import { isNative } from '@/lib/platform';
import type { FabAction } from '@/store/settings';
import { DaybookExtras } from '@/daybook/ExtrasSettings';

/** Daybook: the choices for the round + button. */
const FAB_CHOICES: { value: FabAction; label: string }[] = [
  { value: 'menu', label: 'Show a menu' },
  { value: 'event', label: 'New event' },
  { value: 'task', label: 'New task' },
  { value: 'quick', label: 'Quick add event' },
];

function allTimezones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone');
  } catch {
    return [localTimezone(), 'UTC'];
  }
}

const cap = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

export function GeneralSection() {
  const t = useT();
  const fmt = useFormat();
  const s = useSettings();
  const weekStartId = useId();
  const timezones = useMemo(allTimezones, []);
  const alarmOptions = [0, 5, 10, 15, 30, 60, 1440];
  const allDayOptions = [-540, -480, 900, 1440];

  return (
    <>
      <SettingGroup title={t('settings.group.format')}>
        {/* Long values ("System default", "24-hour (13:00)"): a whole-width select under the label on a phone. */}
        <SettingRow label={t('settings.language')} htmlFor="set-lang">
          <select
            id="set-lang"
            className={SELECT}
            value={s.deviceLanguage || s.language}
            onChange={(e) => void languageChoice(e.target.value as 'auto' | Lang).then(changeSettings)}
          >
            <option value="auto">{t('settings.language.auto')}</option>
            {LANGS.map((l) => (
              <option key={l} value={l} lang={l}>
                {LANGUAGE_NAMES[l]}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('settings.weekStart')} labelId={weekStartId}>
          <SegmentedControl
            full
            labelledBy={weekStartId}
            value={s.weekStartsOn}
            onChange={(weekStartsOn) => changeSettings({ weekStartsOn })}
            options={([1, 0, 6] as const).map((d) => ({ value: d, label: cap(fmt.date(new Date(2023, 0, 1 + d), { weekday: 'long' })) }))}
          />
        </SettingRow>
        {/* Daybook: what the round + button on a phone-sized screen does. */}
        <SettingRow label="The round + button" hint="On a phone-sized screen" htmlFor="set-fab">
          <select id="set-fab" className={SELECT} value={s.fabAction} onChange={(e) => changeSettings({ fabAction: e.target.value as FabAction })}>
            {FAB_CHOICES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </SettingRow>
        {/* Daybook: the app opens the phone's maps app; a browser opens this map site. */}
        {!isNative && (
          <SettingRow label="Open addresses in" htmlFor="set-maps">
            <select id="set-maps" className={SELECT} value={s.mapsProvider} onChange={(e) => changeSettings({ mapsProvider: e.target.value as MapsProvider })}>
              {MAPS_PROVIDERS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </SettingRow>
        )}
        <SettingRow label={t('settings.timeFormat')} htmlFor="set-time">
          <select id="set-time" className={SELECT} value={s.timeFormat} onChange={(e) => changeSettings({ timeFormat: e.target.value as typeof s.timeFormat })}>
            <option value="auto">{t('settings.timeFormat.auto')}</option>
            <option value="24h">{t('settings.timeFormat.24h')}</option>
            <option value="12h">{t('settings.timeFormat.12h')}</option>
          </select>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t('settings.group.view')}>
        <SettingRow inline label={t('settings.defaultView')} htmlFor="set-view">
          <select id="set-view" className={SELECT_INLINE} value={s.defaultView} onChange={(e) => changeSettings({ defaultView: e.target.value as ViewType })}>
            {VIEWS.map((v) => (
              <option key={v.id} value={v.id}>
                {t(`view.${v.id}`, { n: s.customDays })}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow inline label={t('settings.customDays')} hint={t('settings.customDaysHint')} htmlFor="set-days">
          <select id="set-days" className={SELECT_INLINE} value={s.customDays} onChange={(e) => changeSettings({ customDays: Number(e.target.value) })}>
            {Array.from({ length: MAX_CUSTOM_DAYS - MIN_CUSTOM_DAYS + 1 }, (_, i) => i + MIN_CUSTOM_DAYS).map((n) => (
              <option key={n} value={n}>
                {t('view.days', { n })}
              </option>
            ))}
          </select>
        </SettingRow>
        <ToggleRow label={t('settings.weekNumbers')} checked={s.showWeekNumbers} onChange={(showWeekNumbers) => changeSettings({ showWeekNumbers })} />
        <ToggleRow label={t('settings.weekends')} checked={s.showWeekends} onChange={(showWeekends) => changeSettings({ showWeekends })} />
        <ToggleRow label={t('settings.dimPast')} checked={s.dimPastEvents} onChange={(dimPastEvents) => changeSettings({ dimPastEvents })} />
        <ToggleRow
          label={t('settings.showDeclined')}
          hint={t('settings.showDeclinedHint')}
          checked={s.showDeclinedEvents}
          onChange={(showDeclinedEvents) => changeSettings({ showDeclinedEvents })}
        />
        <ToggleRow label={t('settings.secondaryTz')} checked={s.showSecondaryTimezone} onChange={(showSecondaryTimezone) => changeSettings({ showSecondaryTimezone })} />
        {s.showSecondaryTimezone && (
          <SettingRow label={t('settings.secondaryTzZone')} htmlFor="set-tz">
            <select id="set-tz" className={SELECT} value={s.secondaryTimezone} onChange={(e) => changeSettings({ secondaryTimezone: e.target.value })}>
              {timezones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          </SettingRow>
        )}
        <SettingRow inline label={t('settings.dayStart')} htmlFor="set-daystart">
          <select id="set-daystart" className={SELECT_INLINE} value={s.dayStartHour} onChange={(e) => changeSettings({ dayStartHour: Number(e.target.value) })}>
            {Array.from({ length: 13 }, (_, h) => h).map((h) => (
              <option key={h} value={h}>
                {fmt.hourLabel(h)}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow inline label={t('settings.dayEnd')} htmlFor="set-dayend">
          <select id="set-dayend" className={SELECT_INLINE} value={s.dayEndHour} onChange={(e) => changeSettings({ dayEndHour: Number(e.target.value) })}>
            {Array.from({ length: 16 }, (_, i) => i + 9).map((h) => (
              <option key={h} value={h}>
                {fmt.hourLabel(h % 24)}
              </option>
            ))}
          </select>
        </SettingRow>
      </SettingGroup>
      <DaybookExtras />

      <SettingGroup title={t('settings.group.newEvents')}>
        <SettingRow inline label={t('settings.defaultDuration')} htmlFor="set-dur">
          <select id="set-dur" className={SELECT_INLINE} value={s.defaultEventDuration} onChange={(e) => changeSettings({ defaultEventDuration: Number(e.target.value) })}>
            {[15, 30, 45, 60, 90, 120].map((m) => (
              <option key={m} value={m}>
                {t('settings.minutes', { n: m })}
              </option>
            ))}
          </select>
        </SettingRow>
        {/* A pair, drawn alike: their long labels and values take the whole width. */}
        <SettingRow label={t('settings.defaultAlarms')} htmlFor="set-alarm">
          <select
            id="set-alarm"
            className={SELECT}
            value={s.defaultAlarms[0] ?? ''}
            onChange={(e) => changeSettings({ defaultAlarms: e.target.value === '' ? [] : [Number(e.target.value)] })}
          >
            <option value="">{t('settings.none')}</option>
            {alarmOptions.map((m) => (
              <option key={m} value={m}>
                {describeAlarm(m, false, t, fmt)}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('settings.defaultAllDayAlarms')} htmlFor="set-alarm-ad">
          <select
            id="set-alarm-ad"
            className={SELECT}
            value={s.defaultAllDayAlarms[0] ?? ''}
            onChange={(e) => changeSettings({ defaultAllDayAlarms: e.target.value === '' ? [] : [Number(e.target.value)] })}
          >
            <option value="">{t('settings.none')}</option>
            {allDayOptions.map((m) => (
              <option key={m} value={m}>
                {describeAlarm(m, true, t, fmt)}
              </option>
            ))}
          </select>
        </SettingRow>
      </SettingGroup>
      {/* Daybook: event templates kept on this device (src/daybook/templates.ts). */}
      <TemplatesGroup />
      <div className="pt-6">
        <Button variant="outline" onClick={resetSettings}>
          {t('settings.resetSettings')}
        </Button>
      </div>
    </>
  );
}
