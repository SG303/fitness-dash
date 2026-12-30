import { de, type Texts } from './de';
import { en } from './en';

export type Lang = 'de' | 'en';
export type Locale = 'de-CH' | 'en-CH';
export type { Texts };

const KEY = 'fitness-dash:lang';
const LEGACY_KEYS = ['fitness-dash:theme', 'fitness-dash:data', 'fitness-dash:weight'];
const DICTS: Record<Lang, Texts> = { de, en };
const LOCALES: Record<Lang, Locale> = { de: 'de-CH', en: 'en-CH' };

/**
 * Picks the initial language: stored preference wins; otherwise existing German
 * installations keep German, and fresh installs follow the browser language
 * (English if it starts with "en", else German).
 */
export function resolveLang(stored: string | null, browserLang: string | undefined, hasLegacyData: boolean): Lang {
  if (stored === 'de' || stored === 'en') return stored;
  if (hasLegacyData) return 'de';
  if (browserLang?.toLowerCase().startsWith('en')) return 'en';
  return 'de';
}

export function loadLang(): Lang {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    const hasLegacy = typeof localStorage !== 'undefined' && LEGACY_KEYS.some((k) => localStorage.getItem(k) !== null);
    const browser = typeof navigator !== 'undefined' ? navigator.language : undefined;
    return resolveLang(stored, browser, hasLegacy);
  } catch {
    return 'de';
  }
}

export function applyLang(lang: Lang) {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = LOCALES[lang];
  }
}

class I18nState {
  lang = $state<Lang>(loadLang());
  locale = $derived<Locale>(LOCALES[this.lang]);
  t = $derived<Texts>(DICTS[this.lang]);
}

export const i18n = new I18nState();

export function setLang(lang: Lang) {
  i18n.lang = lang;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    // Without storage the choice lasts until reload.
  }
  applyLang(lang);
}

export function localeFor(lang: Lang = i18n.lang): Locale {
  return LOCALES[lang];
}

export function textsFor(lang: Lang = i18n.lang): Texts {
  return DICTS[lang];
}
