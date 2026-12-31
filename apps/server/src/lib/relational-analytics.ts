import { LOW_HELPFULNESS_RATE, MAX_EVENT_LEAD_MS } from '@nibleaf/clickhouse';
import { Prisma, prisma } from '@nibleaf/database';
import type { AnalyticsRange } from '@nibleaf/validators';

const RANGE_DAYS: Record<AnalyticsRange, number> = { '24h': 1, '7d': 7, '30d': 30, '90d': 90 };

export const relationalInterval = (range: AnalyticsRange, requestedTimezone: string, now = new Date()) => {
  let timezone = requestedTimezone;
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone }).format(now);
  } catch {
    timezone = 'UTC';
  }
  const windowMs = RANGE_DAYS[range] * 86_400_000;
  const since = new Date(now.getTime() - windowMs);
  // The equal window right before this one, for "vs previous period".
  const previousSince = new Date(since.getTime() - windowMs);
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dateAt = (instant: Date) => {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  const dates: string[] = [];
  const last = dateAt(now);
  for (let day = new Date(`${dateAt(since)}T00:00:00Z`); day.toISOString().slice(0, 10) <= last; day = new Date(day.getTime() + 86_400_000)) {
    dates.push(day.toISOString().slice(0, 10));
  }
  return { since, until: now, previousSince, timezone, dates };
};

/** One PostgreSQL snapshot returns a total row and at most 92 local-day rows (DST edges included). */
export const relationalViewSummary = async (projectIds: string[], interval: ReturnType<typeof relationalInterval>) => {
  // One statement over [previousSince, until), so the current window and the equal
  // window before it (for "vs previous period") come from the same snapshot.
  const rows = await prisma.$queryRaw<Array<{ date: string | null; views: bigint; visitors: bigint; previous: bigint }>>(Prisma.sql`
    WITH events AS (
      SELECT to_char("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${interval.timezone}, 'YYYY-MM-DD') AS date, "sessionId",
        "createdAt" >= ${interval.since} AS is_current
      FROM analytics_event WHERE "projectId" IN (${Prisma.join(projectIds)}) AND type = 'pageview'
        AND "createdAt" >= ${interval.previousSince} AND "createdAt" < ${interval.until}
    )
    SELECT date,
      count(*) FILTER (WHERE is_current) AS views,
      count(DISTINCT "sessionId") FILTER (WHERE is_current) AS visitors,
      count(*) FILTER (WHERE NOT is_current) AS previous
    FROM events GROUP BY GROUPING SETS ((date), ())`);
  const totals = rows.find((row) => row.date === null);
  const counts = new Map(rows.map((row) => [row.date, Number(row.views)]));
  const previousTotalViews = Number(totals?.previous ?? 0);
  return {
    totalViews: Number(totals?.views ?? 0),
    // Exact millisecond windows here, so the compared total is the displayed one.
    comparableTotalViews: Number(totals?.views ?? 0),
    previousTotalViews,
    uniqueVisitors: Number(totals?.visitors ?? 0),
    timeseries: interval.dates.map((date) => ({ date, views: counts.get(date) ?? 0 })),
  };
};

/** The PostgreSQL twin of ClickHouse's `queryPageFeedbackVotes`: the same pages
 * (existing ones most readers did not find helpful), shape, order and rule for
 * `voters` (votes without a session count as one). This table doesn't keep when
 * a vote arrived, and its browser may date it slightly ahead, so the window
 * starts that much later: every vote counted was cast within it. */
export const relationalPageFeedbackVotes = async (projectId: string, window: { since: Date; until: Date }, limit: number) => {
  const since = new Date(window.since.getTime() + MAX_EVENT_LEAD_MS);
  const rows = await prisma.$transaction(async (tx) => {
    // Opening an overview must not leave a long scan running on a busy site.
    await tx.$executeRaw`SET LOCAL statement_timeout = 5000`;
    return tx.$queryRaw<Array<{ path: string; helpful: bigint; notHelpful: bigint; voters: bigint }>>(Prisma.sql`
      WITH votes AS (
        SELECT path,
          count(*) FILTER (WHERE query = 'helpful') AS helpful,
          count(*) FILTER (WHERE query = 'not_helpful') AS "notHelpful",
          count(DISTINCT "sessionId") FILTER (WHERE query = 'not_helpful')
            + (count(*) FILTER (WHERE query = 'not_helpful' AND "sessionId" IS NULL) > 0)::int AS voters
        FROM analytics_event
        WHERE "projectId" = ${projectId} AND type = 'feedback' AND query IN ('helpful', 'not_helpful') AND "createdAt" >= ${since} AND "createdAt" <= ${window.until}
          AND path IN (SELECT path FROM page WHERE "projectId" = ${projectId} AND kind = 'PAGE')
        GROUP BY path
      )
      SELECT * FROM votes WHERE helpful::float / (helpful + "notHelpful") < ${LOW_HELPFULNESS_RATE}::float
      ORDER BY voters DESC, "notHelpful" DESC, path
      LIMIT ${limit}`);
  });
  return rows.map((row) => ({ path: row.path, helpful: Number(row.helpful), notHelpful: Number(row.notHelpful), voters: Number(row.voters) }));
};
