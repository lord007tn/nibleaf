export type { MessageKey } from '@nibleaf/i18n/dashboard-catalog';
export * from './locales';
export type { MessageFn, MessageVariables } from './message-types';
export { getLocale, setLanguage, subscribeLanguage, synchronizeDocumentLanguageFn } from './runtime';
export { translateFn } from './translate';
