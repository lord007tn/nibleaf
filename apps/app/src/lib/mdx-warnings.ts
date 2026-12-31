import type { MessageKey } from '@nibleaf/i18n';
import type { MdxWarning } from '@nibleaf/shared/docusaurus';

export const mdxWarningLabels = {
  'mdx-component': 'publish.checks.mdxComponent',
  'mdx-partial': 'publish.checks.mdxPartial',
  'mdx-label': 'publish.checks.mdxLabel',
  'mdx-heading': 'publish.checks.mdxHeading',
} as const satisfies Record<MdxWarning['code'], MessageKey>;
