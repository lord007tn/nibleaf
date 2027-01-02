import { aiSelectionSchema } from '@nibleaf/shared/ai';
import { MAX_ASSET_UPLOAD_BYTES } from '@nibleaf/shared/constants';
import { isPublicEmailProvider } from '@nibleaf/shared/email-providers';
import { HELP_PANEL_MAX_ORIGINS } from '@nibleaf/shared/help-panel';
import { normalizeEmailDomain } from '@nibleaf/shared/join-links';
import { LANGUAGE_CATALOG } from '@nibleaf/shared/languages';
import { MCP_KEY_PRESETS, MCP_SCOPES } from '@nibleaf/shared/mcp';
import { isProjectHostnameAllowed } from '@nibleaf/shared/project-hostname';
import { MAX_REDIRECT_RULES, validateRedirectGraph } from '@nibleaf/shared/redirects';
import { z } from 'zod';
import { supportActionUrlSchema, webActionUrlSchema } from './action-urls';
import { AI_CHAT_LIMITS } from './ai-chat';
import { isSafeInlineAssetContentType, normalizeAssetContentType } from './assets';
import { SEARCH_QUERY_MAX_LENGTH } from './search';
import { themeConfigSchema } from './themes';

export {
  MAX_REDIRECT_CHAIN_LENGTH,
  MAX_REDIRECT_RULES,
  normalizeRedirectPath,
  type RedirectPair,
  type RedirectValidationIssue,
  resolveRedirectTarget,
  validateRedirectGraph,
} from '@nibleaf/shared/redirects';
export { supportActionUrlSchema, webActionUrlSchema } from './action-urls';
export {
  addonConfigSchemas,
  addonIdParam,
  addonIdSchema,
  type ListProjectAddonAuditQuery,
  listProjectAddonAuditQuery,
  type MutateProjectAddonBody,
  mutateProjectAddonBody,
  parseAddonConfig,
  type UpdateProjectAddonBody,
  updateProjectAddonBody,
} from './addons';
export {
  inferSafeInlineAssetContentType,
  isSafeInlineAssetContentType,
  normalizeAssetContentType,
  SAFE_INLINE_ASSET_CONTENT_TYPES,
  safeInlineAssetContentType,
} from './assets';
export {
  type CreateIntegrationDeleteConfirmationBody,
  type CreateProjectIntegrationBody,
  configurableIntegrationProviderIdSchema,
  createIntegrationDeleteConfirmationBody,
  createProjectIntegrationBody,
  type DeleteProjectIntegrationBody,
  deleteProjectIntegrationBody,
  type IntegrationRevisionBody,
  integrationConnectionSummarySchema,
  integrationProviderIdSchema,
  integrationRevisionBody,
  type UpdateProjectIntegrationBody,
  updateProjectIntegrationBody,
  type VerifyProjectIntegrationBody,
  verifyProjectIntegrationBody,
} from './integrations';
export { SEARCH_QUERY_MAX_LENGTH } from './search';
export {
  parseThemeTemplate,
  type ThemeImportBody,
  type ThemeTemplateParseResult,
  themeConfigSchema,
  themeImportBodySchema,
  themeTemplateV1Schema,
} from './themes';

// ─── Common ─────────────────────────────────────────────────────────────────

export const idParam = z.object({ id: z.string().min(1) });
export const projectIdParam = z.object({ projectId: z.string().min(1) });

export const paginationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().optional(),
});
export type PaginationQuery = z.infer<typeof paginationQuery>;

const hexColor = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, 'Must be a hex color like #5546e8');

// Reject dangerous URL schemes so config URLs that render as clickable links
// (navbar/footer/banner/CTA) can't carry a javascript:/data:/vbscript: payload.
// A blocklist (not an allowlist) keeps http(s)/relative/mailto/tel values valid
// and existing configs from failing validation on their next save.
const url = z
  .string()
  .max(500)
  .refine((v) => !/^\s*(?:javascript|data|vbscript):/i.test(v), { message: 'Unsupported URL scheme.' });
const navLink = z.object({ label: z.string().max(80), href: url, external: z.boolean().optional() }).strict();
const navAnchor = z.object({ label: z.string().max(80), href: url, icon: z.string().max(40).optional(), external: z.boolean().optional() }).strict();

const redirectsSchema = z
  .array(z.object({ from: z.string().max(300), to: z.string().max(300), generated: z.boolean().optional() }).strict())
  .max(MAX_REDIRECT_RULES)
  .superRefine((redirects, ctx) => {
    for (const graphIssue of validateRedirectGraph(redirects).issues) {
      const index = graphIssue.rowIndexes[0] ?? 0;
      ctx.addIssue({ code: 'custom', message: graphIssue.message, path: [index, graphIssue.field ?? 'to'] });
    }
  });
const kvPair = z.object({ key: z.string().max(80), value: z.string().max(500) }).strict();

export const SEARCH_MAX_RESULTS = { default: 12, min: 1, max: 50 } as const;

/** Where readers can get human help when the docs do not answer. */
export const aiSupportUrlSchema = supportActionUrlSchema;

export const aiStarterQuestionsSchema = z
  .array(z.string().trim().min(AI_CHAT_LIMITS.starterQuestionMin).max(AI_CHAT_LIMITS.starterQuestionMax))
  .max(AI_CHAT_LIMITS.starterQuestionsMax);

/** Resolved, provider-neutral controls used by both the dashboard and MCP.
 * `placeholder` deliberately has no default here: the published UI falls back
 * to its active-language Paraglide copy when the project has not authored one. */
const searchConfigurationFields = {
  maxResults: z.number().int().min(SEARCH_MAX_RESULTS.min).max(SEARCH_MAX_RESULTS.max),
  filtersEnabled: z.boolean(),
  versionFilterEnabled: z.boolean(),
  aiAnswers: z.boolean(),
  aiProvider: aiSelectionSchema,
  /** Save reader questions/answers (redacted, retention-bounded) for the AI
   * conversations dashboard. Visitor consent still applies per request. */
  aiConversationCapture: z.boolean(),
  /** Suggested first questions in the site's default language. */
  aiStarterQuestions: aiStarterQuestionsSchema,
  hotkey: z.enum(['cmdk', 'slash']),
};

export const searchConfigurationSchema = z
  .object({
    maxResults: searchConfigurationFields.maxResults.default(SEARCH_MAX_RESULTS.default),
    filtersEnabled: searchConfigurationFields.filtersEnabled.default(true),
    versionFilterEnabled: searchConfigurationFields.versionFilterEnabled.default(true),
    aiAnswers: searchConfigurationFields.aiAnswers.default(false),
    aiProvider: searchConfigurationFields.aiProvider.default('instance'),
    aiConversationCapture: searchConfigurationFields.aiConversationCapture.default(true),
    aiStarterQuestions: searchConfigurationFields.aiStarterQuestions.default([]),
    aiSupportUrl: aiSupportUrlSchema.optional(),
    hotkey: searchConfigurationFields.hotkey.default('cmdk'),
    placeholder: z.string().trim().max(80).optional(),
  })
  .strict();
export type SearchConfiguration = z.infer<typeof searchConfigurationSchema>;

/** A settings mutation is partial: only the fields sent change. It is built
 * from the fields without their defaults, because Zod 4 applies `.default()`
 * inside `.partial()`, which would reset every omitted setting. `null` clears
 * authored placeholder copy (each language returns to its localized default)
 * and the support link. */
export const updateProjectSearchConfigurationBody = z
  .object(searchConfigurationFields)
  .partial()
  .extend({ placeholder: z.string().trim().max(80).nullable().optional(), aiSupportUrl: aiSupportUrlSchema.nullable().optional() })
  .strict();
export type UpdateProjectSearchConfigurationBody = z.infer<typeof updateProjectSearchConfigurationBody>;

export const searchIndexDiagnosticsQuery = z
  .object({
    cursor: z.string().min(1).max(500).optional(),
    limit: z.coerce.number().int().min(1).max(25).default(10),
  })
  .strict();
export type SearchIndexDiagnosticsQuery = z.infer<typeof searchIndexDiagnosticsQuery>;

