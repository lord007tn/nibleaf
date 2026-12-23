import { resolveLocale } from './locales';
import { site_helpopendocs } from './paraglide/messages/site_helpopendocs.js';
import { site_helpunavailable } from './paraglide/messages/site_helpunavailable.js';

/*
 * The help panel's reader chrome. Its messages load with the panel only: `siteT`
 * rides in a chunk every published page carries. The words `embed.js` shows in
 * the product's own page are gathered on the server
 * (apps/app/src/lib/help-panel-script.server.ts).
 */
const helpPanelMessages = { openDocs: site_helpopendocs, unavailable: site_helpunavailable } as const;

export function siteHelpPanelT(language?: string): (key: keyof typeof helpPanelMessages) => string {
  const locale = resolveLocale(language) ?? 'en';
  return (key) => helpPanelMessages[key](undefined, { locale });
}
