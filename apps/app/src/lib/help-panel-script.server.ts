import { INTERFACE_LOCALES } from '@nibleaf/i18n/locales';
import { site_helpbutton } from '@nibleaf/i18n/messages/site_helpbutton';
import { site_helpclose } from '@nibleaf/i18n/messages/site_helpclose';
import { site_helpopendocs } from '@nibleaf/i18n/messages/site_helpopendocs';
import { site_helpunavailable } from '@nibleaf/i18n/messages/site_helpunavailable';
import { site_loading } from '@nibleaf/i18n/messages/site_loading';
import SOURCE from '../embed/help-panel.js?raw';

/** What `embed.js` says in the product's page, in every interface language. */
const scriptText = Object.fromEntries(
  INTERFACE_LOCALES.map(({ code: locale, direction }) => [
    locale,
    {
      help: site_helpbutton(undefined, { locale }),
      close: site_helpclose(undefined, { locale }),
      docs: site_helpopendocs(undefined, { locale }),
      failed: site_helpunavailable(undefined, { locale }),
      loading: site_loading(undefined, { locale }),
      ...(direction === 'rtl' ? { rtl: true } : {}),
    },
  ]),
);

/*
 * src/embed/help-panel.js runs in someone else's page, so it has no
 * dependencies, builds its DOM node by node, and never evaluates or inserts
 * anything it receives. It is served as written, comments included: keep it small.
 */
const PLACEHOLDER = "'__HELP_PANEL_CONFIG__'";

export interface HelpPanelScriptOptions {
  /** The docs' main address when it differs from the one the script is loaded
   *  from, so the frame opens there directly and the script knows the one
   *  origin to accept messages from. */
  base?: string;
  /** No website may frame these docs (private site, add-on off): offer the link at once. */
  linkOnly?: boolean;
}

export const helpPanelScript = ({ base, linkOnly }: HelpPanelScriptOptions = {}): string => {
  const config = JSON.stringify({ base, linkOnly: linkOnly || undefined, text: scriptText })
    .replaceAll('<', '\\u003c')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
  return SOURCE.replace(PLACEHOLDER, () => config);
};

const HEADERS = {
  'content-type': 'application/javascript; charset=utf-8',
  // Another website loads this file, so it opts out of same-origin-only embedding.
  'cross-origin-resource-policy': 'cross-origin',
  'x-content-type-options': 'nosniff',
};

export const helpPanelScriptResponse = (options: HelpPanelScriptOptions): Response =>
  new Response(helpPanelScript(options), {
    // Short while it only links, so turning the panel on shows soon.
    headers: { ...HEADERS, 'cache-control': `public, max-age=${options.linkOnly ? 60 : 300}` },
  });