export const searchConfigurationResultSchema = z
  .object({
    configuration: searchConfigurationSchema.extend({ placeholder: z.string().nullable() }),
    constraints: z.object({ maxResults: z.object({ default: z.number(), min: z.number(), max: z.number() }).strict() }).strict(),
  })
  .strict();
export type SearchConfigurationResult = z.infer<typeof searchConfigurationResultSchema>;

const searchIndexSampleSchema = z
  .object({
    pointId: z.string(),
    pageId: z.string(),
    ordinal: z.number().int().nonnegative(),
    language: z.string(),
    versionSlug: z.string(),
    status: z.enum(['indexed', 'stale', 'failed']),
    errorCode: z.string().max(80).optional(),
  })
  .strict();
const searchIndexIssueSchema = searchIndexSampleSchema.omit({ pointId: true, status: true }).extend({
  status: z.enum(['stale', 'failed']),
});

export const searchIndexDiagnosticsResultSchema = z
  .object({
    availability: z
      .object({
        configured: z.boolean(),
        reason: z.enum(['not_configured', 'not_published', 'provider_unavailable']).nullable(),
      })
      .strict(),
    health: z.enum(['ready', 'indexing', 'stale', 'failed', 'empty', 'unavailable']),
    runtime: z.enum(['legacy', 'shadow', 'hybrid']),
    index: z
      .object({
        logicalId: z.string(),
        schemaVersion: z.string(),
        revisionId: z.string().nullable(),
        deploymentVersion: z.number().int().nullable(),
        embeddingModel: z.string(),
        vectorSize: z.number().int().positive(),
      })
      .strict(),
    corpus: z
      .object({
        chunks: z.number().int().nonnegative().nullable(),
        pages: z.number().int().nonnegative().nullable(),
        languages: z.array(z.object({ code: z.string(), count: z.number().int().nonnegative() }).strict()).max(100),
        versions: z.array(z.object({ slug: z.string(), count: z.number().int().nonnegative() }).strict()).max(100),
        distributionTruncated: z.object({ languages: z.boolean(), versions: z.boolean() }).strict(),
      })
      .strict(),
    latestRun: z
      .object({
        id: z.string(),
        status: z.enum(['PENDING', 'RUNNING', 'READY', 'FAILED', 'DISABLED']),
        startedAt: z.string().nullable(),
        completedAt: z.string().nullable(),
        counts: z
          .object({
            expected: z.number().int().nonnegative(),
            indexed: z.number().int().nonnegative(),
            embedded: z.number().int().nonnegative(),
            reused: z.number().int().nonnegative(),
            unchanged: z.number().int().nonnegative(),
            metadataUpdated: z.number().int().nonnegative(),
            deleted: z.number().int().nonnegative(),
            stale: z.number().int().nonnegative(),
            failed: z.number().int().nonnegative(),
          })
          .strict(),
        errorCode: z.string().nullable(),
      })
      .strict()
      .nullable(),
    samples: z.object({ items: z.array(searchIndexSampleSchema).max(25), nextCursor: z.string().nullable(), hasMore: z.boolean() }).strict(),
    issues: z
      .object({
        staleCount: z.number().int().nonnegative(),
        failedCount: z.number().int().nonnegative(),
        items: z.array(searchIndexIssueSchema).max(25),
      })
      .strict(),
  })
  .strict();
export type SearchIndexDiagnosticsResult = z.infer<typeof searchIndexDiagnosticsResultSchema>;

/**
 * Full per-project site configuration. Every section is optional so the client
 * can PATCH one section at a time; the server deep-merges into Project.config.
 * Bounded + strict to keep the JSON blob safe and small.
 */
