import { getTranslation } from '../pluginId';
import en from './en.json';
import tr from './tr.json';

const TRANSLATIONS: Record<string, Record<string, string>> = { en, tr };

/** Messages for a locale with ids prefixed (`webpify.settings.title`); empty for unsupported locales. */
export function messagesFor(locale: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(TRANSLATIONS[locale] ?? {}).map(([key, value]) => [getTranslation(key), value]),
  );
}
