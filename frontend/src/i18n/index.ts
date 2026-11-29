import { useSyncExternalStore } from 'react'
import { en } from './en'
import { pt } from './pt'

/**
 * Português (Brasil) is the source language: user-facing strings are written in Portuguese in the code and looked
 * up in `en.ts` when the interface is in English. A few strings were written in English; `pt.ts` translates those
 * when the interface is in Portuguese. A string with no entry falls back to its source text, and
 * `npm run i18n:check` fails the build if one is missing.
 */
export type Language = 'pt-BR' | 'en'
export const languages: { id: Language; label: string; short: string }[] = [
  { id: 'pt-BR', label: 'Português (Brasil)', short: 'PT' },
  { id: 'en', label: 'English', short: 'EN' },
]

const storageKey = 'arcadenode:language'
const listeners = new Set<() => void>()

function detect(): Language {
  try {
    const stored = localStorage.getItem(storageKey)
    if (stored === 'pt-BR' || stored === 'en') return stored
  } catch { /* storage can be unavailable */ }
  return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en'
}

let current: Language = detect()
if (typeof document !== 'undefined') document.documentElement.lang = current

export const getLanguage = () => current

export function setLanguage(language: Language) {
  if (language === current) return
  current = language
  try { localStorage.setItem(storageKey, language) } catch { /* ignore */ }
  if (typeof document !== 'undefined') document.documentElement.lang = language
  listeners.forEach((listener) => listener())
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Replaces `{name}` placeholders. Unknown placeholders are left as they are. */
function interpolate(text: string, params?: Record<string, string | number>) {
  return params ? text.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match)) : text
}

/** Translates a Portuguese source string into the current language. Usable outside components. */
export function translate(source: string, params?: Record<string, string | number>): string {
  return interpolate(current === 'en' ? en[source] ?? source : pt[source] ?? source, params)
}

/** Marks a string for translation without translating it yet (module-level constants); render it with `t(value)`. */
export const msg = (source: string) => source

/** Language-aware locale tag for `Intl` and `toLocaleString`. */
export const getLocale = () => (current === 'en' ? 'en-US' : 'pt-BR')

export function useI18n() {
  const language = useSyncExternalStore(subscribe, getLanguage, getLanguage)
  return { t: translate, language, locale: language === 'en' ? 'en-US' : 'pt-BR', setLanguage }
}

export const formatNumber = (value: number, options?: Intl.NumberFormatOptions) => value.toLocaleString(getLocale(), options)
export const formatDateTime = (value: Date | string | number, options?: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(getLocale(), options ?? { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value))