export const projectConfigSchema = z
  .object({
    visibility: z.enum(['public', 'private']).optional(),
    branding: z
      .object({
        logoLight: url.nullable().optional(),
        logoDark: url.nullable().optional(),
        favicon: url.nullable().optional(),
        logoHref: url.nullable().optional(),
      })
      .strict()
      .optional(),
    styling: z
      .object({
        primaryColor: hexColor.optional(),
        theme: z.enum(['light', 'dark', 'system']).optional(),
        radius: z.enum(['sharp', 'rounded', 'pill']).optional(),
      })
      .strict()
      .optional(),
    theme: themeConfigSchema.optional(),
    typography: z
      .object({
        headingFont: z.string().max(60).optional(),
        bodyFont: z.string().max(60).optional(),
        codeFont: z.string().max(60).optional(),
        baseSize: z.enum(['14', '15', '16', '17', '18']).optional(),
        // Reading rhythm (shadcn typeset): line height and block spacing for
        // rendered doc content. Discrete steps keep every combination readable.
        leading: z.enum(['1.5', '1.6', '1.75', '1.9', '2']).optional(),
        flow: z.enum(['0.75', '1', '1.25', '1.5', '2']).optional(),
      })
      .strict()
      .optional(),
    navbar: z
      .object({
        ctaLabel: z.string().max(60).optional(),
        ctaUrl: url.optional(),
        links: z.array(navLink).max(20).optional(),
        // Top-level tabs (a secondary nav row) and pinned sidebar anchors —
        // Mintlify-style IA primitives for larger docs.
        tabs: z.array(navLink).max(10).optional(),
        anchors: z.array(navAnchor).max(12).optional(),
        showSearch: z.boolean().optional(),
        // Opt-in built-in "Changelog" navbar link (localized label, links to the
        // auto-generated releases page). Off by default — not every product
        // wants a public changelog.
        changelog: z.boolean().optional(),
      })
      .strict()
      .optional(),
    footer: z
      .object({
        copyright: z.string().max(200).optional(),
        github: url.optional(),
        x: url.optional(),
        linkedin: url.optional(),
        // "Made with Nibleaf" badge on published sites — default ON; explicit
        // false hides it (free during beta; may become a paid perk later).
        madeWithBadge: z.boolean().optional(),
      })
      .strict()
      .optional(),
    banner: z
      .object({
        enabled: z.boolean().optional(),
        message: z.string().max(300).optional(),
        linkLabel: z.string().max(80).optional(),
        linkUrl: url.optional(),
        dismissible: z.boolean().optional(),
      })
      .strict()
      .optional(),
    seo: z
      .object({
        metaTitle: z.string().max(160).optional(),
        metaDescription: z.string().max(320).optional(),
        socialImage: url.optional(),
        allowIndex: z.boolean().optional(),
      })
      .strict()
      .optional(),
    search: z
      .object({
        provider: z.enum(['builtin', 'algolia', 'typesense']).optional(),
        placeholder: z.string().max(80).optional(),
        hotkey: z.enum(['cmdk', 'slash']).optional(),
        maxResults: z.number().int().min(SEARCH_MAX_RESULTS.min).max(SEARCH_MAX_RESULTS.max).optional(),
        filtersEnabled: z.boolean().optional(),
        versionFilterEnabled: z.boolean().optional(),
        aiAnswers: z.boolean().optional(),
        aiProvider: aiSelectionSchema.optional(),
        aiConversationCapture: z.boolean().optional(),
        aiStarterQuestions: aiStarterQuestionsSchema.optional(),
        aiSupportUrl: aiSupportUrlSchema.optional(),
      })
      .strict()
      .optional(),
    addons: z
      .object({
        feedback: z.boolean().optional(),
        feedbackPlacement: z.enum(['after-content', 'after-navigation']).optional(),
        feedbackPresentation: z.enum(['compact', 'card']).optional(),
        editSuggestions: z.boolean().optional(),
        issueLinks: z.boolean().optional(),
        ciChecks: z.boolean().optional(),
        brokenLinks: z.boolean().optional(),
        grammarLinter: z.boolean().optional(),
        previewDeployments: z.boolean().optional(),
        editUrl: webActionUrlSchema.optional(),
        issueUrl: webActionUrlSchema.optional(),
        helpPanel: z
          .object({ allowedOrigins: z.array(z.string()).max(HELP_PANEL_MAX_ORIGINS) })
          .strict()
          .optional(),
        consentBanner: z
          .object({
            enabled: z.boolean(),
            placement: z.enum(['bottom-start', 'bottom-center', 'bottom-end']),
            presentation: z.enum(['compact', 'comfortable']),
            buttonLayout: z.enum(['inline', 'stacked']),
            privacyPolicyUrl: z
              .url()
              .refine((url) => ['http:', 'https:'].includes(new URL(url).protocol))
              .optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    analytics: z
      .object({
        ga4: z.string().max(40).optional(),
        plausible: z.string().max(120).optional(),
        cookieConsent: z.boolean().optional(),
        /** Built-in analytics remains content-minimized. Campaign dimensions
         * and raw public search terms each require an explicit project opt-in. */
        campaignDimensions: z.boolean().optional(),
        storePublicSearchTerms: z.boolean().optional(),
      })
      .strict()
      .optional(),
    redirects: redirectsSchema.optional(),
    variables: z.array(kvPair).max(100).optional(),
  })
  .strict();
export type ProjectConfig = z.infer<typeof projectConfigSchema>;

/** Project settings that remain owned by the generic config endpoint. Add-on
 * state/config and the legacy cookie-consent projection are action-owned and
 * cannot be written through this compatibility surface. */
export const projectConfigUpdateSchema = projectConfigSchema.omit({ addons: true }).extend({
  analytics: projectConfigSchema.shape.analytics.unwrap().omit({ cookieConsent: true }).optional(),
});
export type ProjectConfigUpdate = z.infer<typeof projectConfigUpdateSchema>;

// ─── Per-language config (SEO + behaviour overrides) ─────────────────────────

/** Per-language site chrome + SEO defaults. Project name/description live in
 *  ProjectTranslation; `seo` applies to
 *  every page in the language, overriding the project-level SEO and overridden
 *  in turn by a page's own SEO. The chrome sections (`navbar`/`footer`/`banner`/
 *  `search`) mirror the text-bearing parts of `projectConfigSchema` and override
 *  it per language on the published site: object sections merge one level deep
 *  (a language value wins per key), arrays replace wholesale when the language
 *  defines them. Each chrome section is nullable so a PATCH can clear one
 *  override without touching the language's other config. */
export const languageConfigSchema = z
  .object({
    seo: z
      .object({
        metaTitle: z.string().max(160).optional(),
        metaDescription: z.string().max(320).optional(),
        socialImage: url.optional(),
        allowIndex: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** Localized navbar labels/links (CTA URL, search + changelog toggles stay global). */
    navbar: z
      .object({
        ctaLabel: z.string().max(60).optional(),
        links: z.array(navLink).max(20).optional(),
        tabs: z.array(navLink).max(10).optional(),
        anchors: z.array(navAnchor).max(12).optional(),
      })
      .strict()
      .nullable()
      .optional(),
    /** Localized footer copy (social URLs and the badge stay global). */
    footer: z
      .object({
        copyright: z.string().max(200).optional(),
      })
      .strict()
      .nullable()
      .optional(),
    /** Localized announcement banner. */
    banner: z
      .object({
        enabled: z.boolean().optional(),
        message: z.string().max(300).optional(),
        linkLabel: z.string().max(80).optional(),
        linkUrl: url.optional(),
        dismissible: z.boolean().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    /** Localized search field copy (provider/hotkey/limits stay global). */
    search: z
      .object({
        placeholder: z.string().max(80).optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
export type LanguageConfig = z.infer<typeof languageConfigSchema>;

export const projectTranslationSchema = z
  .object({
    name: z.string().max(120).nullable().optional(),
    description: z.string().max(500).nullable().optional(),
  })
  .strict();
export type ProjectTranslationInput = z.infer<typeof projectTranslationSchema>;

// ─── Per-page config (SEO override + behaviour) ──────────────────────────────

export const pageModeEnum = z.enum(['default', 'wide', 'center']);
export type PageMode = z.infer<typeof pageModeEnum>;

/** A single page's overrides: SEO (highest precedence) + layout behaviour. */
export const pageConfigSchema = z
  .object({
    seo: z
      .object({
        metaTitle: z.string().max(160).optional(),
        metaDescription: z.string().max(320).optional(),
        ogImage: url.optional(),
        canonicalUrl: url.optional(),
        noindex: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** Short label shown in the sidebar nav instead of the full title. */
    sidebarTitle: z.string().max(120).optional(),
    /** A short badge shown next to the nav label (Mintlify `tag`, e.g. "New", "Beta"). */
    tag: z.string().max(20).optional(),
    /** Source taxonomy retained by importers and shown on the article. */
    tags: z.array(z.string().min(1).max(40)).max(10).optional(),
    /** Virtual navigation section. Groups sibling pages without changing URLs. */
    category: z.string().max(80).optional(),
    /** Optional icon shown on the virtual category in the published sidebar. */
    categoryIcon: z.string().max(64).optional(),
    /** Stable ordering for virtual categories (lower values appear first). */
    categoryOrder: z.number().int().min(0).max(999).optional(),
    /** Content width on the live site. */
    mode: pageModeEnum.optional(),
    /** Hide the right-hand "On this page" table of contents. */
    hideToc: z.boolean().optional(),
  })
  .strict();
export type PageConfig = z.infer<typeof pageConfigSchema>;

// ─── Project ──────────────────────────────────────────────────────────────—

export const projectSlug = z
  .string()
  .min(1)
  .max(63)
  .refine(
    (slug) => isProjectHostnameAllowed(slug),
    'Use an available address with lowercase letters, numbers, and hyphens. System hostnames and xn-- labels are reserved.',
  );

/** An address in DNS-label form, without the reserved-name rule. Updates use
 *  it because the API judges reservation only when the address changes: a site
 *  keeps an address that was reserved after it was given. */
export const projectSlugFormat = z
  .string()
  .min(1)
  .max(63)
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'Use lowercase letters, numbers, and hyphens.');

export const projectAvailabilityQuery = z
  .object({ organizationId: z.string().min(1).optional(), name: z.string().trim().min(1).max(120), slug: projectSlug.optional() })
  .strict();

export const createProjectBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    language: z.enum(LANGUAGE_CATALOG.map((language) => language.code)).optional(),
    slug: projectSlug.optional(),
    starter: z.enum(['blank', 'product-docs', 'help-center']).optional(),
    description: z.string().max(500).optional(),
    icon: z.string().max(64).optional(),
    /** The organization the website belongs to. Required by current dashboards;
     *  omitted only by a dashboard bundle from before organizations. */
    organizationId: z.string().min(1).max(64).optional(),
  })
  .strict();
export type CreateProjectBody = z.infer<typeof createProjectBody>;

export const updateProjectBody = z
  .object({
    name: z.string().min(1).max(120).optional(),
    slug: projectSlugFormat.optional(),
    description: z.string().max(500).nullable().optional(),
    icon: z.string().max(64).nullable().optional(),
    config: projectConfigUpdateSchema.optional(),
  })
  .strict();
export type UpdateProjectBody = z.infer<typeof updateProjectBody>;

// ─── OpenAPI reference ──────────────────────────────────────────────────────

const repositoryFilePath = z
  .string()
  .min(1)
  .max(500)
  .refine((value) => {
    const slashPath = value.trim().replace(/\\/g, '/');
    const parts = slashPath.split('/').filter(Boolean);
    return !slashPath.startsWith('/') && !/^[A-Za-z]:/.test(slashPath) && parts.every((part) => part !== '.' && part !== '..');
  }, 'OpenAPI file path must stay inside the repository.');

export const openApiSourceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('upload'), content: z.string().min(1).max(5_000_000) }).strict(),
  z
    .object({
      type: z.literal('url'),
      url: z
        .url()
        .max(1000)
        .refine((value) => ['http:', 'https:'].includes(new URL(value).protocol), 'OpenAPI URL must use http(s).')
        .refine((value) => {
          const parsed = new URL(value);
          return !(parsed.username || parsed.password);
        }, 'OpenAPI URL must not include embedded credentials.'),
    })
    .strict(),
  z.object({ type: z.literal('repository'), path: repositoryFilePath }).strict(),
]);
export type OpenApiSourceInput = z.infer<typeof openApiSourceSchema>;

/** Replace the draft API reference after the server has fetched and validated
 *  its source. `path` is a single stable site segment so it cannot shadow page
 *  trees or machine endpoints. */
export const upsertOpenApiBody = z
  .object({
    title: z.string().trim().min(1).max(120),
    path: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'Use lowercase letters, numbers, and hyphens.'),
    source: openApiSourceSchema.optional(),
  })
  .strict();
export type UpsertOpenApiBody = z.infer<typeof upsertOpenApiBody>;

/** Page mentions of a removed or changed API name, to mark as intentional or to
 *  remove the mark from. Always named one by one: nothing covers a whole site. */
export const apiMentionsBody = z
  .object({
    items: z
      .array(z.object({ pageId: z.string().min(1).max(100), changeKey: z.string().regex(/^[a-f0-9]{32}$/) }).strict())
      .min(1)
      .max(200),
  })
  .strict();
export type ApiMentionsBody = z.infer<typeof apiMentionsBody>;

// ─── Languages ───────────────────────────────────────────────────────────────

export const textDirectionEnum = z.enum(['LTR', 'RTL']);
export type TextDirection = z.infer<typeof textDirectionEnum>;

const languageTag = z
  .string()
  .trim()
  .min(2)
  .max(35)
  .refine((value) => {
    try {
      return Intl.getCanonicalLocales(value).length === 1;
    } catch {
      return false;
    }
  }, 'Use a valid BCP-47 code like "en", "pt-BR", or "zh-Hans-CN"')
  .transform((value) => Intl.getCanonicalLocales(value)[0] as string);

export const createLanguageBody = z.object({
  code: languageTag,
  label: z.string().min(1).max(60),
  direction: textDirectionEnum.optional(),
  isDefault: z.boolean().optional(),
  enabled: z.boolean().optional(),
});
export type CreateLanguageBody = z.infer<typeof createLanguageBody>;

export const updateLanguageBody = z.object({
  label: z.string().min(1).max(60).optional(),
  direction: textDirectionEnum.optional(),
  isDefault: z.boolean().optional(),
  enabled: z.boolean().optional(),
  position: z.number().int().optional(),
  config: languageConfigSchema.nullable().optional(),
  translation: projectTranslationSchema.nullable().optional(),
});
export type UpdateLanguageBody = z.infer<typeof updateLanguageBody>;

// ─── Page ─────────────────────────────────────────────────────────────────—

export const pageKindEnum = z.enum(['PAGE', 'GROUP']);

export const createPageBody = z.object({
  parentId: z.string().nullable().optional(),
  languageId: z.string().optional(),
  branchId: z.string().optional(),
  kind: pageKindEnum.optional(),
  title: z.string().max(200),
  slug: z.string().max(200).optional(),
  icon: z.string().max(64).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  content: z.string().optional(),
  config: pageConfigSchema.nullable().optional(),
  translationKey: z.string().trim().min(1).max(120).nullable().optional(),
  position: z.number().int().optional(),
});
export type CreatePageBody = z.infer<typeof createPageBody>;

export const listPagesQuery = z.object({ languageId: z.string().optional(), branchId: z.string().optional() });
export type ListPagesQuery = z.infer<typeof listPagesQuery>;

// ─── Branch ──────────────────────────────────────────────────────────────────

export const createBranchBody = z.object({
  name: z
    .string()
    .min(1)
    .max(60)
    .regex(/^[A-Za-z0-9._/-]+$/, 'Use letters, numbers, and . _ / -'),
  fromBranchId: z.string().optional(),
});
export type CreateBranchBody = z.infer<typeof createBranchBody>;

/** Promote a version into main. When pages on main changed since the version
 *  was created, promote refuses (409 `branch:main_changed`, with the preview)
 *  unless `confirmPreview` is the `fingerprint` of the preview the writer
 *  reviewed, and that preview is still current. The body is optional: none or
 *  `{}` is a plain promote. */
export const mergeBranchBody = z.object({
  confirmPreview: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type MergeBranchBody = z.infer<typeof mergeBranchBody>;

export const updatePageBody = z.object({
  expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
  parentId: z.string().nullable().optional(),
  title: z.string().max(200).optional(),
  slug: z.string().max(200).optional(),
  icon: z.string().max(64).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  content: z.string().optional(),
  config: pageConfigSchema.nullable().optional(),
  translationKey: z.string().trim().min(1).max(120).nullable().optional(),
  hidden: z.boolean().optional(),
});
export type UpdatePageBody = z.infer<typeof updatePageBody>;

/** Reorder / re-parent pages. An item's `languageId` moves that page, with its
 *  whole subtree, into another language of the same site; omitted, the page
 *  keeps its language. */
export const bulkReorderPagesBody = z.object({
  items: z.array(z.object({ id: z.string(), parentId: z.string().nullable(), position: z.number().int(), languageId: z.string().min(1).optional() })),
  expectedStructureRevision: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export type BulkReorderPagesBody = z.infer<typeof bulkReorderPagesBody>;
export const movePageBody = z.object({
  pageId: z.string().min(1),
  parentId: z.string().min(1).nullable(),
  position: z.union([z.object({ before: z.string().min(1) }), z.object({ after: z.string().min(1) }), z.object({ at: z.enum(['start', 'end']) })]),
  languageId: z.string().min(1).optional(),
  expectedStructureRevision: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export type MovePageBody = z.infer<typeof movePageBody>;
// Prefer the narrow intent when a caller also supplies legacy snapshot fields.
// Existing bulk callers (MCP, imports, page settings) retain their contract.
export const reorderPagesBody = z.union([movePageBody, bulkReorderPagesBody]);
export type ReorderPagesBody = z.infer<typeof reorderPagesBody>;

/** Trash (AUTH-12): the branch whose trashed pages to list (the default branch
 *  when omitted). */
export const listPageTrashQuery = z.object({ branchId: z.string().min(1).optional() });
export type ListPageTrashQuery = z.infer<typeof listPageTrashQuery>;
/** Restore a trashed subtree. With `expectedStructureRevision` (the page tree's
 *  `x-page-structure-revision`) the restore refuses if the tree changed since. */
export const restorePageTrashBody = z.object({
  expectedStructureRevision: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export type RestorePageTrashBody = z.infer<typeof restorePageTrashBody>;

// ─── Deployment (publish) ────────────────────────────────────────────────────

export const createDeploymentBody = z.object({
  reviewedDeploymentId: z.string().min(1).max(200).optional(),
  reviewedStateHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  message: z.string().max(300).optional(),
});
export type CreateDeploymentBody = z.infer<typeof createDeploymentBody>;

// ─── Domain ──────────────────────────────────────────────────────────────—

/** Longest pasted value worth reading; a full URL to a custom domain is far shorter. */
const MAX_DOMAIN_INPUT_LENGTH = 2048;

/** A hostname of dot-separated DNS labels (`docs.example.com`), lower case and punycoded. */
export const DOMAIN_NAME_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Reduce what someone pastes into a "custom domain" field to the bare hostname:
 * `  HTTPS://Docs.Example.com:443/help?x#y ` → `docs.example.com`. Trims the ends,
 * closes up spaces around dots, and strips the scheme, credentials, port, path, query, fragment and trailing dots, and
 * punycodes internationalized names. The result may still be invalid (check it
 * with `DOMAIN_NAME_PATTERN`); the dashboard and the API share this, so what the
 * form shows is exactly what the server stores.
 */
export const normalizeDomainInput = (raw: string): string => {
  // Spaces around a dot are a typo (`docs . example.com`); any other whitespace in
  // the host separates two words, so it is kept for the pattern to reject rather
  // than silently connecting a different domain (`docs example.com` ≠ `docsexample.com`).
  // Splitting on dots and trimming each part closes those spaces up in linear time;
  // the input is capped first because nothing longer can be a valid domain or URL.
  let value = raw
    .slice(0, MAX_DOMAIN_INPUT_LENGTH)
    .trim()
    .split('.')
    .map((part) => part.trim())
    .join('.')
    .toLowerCase();
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^\/\//, '');
  // Trim again: a space before the path (`docs.example.com /help`) is not part of the host.
  value = (value.split(/[/?#\\]/, 1)[0] ?? '').trim();
  // `new URL()` below would drop a tab, CR or LF and join the words.
  if (/\s/.test(value)) return value;
  value = value.slice(value.lastIndexOf('@') + 1);
  value = value.replace(/:\d*$/, '').replace(/\.+$/, '');
  if (value && /[^a-z0-9.-]/.test(value)) {
    try {
      value = new URL(`http://${value}`).hostname.replace(/\.+$/, '');
    } catch {
      // Not a hostname at all; the pattern check reports it.
    }
  }
  return value;
};

export const addDomainBody = z.object({
  domain: z
    .string()
    .transform(normalizeDomainInput)
    .pipe(z.string().min(3).max(253).regex(DOMAIN_NAME_PATTERN, 'Enter a valid domain like docs.example.com')),
});
export type AddDomainBody = z.infer<typeof addDomainBody>;

// ─── Members & invitations ───────────────────────────────────────────────────

/** Every role a member can HOLD (display, filters). Do not use for grants. */
export const memberRoleEnum = z.enum(['owner', 'admin', 'member', 'viewer']);

/** Roles that can be GRANTED via invites and role changes. `owner` is
 *  deliberately excluded at the schema level: a workspace has exactly one
 *  owner, and ownership moves only through the transfer-ownership endpoint. */
export const assignableMemberRoleEnum = z.enum(['admin', 'member', 'viewer']);

export const inviteMemberBody = z.object({
  email: z.email(),
  // Invitations can never carry the owner role — see assignableMemberRoleEnum.
  role: assignableMemberRoleEnum.default('member'),
});
export type InviteMemberBody = z.infer<typeof inviteMemberBody>;

// Role changes can never grant owner — see assignableMemberRoleEnum.
export const updateMemberRoleBody = z.object({ role: assignableMemberRoleEnum });
export type UpdateMemberRoleBody = z.infer<typeof updateMemberRoleBody>;

// ─── Join links ───────────────────────────────────────────────────────────────

/** Create a join link. The role can never be owner (schema) nor exceed the
 *  creator's own role (checked in the action). Every limit is optional. */
export const createJoinLinkBody = z
  .object({
    label: z.string().trim().max(60).optional(),
    role: assignableMemberRoleEnum.default('member'),
    /** Days from now until the link stops working; omit for no expiry. */
    expiresInDays: z.number().int().min(1).max(365).optional(),
    /** How many people can join through it; omit for unlimited. */
    maxUses: z.number().int().min(1).max(10_000).optional(),
    /** Only verified addresses at this exact domain can join (e.g. acme.com). */
    allowedDomain: z
      .string()
      .trim()
      .max(253)
      .transform((value, context) => {
        if (!value) return;
        const domain = normalizeEmailDomain(value);
        if (!domain) {
          context.addIssue({ code: 'custom', message: 'Enter a domain like acme.com' });
          return z.NEVER;
        }
        return domain;
      })
      .optional(),
  })
  .strict();
export type CreateJoinLinkBody = z.infer<typeof createJoinLinkBody>;

/** The ONLY path to the owner role: an owner-guarded transfer that atomically
 *  promotes the target admin and demotes the previous owner(s) to admin. */
export const transferOwnershipBody = z.object({ memberId: z.string().min(1) });
export type TransferOwnershipBody = z.infer<typeof transferOwnershipBody>;

// ─── API keys ─────────────────────────────────────────────────────────────—

const apiKeyScopes = z
  .array(z.enum(MCP_SCOPES))
  .min(1)
  .max(MCP_SCOPES.length)
  .transform((scopes) => [...new Set(scopes)])
  .refine((scopes) => scopes.includes('mcp:connect'), { message: 'MCP API keys require mcp:connect.' });

const apiKeyExpiryDays = z.number().int().min(1).max(365);

// Exactly one of preset/scopes is required; neither silently overrides the other.
const keyPermissions = {
  scopes: apiKeyScopes.optional(),
  preset: z.enum(MCP_KEY_PRESETS).optional(),
  expiresInDays: apiKeyExpiryDays.default(90),
};
const onePermissionSource = (body: { scopes?: unknown; preset?: unknown }) => (body.scopes !== undefined) !== (body.preset !== undefined);
export const createApiKeyBody = z
  .object({ name: z.string().trim().min(1).max(80), ...keyPermissions })
  .refine(onePermissionSource, { message: 'Provide exactly one of preset or scopes.' });
export type CreateApiKeyBody = z.infer<typeof createApiKeyBody>;
export const rotateApiKeyBody = z.object(keyPermissions).refine(onePermissionSource, { message: 'Provide exactly one of preset or scopes.' });
export type RotateApiKeyBody = z.infer<typeof rotateApiKeyBody>;

/** The signed authorization query Better Auth appends to the OAuth pages. */
const oauthQuery = z.string().trim().min(1).max(8192);
export const mcpOAuthAuthorizationQuery = z.object({ oauthQuery });
export const createMcpOAuthGrantBody = z.object({
  oauthQuery,
  projectId: z.string().trim().min(1).max(64),
  preset: z.enum(MCP_KEY_PRESETS),
});
export type CreateMcpOAuthGrantBody = z.infer<typeof createMcpOAuthGrantBody>;

// ─── Assets ──────────────────────────────────────────────────────────────—

export const presignAssetBody = z.object({
  filename: z.string().min(1).max(255),
  // Assets are served from the dashboard's own origin. Keep the upload surface
  // deliberately small: HTML/SVG served inline here would become stored XSS.
  contentType: z
    .string()
    .trim()
    .min(1)
    .max(150)
    .transform((value) => normalizeAssetContentType(value))
    .refine((value) => isSafeInlineAssetContentType(value), { message: 'Only PNG, JPEG, GIF, WebP, AVIF, and ICO images can be uploaded.' }),
  size: z.number().int().min(1).max(MAX_ASSET_UPLOAD_BYTES),
});
export type PresignAssetBody = z.infer<typeof presignAssetBody>;

export const confirmAssetBody = z.object({
  key: z.string().min(1),
  contentType: z
    .string()
    .trim()
    .min(1)
    .max(150)
    .transform((value) => normalizeAssetContentType(value))
    .refine((value) => isSafeInlineAssetContentType(value), { message: 'Only PNG, JPEG, GIF, WebP, AVIF, and ICO images can be uploaded.' }),
  size: z.number().int().min(1).max(MAX_ASSET_UPLOAD_BYTES),
});
export type ConfirmAssetBody = z.infer<typeof confirmAssetBody>;

// ─── Search & analytics ──────────────────────────────────────────────────────

export const searchQuery = z.object({
  q: z.string().max(SEARCH_QUERY_MAX_LENGTH).default(''),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
export type SearchQuery = z.infer<typeof searchQuery>;

export const searchAnswerBody = z
  .object({
    q: z.string().trim().min(2).max(500),
    lang: z.string().trim().min(2).max(35).optional(),
    version: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export const analyticsRangeEnum = z.enum(['24h', '7d', '30d', '90d']);
export type AnalyticsRange = z.infer<typeof analyticsRangeEnum>;
export const analyticsQuery = z.object({
  range: analyticsRangeEnum.default('7d'),
  timezone: z.string().trim().min(1).max(64).default('UTC'),
});
export type AnalyticsQuery = z.infer<typeof analyticsQuery>;

/** Docs-owner insights: a preset or a custom inclusive day range (in `timezone`),
 * optionally compared with the equally long period immediately before it. */
const analyticsInsightsBase = z.object({
  range: z.enum(['24h', '7d', '30d', '90d', 'custom']).default('30d'),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  timezone: z.string().trim().min(1).max(64).default('UTC'),
  compare: z.enum(['previous', 'none']).default('previous'),
});
const MAX_INSIGHTS_RANGE_DAYS = 366;
const refineInsightsRange = (value: { range: string; from?: string; to?: string }, ctx: z.RefinementCtx) => {
  if (value.range !== 'custom') return;
  if (!(value.from && value.to)) {
    ctx.addIssue({ code: 'custom', message: 'A custom range needs both from and to.', path: ['from'] });
    return;
  }
  const days = (Date.parse(value.to) - Date.parse(value.from)) / 86_400_000;
  if (days < 0) ctx.addIssue({ code: 'custom', message: 'from must not be after to.', path: ['from'] });
  if (days >= MAX_INSIGHTS_RANGE_DAYS) ctx.addIssue({ code: 'custom', message: 'A custom range can span at most 366 days.', path: ['to'] });
};
export const analyticsInsightsQuery = analyticsInsightsBase.superRefine(refineInsightsRange);
export type AnalyticsInsightsQuery = z.infer<typeof analyticsInsightsQuery>;
export const analyticsPageInsightsQuery = analyticsInsightsBase
  .extend({ path: z.string().trim().max(512).default('') })
  .superRefine(refineInsightsRange);
export type AnalyticsPageInsightsQuery = z.infer<typeof analyticsPageInsightsQuery>;

export const trackEventBody = z.object({
  type: z.enum(['pageview', 'search', 'feedback']).default('pageview'),
  path: z.string().max(512).optional(),
  referrer: z.string().max(512).optional(),
  query: z.string().max(200).optional(),
  sessionId: z.string().max(64).optional(),
  language: z.string().max(35).optional(),
});
export type TrackEventBody = z.infer<typeof trackEventBody>;

// ─── Dedicated private-reader access ────────────────────────────────────────

export const projectAccessModeBody = z.object({ mode: z.enum(['PUBLIC', 'WORKSPACE', 'READERS']) }).strict();
export type ProjectAccessModeBody = z.infer<typeof projectAccessModeBody>;

export const createAudienceBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500).optional(),
    /** Empty/null page scope means the entire site. */
    pageIds: z.array(z.string().min(1)).max(500).optional(),
  })
  .strict();
export type CreateAudienceBody = z.infer<typeof createAudienceBody>;

export const updateAudienceBody = createAudienceBody.partial();
export type UpdateAudienceBody = z.infer<typeof updateAudienceBody>;

export const inviteReaderBody = z
  .object({
    email: z.string().trim().toLowerCase().email().max(320),
    name: z.string().trim().min(1).max(120).optional(),
    /** Empty or absent: the whole site. */
    audienceIds: z.array(z.string().min(1)).max(100).optional(),
  })
  .strict();
export type InviteReaderBody = z.infer<typeof inviteReaderBody>;

/** Invite up to 100 readers at once, to the whole site unless audiences are given. */
export const inviteReadersBody = z
  .object({
    emails: z.array(z.string().trim().toLowerCase().email().max(320)).min(1).max(100),
    audienceIds: z.array(z.string().min(1)).max(100).optional(),
  })
  .strict();
export type InviteReadersBody = z.infer<typeof inviteReadersBody>;

/** A bare email domain such as `example.com` (lowercase, no `@`, at least one dot). */
export const readerEmailDomain = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) => value.replace(/^@/, ''))
  .pipe(
    z
      .string()
      .max(253)
      .regex(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
      // Anyone can sign up at a public provider, so allowing one would open a
      // private site to everyone.
      .superRefine((value, ctx) => {
        if (isPublicEmailProvider(value)) {
          ctx.addIssue({
            code: 'custom',
            message: `${value} is a public email provider; anyone could sign up. Invite people individually instead.`,
          });
        }
      }),
  );
export const readerEmailDomainsBody = z.object({ domains: z.array(readerEmailDomain).max(20) }).strict();
export type ReaderEmailDomainsBody = z.infer<typeof readerEmailDomainsBody>;

/** The emergency revocation the Admin reviewed before restoring its readers, and how many they saw. */
export const emergencyRestoreBody = z.object({ emergencyId: z.string().min(1).max(64), readers: z.number().int().positive() }).strict();
export type EmergencyRestoreBody = z.infer<typeof emergencyRestoreBody>;

export const updateReaderBody = z
  .object({
    name: z.string().trim().min(1).max(120).nullable().optional(),
    audienceIds: z.array(z.string().min(1)).min(1).max(100).optional(),
  })
  .strict();
export type UpdateReaderBody = z.infer<typeof updateReaderBody>;

const publicJwk = z
  .object({
    kty: z.string().min(1),
    kid: z.string().min(1).optional(),
    use: z.string().optional(),
    alg: z.string().optional(),
  })
  .passthrough()
  .refine((key) => !['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'priv', 'k'].some((field) => field in key), 'JWKS must contain public keys only');

export const jwtAccessConfigBody = z
  .object({
    enabled: z.boolean(),
    issuer: z.string().trim().url().max(2048),
    audience: z.string().trim().min(1).max(500),
    jwksUrl: z.string().trim().url().max(2048).nullable().optional(),
    publicJwks: z
      .object({ keys: z.array(publicJwk).min(1).max(20) })
      .strict()
      .nullable()
      .optional(),
    subjectClaim: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,80}$/)
      .default('sub'),
    emailClaim: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,80}$/)
      .default('email'),
    nameClaim: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,80}$/)
      .default('name'),
    groupsClaim: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,80}$/)
      .default('groups'),
    /** Maps an IdP claim value to an audience id. */
    claimMapping: z.record(z.string().min(1).max(200), z.string().min(1)).default({}),
    sessionTtlMinutes: z.number().int().min(5).max(43_200).default(480),
    maxTokenAgeSeconds: z.number().int().min(30).max(3600).default(300),
    clockToleranceSecs: z.number().int().min(0).max(300).default(30),
  })
  .strict()
  .refine((value) => Boolean(value.jwksUrl) !== Boolean(value.publicJwks), 'Provide exactly one of jwksUrl or publicJwks')
  .refine((value) => !value.jwksUrl || new URL(value.jwksUrl).protocol === 'https:', 'JWKS URL must use HTTPS');
export type JwtAccessConfigBody = z.infer<typeof jwtAccessConfigBody>;

export const readerActivationQuery = z.object({ token: z.string().min(32).max(512) }).strict();
export const readerJwtHandoffBody = z.object({ token: z.string().min(32).max(32_768), redirect: z.string().max(2048).optional() }).strict();
/** Accept a reader invitation from the site page (a click, so mail scanners that open links can't use it up). */
export const readerInvitationAcceptBody = z.object({ token: z.string().min(32).max(512) }).strict();
/** Ask for a one-time sign-in code for a private published site. */
export const siteSignInStartBody = z
  .object({ email: z.string().trim().toLowerCase().email().max(320), lang: z.string().trim().min(2).max(35).optional() })
  .strict();
export type SiteSignInStartBody = z.infer<typeof siteSignInStartBody>;
/** Exchange the emailed code for a session on the published site. */
export const siteSignInVerifyBody = z
  .object({
    email: z.string().trim().toLowerCase().email().max(320),
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/),
  })
  .strict();
export type SiteSignInVerifyBody = z.infer<typeof siteSignInVerifyBody>;
/** Ask a private site's Admins for access from its sign-in screen. */
export const readerAccessRequestBody = z
  .object({
    email: z.string().trim().toLowerCase().email().max(320),
    name: z.string().trim().max(120).optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export type ReaderAccessRequestBody = z.infer<typeof readerAccessRequestBody>;
/** Turn access requests from the sign-in screen on or off. */
export const readerAccessRequestsSettingBody = z.object({ enabled: z.boolean() }).strict();
export type ReaderAccessRequestsSettingBody = z.infer<typeof readerAccessRequestsSettingBody>;

// ─── Comments ────────────────────────────────────────────────────────────────

/** Figma-style anchor: the block/selection a comment is attached to. `quote` (the
 *  anchored text) is the durable locator; from/to are creation-time position hints. */
export const commentAnchor = z
  .object({
    quote: z.string().max(2000),
    from: z.number().int().nonnegative().optional(),
    to: z.number().int().nonnegative().optional(),
  })
  .strict();
export type CommentAnchor = z.infer<typeof commentAnchor>;

export const createCommentBody = z.object({
  body: z.string().min(1).max(4000),
  pageId: z.string().nullable().optional(),
  anchor: commentAnchor.nullable().optional(),
});
export type CreateCommentBody = z.infer<typeof createCommentBody>;

export const resolveCommentBody = z.object({ resolved: z.boolean() });
export type ResolveCommentBody = z.infer<typeof resolveCommentBody>;

export const listCommentsQuery = z.object({ pageId: z.string().optional() });
export type ListCommentsQuery = z.infer<typeof listCommentsQuery>;

// ─── AI drafting assistant ─────────────────────────────────────────────────—

export const aiDraftBody = z.object({
  mode: z.enum(['continue', 'rephrase', 'outline', 'summarize']),
  content: z.string().default(''),
  instruction: z.string().max(500).optional(),
});
export type AiDraftBody = z.infer<typeof aiDraftBody>;

// ─── Workspace settings ────────────────────────────────────────────────────—

// Bounded records (key length + count) so the metadata blob stays small even
// though values are free-form. ADMIN-gated, but defense-in-depth all the same.
const boundedRecord = <V extends z.ZodTypeAny>(value: V) =>
  z.record(z.string().max(64), value).refine((r) => Object.keys(r).length <= 50, { message: 'Too many keys.' });

/** Git content source (one-way import). Public GitHub and GitLab repositories are
 *  pulled into pages on demand. `connected` marks it as configured. */
export const gitConfigSchema = z.object({
  provider: z.enum(['github', 'gitlab', 'git']).optional(),
  repo: z
    .string()
    .max(120)
    .regex(/^[\w.-]+(?:\/[\w.-]+)+$/, 'Use the form owner/repo or group/project.')
    .optional(),
  cloneUrl: z
    .url()
    .max(500)
    // z.url() reports a malformed value but does not stop this check, so guard the parse.
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !(url.username || url.password || url.search || url.hash);
    }, 'Clone URL must use http(s) without credentials, query parameters, or fragments.')
    .optional(),
  instanceUrl: z
    .url()
    .max(200)
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !(url.username || url.password || url.search || url.hash);
    }, 'GitLab instance URL must use http(s) without credentials, query parameters, or fragments.')
    .optional(),
  branch: z.string().max(120).optional(),
  path: z
    .string()
    .max(300)
    .refine((value) => {
      const slashPath = value.trim().replace(/\\/g, '/');
      const parts = slashPath.split('/').filter(Boolean);
      return !slashPath.startsWith('/') && !/^[A-Za-z]:/.test(slashPath) && parts.every((part) => part !== '.' && part !== '..');
    }, 'Content path must stay inside the repository.')
    .optional(),
  importBranchId: z.string().max(120).optional(),
  importLanguageId: z.string().max(120).optional(),
  connected: z.boolean().optional(),
  lastImportedAt: z.string().max(40).optional(),
  /** Publish a new deployment automatically after a push-webhook import. */
  autoPublish: z.boolean().optional(),
});
export type GitConfig = z.infer<typeof gitConfigSchema>;

export const updateWorkspaceSettingsBody = z
  .object({
    notifications: boundedRecord(z.boolean()).optional(),
    integrations: boundedRecord(z.unknown()).optional(),
    git: gitConfigSchema.optional(),
    plan: z.string().max(40).optional(),
  })
  .strict();
export type UpdateWorkspaceSettingsBody = z.infer<typeof updateWorkspaceSettingsBody>;

// ─── Notifications (in-app bell inbox) ───────────────────────────────────────

/** Cursor pagination for the notification inbox (`cursor` = last row id). */
export const notificationsListQuery = z.object({ cursor: z.string().max(64).optional(), organizationId: z.string().min(1).max(64).optional() });
export type NotificationsListQuery = z.infer<typeof notificationsListQuery>;

/** Mark specific notifications read (`ids`) or the whole inbox (`all: true`). */
export const markNotificationsReadBody = z
  .object({
    ids: z.array(z.string().max(64)).max(100).optional(),
    all: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.all === true || (value.ids?.length ?? 0) > 0, { message: 'Provide notification ids or all: true.' });
export type MarkNotificationsReadBody = z.infer<typeof markNotificationsReadBody>;

// ─── Published export jobs & archival schedules ────────────────────────────

export const exportFormat = z.enum(['MARKDOWN', 'PDF', 'STATIC_HTML']);
export type ExportFormatInput = z.infer<typeof exportFormat>;

export const createExportBody = z
  .object({
    formats: z
      .array(exportFormat)
      .min(1)
      .max(3)
      .transform((formats) => [...new Set(formats)]),
  })
  .strict();
export type CreateExportBody = z.infer<typeof createExportBody>;

export const createExportScheduleBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    formats: z
      .array(exportFormat)
      .min(1)
      .max(3)
      .transform((formats) => [...new Set(formats)]),
    cadence: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']),
    timezone: z
      .string()
      .min(1)
      .max(80)
      .refine((timezone) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: timezone }).format();
          return true;
        } catch {
          return false;
        }
      }, 'Use a valid IANA timezone, for example Africa/Lagos.'),
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59),
    weekday: z.number().int().min(0).max(6).optional(),
    monthday: z.number().int().min(1).max(31).optional(),
    retentionCount: z.number().int().min(1).max(100).default(12),
    retentionDays: z.number().int().min(1).max(3650).default(90),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.cadence === 'WEEKLY' && value.weekday === undefined) {
      ctx.addIssue({ code: 'custom', path: ['weekday'], message: 'weekday is required for weekly schedules.' });
    }
    if (value.cadence === 'MONTHLY' && value.monthday === undefined) {
      ctx.addIssue({ code: 'custom', path: ['monthday'], message: 'monthday is required for monthly schedules.' });
    }
  });
export type CreateExportScheduleBody = z.infer<typeof createExportScheduleBody>;

export const updateExportScheduleBody = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    enabled: z.boolean().optional(),
    retentionCount: z.number().int().min(1).max(100).optional(),
    retentionDays: z.number().int().min(1).max(3650).optional(),
  })
  .strict();
