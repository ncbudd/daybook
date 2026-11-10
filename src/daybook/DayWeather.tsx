// Daybook: the weather of one day, as a glyph with the high and low, for the
// headings of the week and day grids and the agenda's day rows. Nothing at all
// when the weather is off, has no place, is not reachable from here, or has no
// answer for that day.
import { useEffect } from 'react';
import { Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudRain, CloudRainWind, CloudSnow, CloudSun, Sun, type LucideIcon } from 'lucide-react';
import { useFormat } from '@/hooks/useFormat';
import { useT } from '@/i18n';
import { useSettings } from '@/store/settings';
import { dayKey, degrees, ensureWeather, unitFor, useWeatherStore, weatherKind, weatherRoute, type WeatherKind } from './weather';

const ICONS: Record<WeatherKind, LucideIcon> = {
  clear: Sun,
  partly: CloudSun,
  cloudy: Cloud,
  fog: CloudFog,
  drizzle: CloudDrizzle,
  rain: CloudRain,
  showers: CloudRainWind,
  snow: CloudSnow,
  thunder: CloudLightning,
};

/** `compact`: only the high, where the columns are too narrow for both (seven days on a phone). */
export function DayWeather({ day, className = '', compact = false }: { day: Date; className?: string; compact?: boolean }) {
  const t = useT();
  const fmt = useFormat();
  const enabled = useSettings((s) => s.weatherEnabled);
  const place = useSettings((s) => s.weatherPlace);
  const unitSetting = useSettings((s) => s.weatherUnit);
  const entry = useWeatherStore((s) => s.days[dayKey(day)]);
  const active = enabled && !!place && weatherRoute() !== null;
  const lat = place?.lat;
  const lon = place?.lon;
  useEffect(() => {
    if (active && lat !== undefined && lon !== undefined) void ensureWeather({ name: '', lat, lon });
  }, [active, lat, lon]);
  if (!active || !entry) return null;
  const kind = weatherKind(entry.code);
  const Icon = kind ? ICONS[kind] : Cloud;
  const unit = unitFor(unitSetting, fmt.locale);
  const hi = `${degrees(entry.hi, unit)}°`;
  const lo = `${degrees(entry.lo, unit)}°`;
  const label = t('weather.label', { condition: kind ? t(`weather.cond.${kind}` as 'weather.cond.clear') : t('weather.cond.cloudy'), hi, lo });
  return (
    <span role="img" aria-label={label} title={label} className={`text-text-weak flex items-center justify-center gap-0.5 text-[0.625rem] leading-none font-medium tabular-nums ${className}`}>
      <Icon size={13} aria-hidden strokeWidth={1.75} />
      <span aria-hidden>
        {hi}
        {!compact && <span className="text-text-hint">/{lo}</span>}
      </span>
    </span>
  );
}
