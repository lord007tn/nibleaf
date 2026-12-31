// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  declineMarketingAnalytics,
  FIRST_PUBLISH_CONTEXT_KEY,
  GTM_MARKETING_EVENT,
  initializeMarketingAnalytics,
  isGa4MeasurementId,
  isGtmContainerId,
  MARKETING_ANALYTICS_CONSENT_EVENT,
  MARKETING_ANALYTICS_CONSENT_KEY,
  marketingAnalyticsCookieExpirations,
  persistMarketingAnalyticsConsent,
  readMarketingAnalyticsConsent,
  selectMarketingAnalyticsTarget,
  sendMarketingAnalyticsEvent,
  sendMarketingCtaEvent,
  sendMarketingPageView,
  suspendMarketingAnalytics,
} from './marketing-analytics';

const GA4_TARGET = { id: 'G-ABC123', provider: 'ga4' } as const;
const GTM_TARGET = { id: 'GTM-ABC123', provider: 'gtm' } as const;
const isGtagCommand = (entry: unknown): entry is IArguments => Object.prototype.toString.call(entry) === '[object Arguments]';
const gtagCommands = (): IArguments[] => (window.dataLayer ?? []).filter(isGtagCommand);
const gtagCommandValues = (): unknown[][] => gtagCommands().map((command) => Array.from(command));
type GtmMarketingEvent = Record<string, unknown> & { event: typeof GTM_MARKETING_EVENT; event_name: string };
const isGtmMarketingEvent = (entry: unknown): entry is GtmMarketingEvent =>
  entry instanceof Object && !Array.isArray(entry) && !isGtagCommand(entry) && (entry as Record<string, unknown>).event === GTM_MARKETING_EVENT;
const gtmMarketingEvents = (): GtmMarketingEvent[] => (window.dataLayer ?? []).filter(isGtmMarketingEvent);
const GTM_MARKETING_EVENT_NAMES_FOR_TEST = new Set([
  'cta_clicked',
  'first_publish_cta_clicked',
  'first_publish_landing_viewed',
  'free_tool_completed',
  'free_tool_cta_clicked',
  'free_tool_started',
  'page_view',
]);