export type UpdateExportScheduleBody = z.infer<typeof updateExportScheduleBody>;

// ─── Admin panel ────────────────────────────────────────────────────────────

/** Set a user's platform role from the internal admin panel. */
export const adminSetRoleBody = z.object({ role: z.enum(['user', 'admin']) }).strict();
export type AdminSetRoleBody = z.infer<typeof adminSetRoleBody>;

// ─── Content importers ───────────────────────────────────────────────────────
// One-way imports from other documentation systems into a project's pages.
// Each importer source gets its own request schema here; the import summaries
// they return are plain server responses (not validated request bodies).

const importSourceUrl = z
  .url()
  .max(2048)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  });

/** Import a public Mintlify docs repo from GitHub (docs.json or legacy mint.json). */
export const mintlifyImportBody = z
  .object({
    repo: z
      .string()
      .max(120)
      .regex(/^[\w.-]+\/[\w.-]+$/, 'Use the form owner/repo.'),
    branch: z.string().max(120).optional(),
    sourceUrl: importSourceUrl.optional(),
    replaceExisting: z.boolean().optional(),
  })
  .strict();
export type MintlifyImportBody = z.infer<typeof mintlifyImportBody>;

/** Import a public GitBook Git Sync repo from GitHub (.gitbook.yaml + SUMMARY.md).
 *  `path` selects one space's directory in a repo that syncs several spaces. */
