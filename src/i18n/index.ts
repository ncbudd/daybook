import { enGB, enUS, type Locale } from 'date-fns/locale';
import { en, type MessageKey } from './en';

export type { MessageKey };

/** The interface is English only; the type stays so that texts and formatters name the language they use. */
export type Lang = 'en';

/** The language in use. */
export function resolveLang(_settings?: unknown): Lang {
  return 'en';
}

/**
 * BCP 47 tag used for Intl formatting: the browser's own locale (en-GB, de-AT,
 * ...), so that the clock (12 or 24 hours), the order of day and month and the
 * names of months follow the device; en-US when the browser names none.
 */
export function intlLocale(_lang: Lang = 'en'): string {
  const nav = typeof navigator !== 'undefined' ? navigator.language : undefined;
  if (!nav) return 'en-US';
  try {
    return Intl.getCanonicalLocales(nav)[0] ?? 'en-US';
  } catch {
    return 'en-US';
  }
}

/** date-fns' English locale of the browser's region: English-speaking regions other than the US use the British one. */
export function dateFnsLocale(lang: Lang = 'en'): Locale {
  return intlLocale(lang) === 'en-US' ? enUS : enGB;
}

export function translate(_lang: Lang, key: MessageKey, vars?: Record<string, string | number>): string {
  let s = en[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, () => String(v));
  return s;
}

export type TFunction = (key: MessageKey, vars?: Record<string, string | number>) => string;

export function useLang(): Lang {
  return 'en';
}

export function useT(): TFunction {
  return (key, vars) => translate('en', key, vars);
}

/** Non-hook accessor for use outside components. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  return translate('en', key, vars);
}
