import { i18n, localeFor, textsFor, type Lang, type Locale } from './i18n';
import type { Unit } from './model';

interface Formatters {
  number: Intl.NumberFormat;
  tenths: Intl.NumberFormat;
  whole: Intl.NumberFormat;
  compact: Intl.NumberFormat;
  dayMonth: Intl.DateTimeFormat;
  longDate: Intl.DateTimeFormat;
  month: Intl.DateTimeFormat;
  monthShort: Intl.DateTimeFormat;
  fullDate: Intl.DateTimeFormat;
}

const cache = new Map<Locale, Formatters>();

function forLocale(locale: Locale): Formatters {
  let f = cache.get(locale);
  if (!f) {
    f = {
      number: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
      tenths: new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      whole: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }),
      compact: new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }),
      dayMonth: new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'short' }),
      longDate: new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }),
      month: new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'long' }),
      monthShort: new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'short' }),
      fullDate: new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'numeric', year: 'numeric' }),
    };
    cache.set(locale, f);
  }
  return f;
}

/** Dates are "YYYY-MM-DD"; formatting them at UTC midnight keeps the calendar day. */
function utc(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

export function formatDayMonth(date: string, lang: Lang = i18n.lang): string {
  return forLocale(localeFor(lang)).dayMonth.format(utc(date));
}

export function formatLongDate(date: string, lang: Lang = i18n.lang): string {
  return forLocale(localeFor(lang)).longDate.format(utc(date));
}

export function formatMonth(date: string, lang: Lang = i18n.lang): string {
  return forLocale(localeFor(lang)).month.format(utc(date));
}

export function formatMonthShort(date: string, lang: Lang = i18n.lang): string {
  return forLocale(localeFor(lang)).monthShort.format(utc(date));
}

export function formatFullDate(date: string, lang: Lang = i18n.lang): string {
  return forLocale(localeFor(lang)).fullDate.format(utc(date));
}

export function formatNumber(value: number, lang: Lang = i18n.lang): string {
  return forLocale(localeFor(lang)).number.format(value);
}

/** Body weight: always one decimal, so 61.0 and 61.3 line up. */
export function formatKg(value: number, lang: Lang = i18n.lang): string {
  return forLocale(localeFor(lang)).tenths.format(value);
}

/** Signed change in kg with one decimal, without unit. */
export function formatKgChange(change: number, lang: Lang = i18n.lang): string {
  const rounded = Math.round(change * 10) / 10;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '±';
  return `${sign}${forLocale(localeFor(lang)).tenths.format(Math.abs(rounded))}`;
}

export function formatWhole(value: number, lang: Lang = i18n.lang): string {
  return forLocale(localeFor(lang)).whole.format(value);
}

export function formatCompact(value: number, lang: Lang = i18n.lang): string {
  const f = forLocale(localeFor(lang));
  return value < 10_000 ? f.whole.format(value) : f.compact.format(value);
}

export function unitLabel(unit: Unit, lang: Lang = i18n.lang): string {
  return textsFor(lang).units[unit];
}

export function formatValue(value: number, unit: Unit, lang: Lang = i18n.lang): string {
  return `${formatNumber(value, lang)} ${unitLabel(unit, lang)}`;
}

export function formatChange(change: number, unit: Unit, lang: Lang = i18n.lang): string {
  const sign = change > 0 ? '+' : change < 0 ? '−' : '±';
  return `${sign}${formatNumber(Math.abs(change), lang)} ${unitLabel(unit, lang)}`;
}

/** Whole minutes, without unit. */
export function formatMinutes(seconds: number, lang: Lang = i18n.lang): string {
  return forLocale(localeFor(lang)).whole.format(Math.round(seconds / 60));
}

export function formatTimestamp(iso: string, timeZone: string, lang: Lang = i18n.lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(localeFor(lang), {
    timeZone,
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function plural(count: number, one: string, many: string, lang: Lang = i18n.lang): string {
  return `${formatWhole(count, lang)} ${count === 1 ? one : many}`;
}

/** Replaces the German "pro Seite" suffix produced by pure model helpers when rendering in English. */
export function localizeSets(text: string, lang: Lang = i18n.lang): string {
  return lang === 'en' ? text.replace(' pro Seite', ` ${textsFor('en').common.perSide}`) : text;
}