export const gitbookImportBody = z
  .object({
    repo: z
      .string()
      .max(120)
      .regex(/^[\w.-]+\/[\w.-]+$/, 'Use the form owner/repo.'),
    branch: z.string().max(120).optional(),
    sourceUrl: importSourceUrl.optional(),
    path: z
      .string()
      .trim()
      .max(200)
      .regex(/^(?!.*(?:^|\/)\.\.(?:\/|$))[\w ./-]*$/, 'Use a folder path inside the repository, such as docs/guides.')
      .optional(),
    replaceExisting: z.boolean().optional(),
    /** From a preview: import this commit, and only with the previewed options, draft and default language. */
    expected: z
      .object({
        revision: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
        draft: z.string().regex(/^[0-9a-f]{64}$/),
        language: z.string().min(1).max(64),
        // Previews made before this existed have none: the import answers those with a conflict that asks for a new preview.
        options: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type GitbookImportBody = z.infer<typeof gitbookImportBody>;

/** Preview a GitBook import: the import's own fields, writing nothing. */
export const gitbookRehearsalBody = gitbookImportBody.omit({ expected: true });
export type GitbookRehearsalBody = z.infer<typeof gitbookRehearsalBody>;

/** A Ghost JSON export posted as the request body. The export is a large,
 *  loosely-versioned document (`db[0].data.posts` …), so only "is a JSON
 *  object" is enforced here; the importer validates the actual shape. */
export const ghostImportBody = z.record(z.string(), z.unknown());
export type GhostImportBody = z.infer<typeof ghostImportBody>;

// ─── Git push-to-deploy webhook ──────────────────────────────────────────────
// Public endpoint: POST /api/public/git/webhook/:projectId. GitHub requests are
// verified via `X-Hub-Signature-256` (HMAC-SHA256 of the raw body), GitLab via
// the `X-Gitlab-Token` secret header. The secret and sync bookkeeping live in
// the org metadata `git` blob NEXT TO the client-editable GitConfig, but are
// deliberately absent from `gitConfigSchema` so a settings PATCH can never set
// or clear them — the admin-only rotate endpoint and the webhook sync runner
// are the only writers.

export const gitWebhookParams = z.object({ projectId: z.string().min(1).max(120) });
export type GitWebhookParams = z.infer<typeof gitWebhookParams>;

export type GitSyncStatus = 'ok' | 'failed';

/** Full stored shape of `metadata.git`: client-editable fields + server-managed
 *  webhook fields. */
export interface GitConfigStored extends GitConfig {
  /** Hex secret used to verify webhook deliveries. Server-generated only. */
  webhookSecret?: string;
  /** Last push-webhook sync attempt (set on success AND failure). */
  lastSyncAt?: string;
  lastSyncStatus?: GitSyncStatus;
  /** Latest one-way import, whether manual or from a push. Never includes repository paths. */
  lastImportWarning?: { overLimit: number; listingIncomplete: boolean };
  /** Fixed reason for a failed push sync or an automatic publish skipped after a restore. */
  lastSyncError?: string;
}

/** Public settings GET/PATCH shape. Verification material is never a public settings field. */
export type PublicGitSettings = Omit<GitConfigStored, 'webhookSecret'> &
  Record<string, unknown> & { webhookConfigured: boolean; webhookSecret?: never };

// ─── Bidirectional Git authoring ────────────────────────────────────────────

const invalidGitBranchCharacter = (character: string): boolean =>
  character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 || '~^:?*[\\'.includes(character) || /\s/.test(character);

const gitBranchName = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .refine(
    (branch) =>
      !branch.startsWith('.') &&
      !branch.endsWith('.') &&
      !branch.endsWith('/') &&
      !branch.includes('..') &&
      !branch.includes('@{') &&
      ![...branch].some(invalidGitBranchCharacter),
    'Use a valid Git branch name.',
  );

/** The Git connection save (`PUT /git/connection`). Tolerates unknown keys (rolling deploys, see below). */
export const gitConnectionBody = z
  .object({
    repository: z
      .string()
      .trim()
      .max(220)
      .regex(/^(?:https:\/\/github\.com\/)?[\w.-]+\/[\w.-]+(?:\.git)?$/i, 'Use owner/repository or a GitHub repository URL.'),
    baseBranch: gitBranchName,
    headBranch: gitBranchName,
    contentPath: z.string().trim().max(300).optional(),
    importBranchId: z.string().max(120).optional(),
    importLanguageId: z.string().max(120).optional(),
    /** Fine-grained token: Repository metadata read, Contents read/write, Pull
     * requests read/write. Accepted once and never returned. */
    token: z.string().min(20).max(500).optional(),
    /** The connection's `settingsRevision` the form was loaded with, or null
     *  when it expects no connection yet (the first Connect). A save whose
     *  revision is no longer current is refused (409) rather than replacing a
     *  save it never saw (#876). Left out, no revision is checked. */
    expectedRevision: z.number().int().min(1).max(2_147_483_647).nullable().optional(),
  })
  // Not strict: unknown keys are stripped, so an API one release behind ignores a field a newer dashboard sends
  // instead of refusing the save (#915; operations/runbook-rolling-deploys.md §6.1).
  .refine((body) => body.baseBranch !== body.headBranch, { message: 'Use a dedicated authoring branch.', path: ['headBranch'] });
export type GitConnectionBody = z.infer<typeof gitConnectionBody>;

export const gitAuthorizationBody = z
  .object({
    /** Fine-grained token used for a read-only identity check. It is never
     * persisted by the authorization endpoint. */
    token: z.string().min(20).max(500),
  })
  .strict();
export type GitAuthorizationBody = z.infer<typeof gitAuthorizationBody>;

export const gitOperationBody = z
  .object({
    idempotencyKey: z
      .string()
      .min(8)
      .max(160)
      .regex(/^[A-Za-z0-9._-]+$/),
    kind: z.enum(['PUSH', 'PULL']).default('PUSH'),
    commitMessage: z.string().trim().min(1).max(300).optional(),
    authorName: z.string().trim().min(1).max(120).optional(),
    authorEmail: z.email().max(254).optional(),
    createPullRequest: z.boolean().optional(),
    pullRequestTitle: z.string().trim().min(1).max(200).optional(),
    pullRequestBody: z.string().max(20_000).optional(),
    pullRequestNumber: z.number().int().positive().optional(),
    sourceRef: gitBranchName.optional(),
    sourceSha: z
      .string()
      .regex(/^[a-f0-9]{40,64}$/i)
      .optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.kind === 'PUSH') {
      for (const key of ['commitMessage', 'authorName', 'authorEmail'] as const) {
        if (!body[key]) ctx.addIssue({ code: 'custom', message: `${key} is required for a push.`, path: [key] });
      }
    }
  });
export type GitOperationBody = z.infer<typeof gitOperationBody>;

export const gitConflictResolutionBody = z
  .object({ resolution: z.enum(['OURS', 'THEIRS', 'CUSTOM']), content: z.string().max(2_000_000).nullable().optional() })
  .strict()
  .refine((body) => body.resolution !== 'CUSTOM' || body.content !== undefined, {
    message: 'Custom content is required; use null to delete the file.',
    path: ['content'],
  });
export type GitConflictResolutionBody = z.infer<typeof gitConflictResolutionBody>;

export const GIT_CONFLICT_BATCH_LIMIT = 200;
export const gitConflictBatchBody = z.strictObject({
  operationId: z.string().min(1).max(200),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  resolution: z.enum(['OURS', 'THEIRS']),
  conflictIds: z
    .array(z.string().min(1).max(200))
    .min(1)
    .max(GIT_CONFLICT_BATCH_LIMIT)
    .refine((ids) => new Set(ids).size === ids.length),
});
export type GitConflictBatchBody = z.infer<typeof gitConflictBatchBody>;

export * from './ai';
export * from './ai-chat';
export * from './change-proposals';
export * from './reader-checks';
export * from './reader-problems';

export const pageHistorySelection = z.object({
  source: z.enum(['revision', 'published']),
  entryId: z.string().min(1).max(200),
});
export type PageHistorySelection = z.infer<typeof pageHistorySelection>;
export const pageHistoryQuery = z.object({
  source: z.enum(['revision', 'published']).default('revision'),
  before: z.iso.datetime({ offset: true }).optional(),
  beforeId: z.string().min(1).max(200).optional(),
});
export type PageHistoryQuery = z.infer<typeof pageHistoryQuery>;
export const restorePageHistoryBody = pageHistorySelection.extend({ expectedUpdatedAt: z.iso.datetime({ offset: true }) });

/** A person's decision about one translation, for the exact source text they were shown. */
export const reviewTranslationBody = z.object({
  decision: z.enum(['reviewed', 'intentional']),
  sourcePageId: z.string().min(1).max(200),
  expectedSourceHash: z.string().regex(/^[a-f0-9]{32}$/),
});
export type ReviewTranslationBody = z.infer<typeof reviewTranslationBody>;
