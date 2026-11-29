import type { Language } from '@/i18n/translate';

const dateTime = {
  en: new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }),
  hi: new Intl.DateTimeFormat('hi-IN', { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' }),
};

const relativeTime = typeof Intl.RelativeTimeFormat === 'function' ? {
  en: new Intl.RelativeTimeFormat('en-IN', { numeric: 'auto' }),
  hi: new Intl.RelativeTimeFormat('hi-IN', { numeric: 'auto' }),
} : undefined;

export function formatRelativeTime(value: string, language: Language) {
  const minutes = Math.floor((Date.now() - Date.parse(value)) / 60000);
  if (!relativeTime || minutes < 0 || !Number.isFinite(minutes) || minutes >= 7 * 1440) return formatTimestamp(value, language);
  if (minutes === 0) return relativeTime[language].format(0, 'second');
  if (minutes < 60) return relativeTime[language].format(-minutes, 'minute');
  if (minutes < 1440) return relativeTime[language].format(-Math.floor(minutes / 60), 'hour');
  return relativeTime[language].format(-Math.floor(minutes / 1440), 'day');
}

export function formatTimestamp(value: string, language: Language = 'en') {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateTime[language].format(date);
}