describe('marketing analytics', () => {
  beforeEach(() => persistMarketingAnalyticsConsent('accepted'));
  afterEach(() => {
    vi.restoreAllMocks();
    suspendMarketingAnalytics(GA4_TARGET);
    suspendMarketingAnalytics(GTM_TARGET);
    document.head.replaceChildren();
    window.history.replaceState({}, '', '/');
    persistMarketingAnalyticsConsent('declined');
    window.localStorage.clear();
    Reflect.deleteProperty(window, 'dataLayer');
    Reflect.deleteProperty(window, 'gtag');
    Reflect.deleteProperty(window, 'ga-disable-G-ABC123');
  });

  it('does not send marketing events through an unrelated pre-existing gtag client', () => {
    const unrelatedGtag = vi.fn();
    window.gtag = unrelatedGtag;

    sendMarketingAnalyticsEvent('free_tool_cta_clicked', {
      product: 'nibleaf',
      tool_slug: 'rtl-documentation-readiness',
      destination: 'sample_project_signup',
      placement: 'result_bridge',
    });

    expect(unrelatedGtag).not.toHaveBeenCalled();
  });

  it('delivers a consented landing that arrives before metadata initialization, once', () => {
    sendMarketingAnalyticsEvent('first_publish_landing_viewed', {
      entry_point: 'organic_content',
      intent: 'first_publish',
      source: 'docker_compose_guide',
    });
    expect(window.dataLayer).toBeUndefined();
    initializeMarketingAnalytics(GTM_TARGET);
    initializeMarketingAnalytics(GTM_TARGET);
    expect(gtmMarketingEvents().map((event) => event.event_name)).toEqual(['first_publish_landing_viewed']);
  });

  it('never replays denied activity or events withdrawn before target initialization', () => {
    persistMarketingAnalyticsConsent('declined');
    sendMarketingAnalyticsEvent('free_tool_cta_clicked', {
      product: 'nibleaf',
      tool_slug: 'rtl-documentation-readiness',
      destination: 'sample_project_signup',
      placement: 'result_bridge',
    });
    persistMarketingAnalyticsConsent('accepted');
    sendMarketingAnalyticsEvent('free_tool_cta_clicked', {
      product: 'nibleaf',
      tool_slug: 'rtl-documentation-readiness',
      destination: 'sample_project_signup',
      placement: 'result_bridge',
    });
    persistMarketingAnalyticsConsent('declined');
    persistMarketingAnalyticsConsent('accepted');
    initializeMarketingAnalytics(GTM_TARGET);
    expect(gtmMarketingEvents()).toEqual([]);
  });

  it('clears optional GTM dimensions between events and keeps private paths out', () => {
    initializeMarketingAnalytics(GTM_TARGET);
    sendMarketingAnalyticsEvent('free_tool_cta_clicked', {
      product: 'nibleaf',
      tool_slug: 'rtl-documentation-readiness',
      destination: 'sample_project_signup',
      placement: 'result_bridge',
    });
    sendMarketingPageView('/pricing', 'en');
    expect(gtmMarketingEvents().at(-1)).toMatchObject({ event_name: 'page_view', method: null, destination: null, source: null });
    window.history.replaceState({}, '', '/app/projects/private-project');
    sendMarketingAnalyticsEvent('free_tool_cta_clicked', {
      product: 'nibleaf',
      tool_slug: 'rtl-documentation-readiness',
      destination: 'sample_project_signup',
      placement: 'result_bridge',
    });
    sendMarketingPageView('/app/projects/private-project', 'en');
    expect(gtmMarketingEvents()).toHaveLength(2);
  });

  it('rejects unapproved events and extra properties at the final GA boundary', () => {
    initializeMarketingAnalytics(GA4_TARGET);
    const before = window.dataLayer?.length;

    sendMarketingAnalyticsEvent('newsletter_subscribed', { email: 'private@example.com' });
    sendMarketingAnalyticsEvent('sign_up', { email: 'private@example.com', method: 'email_otp' });

    expect(window.dataLayer).toHaveLength(before ?? 0);
    expect(JSON.stringify(window.dataLayer)).not.toContain('private@example.com');
  });

  it('accepts real Google identifiers and rejects placeholders or injection', () => {
    expect(isGa4MeasurementId('G-ABC123')).toBe(true);
    expect(isGa4MeasurementId('G-XXXXXXXXXX')).toBe(false);
    expect(isGa4MeasurementId('UA-123-4')).toBe(false);
    expect(isGa4MeasurementId('G-ABC123" onload=alert(1)')).toBe(false);
    expect(isGa4MeasurementId('')).toBe(false);
    expect(isGtmContainerId('GTM-ABC123')).toBe(true);
    expect(isGtmContainerId('GTM-XXXXXXX')).toBe(false);
    expect(isGtmContainerId('GTM-ABC123&l=private')).toBe(false);
    expect(selectMarketingAnalyticsTarget({ ga4MeasurementId: 'G-ABC123', gtmContainerId: 'GTM-ABC123' })).toEqual({
      ...GTM_TARGET,
      ga4MeasurementId: 'G-ABC123',
    });
  });

  it('loads one nonced GA script only after initialization and disables automatic pageviews', () => {
    const meta = document.createElement('meta');
    meta.setAttribute('property', 'csp-nonce');
    meta.content = 'response-nonce';
    document.head.appendChild(meta);

    expect(initializeMarketingAnalytics(GA4_TARGET)).toBe(true);
    expect(initializeMarketingAnalytics(GA4_TARGET)).toBe(true);

    const scripts = [...document.head.querySelectorAll<HTMLScriptElement>('#nibleaf-marketing-ga4')];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.nonce).toBe('response-nonce');
    expect(scripts[0]?.src).toBe('https://www.googletagmanager.com/gtag/js?id=G-ABC123');
    expect(gtagCommandValues()).toContainEqual(['config', 'G-ABC123', { anonymize_ip: true, cookie_domain: 'none', send_page_view: false }]);
    expect(gtagCommandValues().filter((entry) => entry[0] === 'config')).toHaveLength(1);
  });

  it('loads one nonced GTM container and never loads direct GA for the GTM target', () => {
    const meta = document.createElement('meta');
    meta.setAttribute('property', 'csp-nonce');
    meta.content = 'response-nonce';
    document.head.appendChild(meta);

    expect(initializeMarketingAnalytics(GTM_TARGET)).toBe(true);
    expect(initializeMarketingAnalytics(GTM_TARGET)).toBe(true);

    const scripts = [...document.head.querySelectorAll<HTMLScriptElement>('#nibleaf-marketing-gtm')];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.nonce).toBe('response-nonce');
    expect(scripts[0]?.src).toBe('https://www.googletagmanager.com/gtm.js?id=GTM-ABC123');
    expect(document.querySelector('#nibleaf-marketing-ga4')).toBeNull();
    expect(window.dataLayer).toContainEqual(expect.objectContaining({ event: 'gtm.js' }));
    expect(gtagCommands().every((command) => !Array.isArray(command))).toBe(true);
    expect(gtagCommandValues()).toContainEqual(['consent', 'default', expect.objectContaining({ analytics_storage: 'denied' })]);
    expect(gtagCommandValues()).toContainEqual(['consent', 'update', expect.objectContaining({ analytics_storage: 'granted' })]);
    expect(gtagCommandValues()).not.toContainEqual(expect.arrayContaining(['config']));
  });

  it('opts the GTM destination out before denied consent and resumes it without a second loader', () => {
    const target = { ...GTM_TARGET, ga4MeasurementId: 'G-ABC123' };
    initializeMarketingAnalytics(target);
    const optedOutAtDenial: boolean[] = [];
    window.gtag = (...args) => {
      if (args[0] === 'consent' && args[1] === 'update' && (args[2] as { analytics_storage: string }).analytics_storage === 'denied') {
        optedOutAtDenial.push(window['ga-disable-G-ABC123'] === true);
      }
    };
    declineMarketingAnalytics(target);
    expect(optedOutAtDenial).toEqual([true]);
    persistMarketingAnalyticsConsent('accepted');
    initializeMarketingAnalytics(target);
    expect(window['ga-disable-G-ABC123']).toBe(false);
    expect(document.querySelectorAll('#nibleaf-marketing-gtm')).toHaveLength(1);
    expect(document.querySelector('#nibleaf-marketing-ga4')).toBeNull();
  });

  it('uses the Google-owned destination script when older GTM metadata omitted its ID', () => {
    const script = document.createElement('script');
    script.src = 'https://www.googletagmanager.com/gtag/js?id=G-ABC123';
    document.head.appendChild(script);
    suspendMarketingAnalytics(GTM_TARGET);
    expect(window['ga-disable-G-ABC123']).toBe(true);
  });

  it('does not reenable a previous direct destination when switching to a configured GTM destination', () => {
    initializeMarketingAnalytics(GA4_TARGET);
    initializeMarketingAnalytics({ ...GTM_TARGET, ga4MeasurementId: 'G-NEW123' });
    expect(window['ga-disable-G-ABC123']).toBe(true);
    expect(window['ga-disable-G-NEW123']).toBe(false);
    Reflect.deleteProperty(window, 'ga-disable-G-NEW123');
  });

  it('sets query-free global page context before Google initializes, for native engagement events', () => {
    window.history.replaceState({}, '', '/sign-up?email=private@example.com#private');
    vi.spyOn(document, 'referrer', 'get').mockReturnValue('https://example.com/private-personal-path?token=private#private');
    initializeMarketingAnalytics(GTM_TARGET);
    expect(gtagCommandValues()[0]).toEqual(['set', { page_location: 'http://localhost:3000/sign-up', page_referrer: 'https://example.com' }]);
    expect(JSON.stringify(window.dataLayer)).not.toContain('private');
  });

  it('sends a query-free pageview and allowlisted Arabic CTA dimensions', () => {
    window.history.replaceState({}, '', '/ar');
    initializeMarketingAnalytics(GA4_TARGET);
    sendMarketingPageView('/ar?email=private@example.com', 'ar');
    sendMarketingCtaEvent({ destination: 'signup', language: 'ar', placement: 'hero' });

    expect(gtagCommandValues()).toContainEqual([
      'event',
      'page_view',
      expect.objectContaining({ language: 'ar', page_location: 'http://localhost:3000/ar', page_path: '/ar', send_to: 'G-ABC123' }),
    ]);
    expect(gtagCommandValues()).toContainEqual([
      'event',
      'cta_clicked',
      expect.objectContaining({ destination: 'signup', language: 'ar', placement: 'hero', send_to: 'G-ABC123' }),
    ]);
    expect(JSON.stringify(window.dataLayer)).not.toContain('private@example.com');
  });

  it('allows the Arabic grader start and rejects other paths and submitted text', () => {
    const page_path = '/ar/tools/rtl-documentation-readiness';
    window.history.replaceState({}, '', page_path);
    initializeMarketingAnalytics(GTM_TARGET);
    const properties = { input_mode: 'html', page_path, product: 'nibleaf', rubric_version: '0.1.0', tool_slug: 'rtl-documentation-readiness' };
    sendMarketingAnalyticsEvent('free_tool_started', { ...properties, page_path: '/ar/tools/other' });
    sendMarketingAnalyticsEvent('free_tool_started', { ...properties, submitted_html: 'private' });
    expect(gtmMarketingEvents()).toHaveLength(0);
    sendMarketingAnalyticsEvent('free_tool_started', properties);
    expect(gtmMarketingEvents()).toEqual([expect.objectContaining({ event_name: 'free_tool_started', page_path })]);
  });

  it('pushes one stable GTM envelope for every allowlisted marketing event', () => {
    window.history.replaceState({}, '', '/ar');
    initializeMarketingAnalytics(GTM_TARGET);
    sendMarketingPageView('/ar?email=private@example.com', 'ar');
    sendMarketingCtaEvent({ destination: 'signup', language: 'ar', placement: 'hero' });
    sendMarketingAnalyticsEvent('first_publish_landing_viewed', {
      entry_point: 'organic_content',
      intent: 'first_publish',
      source: 'mintlify_introduction',
    });
    sendMarketingAnalyticsEvent('first_publish_cta_clicked', {
      destination: 'signup',
      entry_point: 'organic_content',
      intent: 'first_publish',
      placement: 'article_bridge',
      source: 'mintlify_introduction',
    });
    sendMarketingAnalyticsEvent('free_tool_started', {
      input_mode: 'html',
      page_path: '/tools/rtl-documentation-readiness',
      product: 'nibleaf',
      rubric_version: '1.0.0',
      tool_slug: 'rtl-documentation-readiness',
    });
    sendMarketingAnalyticsEvent('free_tool_completed', {
      category_count: 6,
      checks_run: 18,
      checks_unknown: 0,
      product: 'nibleaf',
      result_type: 'strong_evidence',
      rubric_version: '1.0.0',
      tool_slug: 'rtl-documentation-readiness',
    });
    sendMarketingAnalyticsEvent('free_tool_cta_clicked', {
      destination: 'sample_project_signup',
      placement: 'result_bridge',
      product: 'nibleaf',
      tool_slug: 'rtl-documentation-readiness',
    });
    sendMarketingAnalyticsEvent('newsletter_subscribed', { email: 'private@example.com' });
    sendMarketingAnalyticsEvent('sign_up', { email: 'private@example.com', method: 'email_otp' });

    const events = gtmMarketingEvents();
    expect(events).toHaveLength(7);
    expect(events.map(({ event_name }) => event_name)).toEqual([
      'page_view',
      'cta_clicked',
      'first_publish_landing_viewed',
      'first_publish_cta_clicked',
      'free_tool_started',
      'free_tool_completed',
      'free_tool_cta_clicked',
    ]);
    expect(events.every((entry) => !Array.isArray(entry) && Object.prototype.toString.call(entry) !== '[object Arguments]')).toBe(true);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: GTM_MARKETING_EVENT,
        event_name: 'page_view',
        language: 'ar',
        page_location: 'http://localhost:3000/ar',
        page_path: '/ar',
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        destination: 'signup',
        event: GTM_MARKETING_EVENT,
        event_name: 'cta_clicked',
        language: 'ar',
        placement: 'hero',
      }),
    );
    expect(events.every(({ event_name }) => GTM_MARKETING_EVENT_NAMES_FOR_TEST.has(event_name))).toBe(true);
    expect(events.every(({ page_location, page_path }) => page_location === 'http://localhost:3000/ar' && page_path === '/ar')).toBe(true);
    expect(gtagCommandValues().filter((command) => command[0] === 'event')).toHaveLength(0);
    const serializedEvents = JSON.stringify(events);
    expect(serializedEvents).not.toContain('private@example.com');
    expect(serializedEvents).not.toContain('send_to');
    expect(serializedEvents).not.toContain('?');
  });

  it('persists refusal, denies analytics storage, and activates the GA disable flag', () => {
    initializeMarketingAnalytics(GA4_TARGET);
    persistMarketingAnalyticsConsent('accepted');
    declineMarketingAnalytics(GA4_TARGET);

    expect(window.localStorage.getItem(MARKETING_ANALYTICS_CONSENT_KEY)).toBe('declined');
    expect(window['ga-disable-G-ABC123']).toBe(true);
    expect(gtagCommandValues()).toContainEqual(['consent', 'update', expect.objectContaining({ ad_storage: 'denied', analytics_storage: 'denied' })]);
  });

  it('notifies mounted consent-gated article bridges when consent changes', () => {
    const listener = vi.fn();
    window.addEventListener(MARKETING_ANALYTICS_CONSENT_EVENT, listener);

    persistMarketingAnalyticsConsent('accepted');

    expect(listener).toHaveBeenCalledOnce();
    const event = listener.mock.calls[0]?.[0];
    expect(event).toBeInstanceOf(CustomEvent);
    expect((event as CustomEvent).detail).toBe('accepted');
    window.removeEventListener(MARKETING_ANALYTICS_CONSENT_EVENT, listener);
  });

  it('expires host-only and parent-domain GA cookies without crossing the registrable boundary', () => {
    expect(marketingAnalyticsCookieExpirations('_ga=one; session=safe; _ga_STREAM=two', 'app.eu.example.co.uk')).toEqual([
      '_ga=; Max-Age=0; Path=/; SameSite=Lax',
      '_ga=; Max-Age=0; Path=/; SameSite=Lax; Domain=app.eu.example.co.uk',
      '_ga=; Max-Age=0; Path=/; SameSite=Lax; Domain=eu.example.co.uk',
      '_ga=; Max-Age=0; Path=/; SameSite=Lax; Domain=example.co.uk',
      '_ga_STREAM=; Max-Age=0; Path=/; SameSite=Lax',
      '_ga_STREAM=; Max-Age=0; Path=/; SameSite=Lax; Domain=app.eu.example.co.uk',
      '_ga_STREAM=; Max-Age=0; Path=/; SameSite=Lax; Domain=eu.example.co.uk',
      '_ga_STREAM=; Max-Age=0; Path=/; SameSite=Lax; Domain=example.co.uk',
    ]);
    expect(marketingAnalyticsCookieExpirations('_ga=one', 'docs.customer.github.io')).toEqual([
      '_ga=; Max-Age=0; Path=/; SameSite=Lax',
      '_ga=; Max-Age=0; Path=/; SameSite=Lax; Domain=docs.customer.github.io',
      '_ga=; Max-Age=0; Path=/; SameSite=Lax; Domain=customer.github.io',
    ]);
    expect(marketingAnalyticsCookieExpirations('_ga=one', 'localhost')).toEqual(['_ga=; Max-Age=0; Path=/; SameSite=Lax']);
    expect(marketingAnalyticsCookieExpirations('session=safe', 'app.example.com')).toEqual([]);
  });

  it('stops GTM event delivery and denies analytics storage after withdrawal', () => {
    initializeMarketingAnalytics(GTM_TARGET);
    persistMarketingAnalyticsConsent('accepted');
    declineMarketingAnalytics(GTM_TARGET);
    const before = window.dataLayer?.length;

    sendMarketingPageView('/ar', 'ar');
    sendMarketingAnalyticsEvent('free_tool_cta_clicked', {
      product: 'nibleaf',
      tool_slug: 'rtl-documentation-readiness',
      destination: 'sample_project_signup',
      placement: 'result_bridge',
    });

    expect(window.localStorage.getItem(MARKETING_ANALYTICS_CONSENT_KEY)).toBe('declined');
    expect(window.dataLayer).toHaveLength(before ?? 0);
    expect(gtagCommandValues()).toContainEqual(['consent', 'update', expect.objectContaining({ analytics_storage: 'denied' })]);
  });

  it('keeps blocked consent unknown and does not load or send analytics', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('Storage access denied', 'SecurityError');
    });

    expect(readMarketingAnalyticsConsent()).toBe('pending');
    expect(() => persistMarketingAnalyticsConsent('accepted')).not.toThrow();
    expect(readMarketingAnalyticsConsent()).toBe('pending');
    expect(initializeMarketingAnalytics(GA4_TARGET)).toBe(false);
    sendMarketingPageView('/pricing', 'en');
    expect(document.head.querySelector('script')).toBeNull();
    expect(window.dataLayer).toBeUndefined();
  });

  it('honors refusal in this page when the old saved acceptance cannot be overwritten', () => {
    initializeMarketingAnalytics(GA4_TARGET);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage writes denied', 'SecurityError');
    });

    expect(() => declineMarketingAnalytics(GA4_TARGET)).not.toThrow();
    expect(window.localStorage.getItem(MARKETING_ANALYTICS_CONSENT_KEY)).toBe('accepted');
    expect(readMarketingAnalyticsConsent()).toBe('declined');
    expect(window['ga-disable-G-ABC123']).toBe(true);
    const before = window.dataLayer?.length;
    sendMarketingPageView('/pricing', 'en');
    expect(window.dataLayer).toHaveLength(before ?? 0);
    expect(initializeMarketingAnalytics(GA4_TARGET)).toBe(false);
  });

  it('keeps acceptance unknown if its write fails rather than using an older saved acceptance', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage is full', 'QuotaExceededError');
    });

    expect(() => persistMarketingAnalyticsConsent('accepted')).not.toThrow();
    expect(readMarketingAnalyticsConsent()).toBe('pending');
    expect(initializeMarketingAnalytics(GA4_TARGET)).toBe(false);
  });

  it('retries failed withdrawal cleanup before accepting so an old journey cannot reappear', () => {
    window.localStorage.setItem(FIRST_PUBLISH_CONTEXT_KEY, 'earlier-journey');
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('Storage writes denied', 'SecurityError');
    });

    expect(() => persistMarketingAnalyticsConsent('declined')).not.toThrow();
    expect(readMarketingAnalyticsConsent()).toBe('declined');
    expect(() => persistMarketingAnalyticsConsent('accepted')).not.toThrow();
    expect(readMarketingAnalyticsConsent()).toBe('pending');
    expect(window.localStorage.getItem(MARKETING_ANALYTICS_CONSENT_KEY)).toBe('declined');

    remove.mockRestore();
    persistMarketingAnalyticsConsent('accepted');
    expect(readMarketingAnalyticsConsent()).toBe('accepted');
    expect(window.localStorage.getItem(FIRST_PUBLISH_CONTEXT_KEY)).toBeNull();
  });

  it('allows refusal when session storage enumeration throws and keeps pending events withdrawn', () => {
    sendMarketingAnalyticsEvent('first_publish_landing_viewed', {
      entry_point: 'organic_content',
      intent: 'first_publish',
      source: 'docker_compose_guide',
    });
    const session = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('Session storage denied', 'SecurityError');
    });

    expect(() => persistMarketingAnalyticsConsent('declined')).not.toThrow();
    expect(readMarketingAnalyticsConsent()).toBe('declined');
    session.mockRestore();
    persistMarketingAnalyticsConsent('accepted');
    initializeMarketingAnalytics(GTM_TARGET);
    expect(gtmMarketingEvents()).toEqual([]);
  });
});
