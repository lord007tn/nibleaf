/** The public inboxes, in the order `/contact` and `/ar/contact` list them. Each language's copy names them by key. */
export const CONTACT_ADDRESSES = {
  support: 'support@nibleaf.com',
  privacy: 'privacy@nibleaf.com',
  security: 'security@nibleaf.com',
  abuse: 'abuse@nibleaf.com',
} as const;

export type ContactKey = keyof typeof CONTACT_ADDRESSES;
export const CONTACT_KEYS = Object.keys(CONTACT_ADDRESSES) as ContactKey[];
