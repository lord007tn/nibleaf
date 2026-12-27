import { 'marketing.release.searchPublishing' as searchPublishing } from '@nibleaf/i18n/messages';
import { describe, expect, it } from 'vitest';
import { comparisons, nibleafVsGitbook, nibleafVsMintlify, roundups } from './comparison-data';
import { marketingFaqs } from './marketing-faqs';

const serialized = JSON.stringify([...comparisons, ...roundups]);

describe('competitor facts', () => {
  it('keeps ReadMe claims limited to its published plans', () => {
    expect(serialized).toContain('1 project, unlimited versions');
    expect(serialized).toContain('7-day usage analytics');
    expect(serialized).not.toContain('Unlimited projects');
    expect(serialized).not.toContain('on-premise');
    expect(serialized).toContain('Starter includes Ask AI');
    expect(serialized).toContain('Enterprise adds the Ask AI API');
  });

  it('keeps Mintlify prices and Enterprise requirements attached to the right features', () => {
    const { competitorPricing, features } = nibleafVsMintlify;
    expect(competitorPricing.rows.map(({ plan, price }) => [plan, price])).toEqual([
      ['Free', 'Free'],
      ['Starter', '$150/month billed annually ($180/month billed monthly)'],
      ['Pro', '$450/month billed annually ($540/month billed monthly)'],
      ['Enterprise', 'Custom'],
    ]);
    expect(competitorPricing.rows[1]?.includes).toContain('preview deployments');
    expect(features.find((row) => row.feature === 'Git providers')?.competitor.note).toContain(
      'Bitbucket Cloud and multi-repo projects require Enterprise',
    );
    expect(features.find((row) => row.feature === 'Public self-hosting')?.competitor.note).toContain('static export by request on Enterprise');
  });

  it('distinguishes GitBook free domains from paid AI and authentication features', () => {
    const { rows } = nibleafVsGitbook.competitorPricing;
    expect(rows.map(({ plan, price }) => [plan, price])).toEqual([
      ['Free', '$0 per site/month'],
      ['Premium', '$125 per site/month + $12 per user/month (billed annually)'],
      ['Ultimate', '$250 per site/month + $12 per user/month (billed annually)'],
      ['Enterprise', 'Custom'],
    ]);
    expect(rows[0]?.includes).toContain('custom domain');
    expect(rows[1]?.includes).toContain('AI Assistant');
    expect(rows[2]?.includes).toContain('authenticated access');
    expect(serialized).not.toMatch(/Essential|free Starter|\$65 per site|\$249 per site/i);
  });

  it('states current Nibleaf capabilities with rollout and infrastructure boundaries', () => {
    expect(serialized).not.toMatch(/v0\.2\.0|next self-hosted release|read-only MCP|no tracker|instant publishing/i);
    expect(serialized).toContain('are available on Nibleaf Cloud and in self-hosted v0.2.1.');
    expect(serialized).toContain('workspace or instance AI provider key');
    expect(serialized).toContain('the Qdrant service when self-hosting');
    expect(serialized).toContain('optional ClickHouse when self-hosting');
    expect(serialized).toContain('publish only after a confirmed preview');
    expect(serialized).toContain('The editor writing assistant uses the instance key.');
  });

  it('keeps features newer than the latest self-hosted release out of shared copy as shipped', () => {
    expect(JSON.stringify(marketingFaqs)).not.toMatch(/optional Qdrant/);
    expect(serialized).not.toMatch(/hashed identities|New insights are|analytics with consent/);
    for (const locale of ['en', 'ar'] as const) {
      expect(searchPublishing({}, { locale })).not.toMatch(/section links|روابط للأقسام/);
    }
  });
});
