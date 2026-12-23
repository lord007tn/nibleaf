import { describe, expect, it } from 'vitest';
import { findApiMentions, findTargetRanges, isDistinctiveName } from './api-mentions';
import type { ApiChange, StoredApiChanges } from './openapi-changes';

const name = (value: string, rest: Partial<ApiChange> = {}): ApiChange => ({ key: value, change: 'removed', kind: 'name', name: value, ...rest });
const word = (value: string, ...anchors: string[]) => name(value, { plain: true, anchors });
const operation = (method: string, path: string, pathLives = false): ApiChange => ({
  key: `${method} ${path}`,
  change: 'removed',
  kind: 'operation',
  name: `${method} ${path}`,
  method,
  path,
  ...(pathLives ? { pathLives } : {}),
});
const stored = (changes: ApiChange[], rest: Partial<StoredApiChanges> = {}): StoredApiChanges => ({
  version: 1,
  contentHash: 'hash',
  changes,
  livePaths: [],
  basePaths: [],
  hosts: [],
  ...rest,
});
const texts = (markdown: string, changes: ApiChange[], rest?: Partial<StoredApiChanges>) =>
  findApiMentions(markdown, stored(changes, rest)).map(({ text }) => text);
const fence = (code: string) => `\`\`\`bash\n${code}\n\`\`\``;

describe('names nobody writes by accident', () => {
  it('knows them', () => {
    for (const value of ['charge_id', 'lineItems', 'Idempotency-Key', '$filter']) expect(isDistinctiveName(value), value).toBe(true);
    for (const value of ['id', 'name', 'source', 'PaymentIntent', 'in-progress', '$', '_', 'a b_c'])
      expect(isDistinctiveName(value), value).toBe(false);
  });

  it('finds one in prose, inline code, a code block and a component attribute', () => {
    for (const page of [
      'Send charge_id with it.',
      'Send `charge_id`.',
      fence('{"charge_id": 1}'),
      '<ParamField name="charge_id" />',
      '| charge_id | text |',
    ]) {
      expect(texts(page, [name('charge_id')]), page).toEqual(['charge_id']);
    }
  });

  it('never matches part of a longer name', () => {
    for (const page of ['charge_ids', 'my_charge_id', '$charge_id', 'charge_id2', 'recharge_id'])
      expect(texts(page, [name('charge_id')]), page).toEqual([]);
    expect(texts('X-Idempotency-Key and Idempotency-Key-Old', [name('Idempotency-Key')])).toEqual([]);
    expect(texts('Charge_ID', [name('charge_id')])).toEqual([]);
  });

  it('finds an identifier that Arabic, Chinese, Hindi or Cyrillic text touches', () => {
    for (const page of [
      'أرسل الـcharge_id مع الطلب',
      'المبلغ وcharge_id، ثم',
      '发送charge_id字段',
      'भेजेंcharge_idको',
      'полеcharge_idздесь',
      '\u2067charge_id\u2069',
      '\u200fcharge_id\u200f',
    ]) {
      expect(texts(page, [name('charge_id')]), page).toEqual(['charge_id']);
    }
  });

  it('reads escaped underscores in prose as the name', () => {
    expect(texts('Send charge\\_id.', [name('charge_id')])).toEqual(['charge_id']);
  });

  it('compares header names without case and keeps the page’s spelling', () => {
    expect(texts('Set `idempotency-key`.', [name('Idempotency-Key', { header: true })])).toEqual(['idempotency-key']);
  });

  it('skips comments and the addresses of links and images', () => {
    for (const page of [
      '<!-- charge_id -->',
      '<!--\n\n```\ncharge_id\n```\n\n-->',
      '{/* charge_id */}',
      '[Guide](/api/charge_id)',
      '![Diagram](/img/charge_id.png "charge_id")',
      '[guide]: https://example.com/charge_id',
      '<Card title="Guide" href="/api#charge_id" />',
    ]) {
      expect(texts(page, [name('charge_id')]), page).toEqual([]);
    }
    expect(texts('<!-- old --> charge_id', [name('charge_id')])).toEqual(['charge_id']);
    expect(texts('`<!--` then charge_id', [name('charge_id')])).toEqual(['charge_id']);
    expect(texts('[`charge_id`](/api)', [name('charge_id')])).toEqual(['charge_id']);
  });
});

describe('plain words', () => {
  const source = word('source', '/charges/{id}');
  const endpoint = '`GET /charges/{id}`';

  it('ignores one in prose, even beside its endpoint', () => {
    expect(texts(`${endpoint} returns the source of the charge.`, [source])).toEqual([]);
    expect(texts(`${endpoint}\n\nThe "source" and source: value.`, [source])).toEqual([]);
  });

  it('ignores one in code on a page that shows none of its endpoints', () => {
    expect(texts('Set `source`.', [source])).toEqual([]);
    expect(texts('`GET /refunds/{id}` has `source`.', [source])).toEqual([]);
    expect(texts(`${endpoint} \`source\``, [word('source')])).toEqual([]);
  });

  it('finds one used as a name in code beside its endpoint', () => {
    for (const code of [
      '`source`',
      '`"source"`',
      '`source:`',
      fence('{ "source": 1 }'),
      fence('source = 1'),
      fence('charge.source'),
      fence('x?source'),
    ]) {
      expect(texts(`${endpoint}\n\n${code}`, [source]), code).toEqual(['source']);
    }
  });

  it('ignores one that is only part of the code', () => {
    for (const code of ['`the source file`', '`source code`', fence('# read the source file'), fence('open source here')]) {
      expect(texts(`${endpoint}\n\n${code}`, [source]), code).toEqual([]);
    }
  });

  it('follows the same rules on an Arabic page', () => {
    expect(texts('يعيد `GET /charges/ch_1` الحقل `source` والحالة.', [source])).toEqual(['source']);
    expect(texts('يعيد `GET /charges/ch_1` الحقل source والحالة.', [source])).toEqual([]);
    expect(texts('الحقل `source` والحالة.', [source])).toEqual([]);
  });
});

describe('operations', () => {
  const gone = operation('GET', '/charges/{id}');

  it('finds a removed path however its parameter is written', () => {
    for (const path of [
      '/charges/ch_123',
      '/charges/:id',
      '/charges/{charge_id}',
      '/charges/<id>',
      '/charges/$CHARGE',
      '/charges/ch_1?expand=x',
      '/charges/ch_1/',
    ]) {
      expect(texts(`\`${path}\``, [gone]), path).toHaveLength(1);
    }
    for (const code of [
      'curl https://api.acme.com/charges/ch_1',
      'curl "$BASE_URL/charges/ch_1"',
      'curl {{host}}/charges/ch_1',
      'curl api.acme.com/charges/ch_1',
    ]) {
      expect(texts(fence(code), [gone], { hosts: ['api.acme.com'] }), code).toEqual(['/charges/ch_1']);
    }
  });

  it('accepts only the server paths of the API in front', () => {
    const rest = { basePaths: ['/v1'] };
    expect(texts('`/v1/charges/ch_1`', [gone], rest)).toEqual(['/v1/charges/ch_1']);
    expect(texts('`/admin/charges/ch_1`', [gone], rest)).toEqual([]);
  });

  it('does not match a longer path, or one that code goes on to extend', () => {
    expect(texts('`/charges/ch_1/refunds`', [gone])).toEqual([]);
    expect(texts(fence("get('/charges/' + id)"), [operation('GET', '/charges')])).toEqual([]);
  });

  it('leaves a path to the current one that fits it better', () => {
    expect(texts('`/charges/search`', [gone], { livePaths: ['/charges/search'] })).toEqual([]);
    expect(texts('`/charges/ch_1`', [gone], { livePaths: ['/charges/search'] })).toEqual(['/charges/ch_1']);
  });

  it('ignores the same path on another service', () => {
    expect(texts(fence('curl https://api.github.com/charges/ch_1'), [gone], { hosts: ['api.acme.com'] })).toEqual([]);
    expect(texts(fence('curl https://sandbox.acme.com/charges/ch_1'), [gone], { hosts: ['api.acme.com'] })).toHaveLength(1);
  });

  it('reads a path in prose only after an HTTP method, and never a page address', () => {
    const login = operation('POST', '/authentication');
    expect(texts('See /authentication and [sign in](/authentication).', [login])).toEqual([]);
    expect(texts('Call POST /authentication first.', [login])).toEqual(['POST /authentication']);
  });

  it('needs the method when the path lives on', () => {
    const removed = [operation('DELETE', '/charges/{id}', true)];
    const rest = { livePaths: ['/charges/{id}'] };
    for (const page of ['`GET /charges/ch_1`', '`/charges/ch_1`', fence('curl -X DELETE https://x.test/other\ncurl /charges/ch_1')])
      expect(texts(page, removed, rest), page).toEqual([]);
    for (const page of [
      '`DELETE /charges/ch_1`',
      '**DELETE** `/charges/ch_1`',
      fence('curl -X DELETE \\\n  /charges/ch_1'),
      fence("client.delete('/charges/ch_1')"),
    ]) {
      expect(texts(page, removed, rest), page).toEqual(['DELETE /charges/ch_1']);
    }
  });

  it('lists a path that lost every method once when the page names none', () => {
    const both = [gone, operation('DELETE', '/charges/{id}')];
    expect(texts('`/charges/ch_1`', both)).toEqual(['/charges/ch_1']);
    expect(texts('`DELETE /charges/ch_1`', both)).toEqual(['DELETE /charges/ch_1']);
  });

  it('ignores file paths, tags and media types in code', () => {
    const paths = [operation('GET', '/json'), operation('GET', '/index.ts'), operation('GET', '/div')];
    expect(texts(fence('application/json src/index.ts ./index.ts </div>'), paths)).toEqual([]);
  });
});

describe('finding a mention again', () => {
  const written = (page: string, target: string) => findTargetRanges(page, target).map(([start, end]) => page.slice(start, end));

  it('returns every place the same rules accept', () => {
    expect(written('charge_id, `charge_id` and charge_ids. [x](/charge_id)', 'charge_id')).toEqual(['charge_id', 'charge_id']);
    expect(written('A source, `source`.', 'source')).toEqual(['source']);
  });

  it('returns a path only where its method is written', () => {
    const page = '`GET /charges/ch_1` then `DELETE /charges/ch_1` and `/charges/ch_1/refunds`';
    expect(findTargetRanges(page, 'DELETE /charges/ch_1')).toEqual([[page.indexOf('/charges', 25), page.indexOf('/charges', 25) + 13]]);
    expect(written(page, '/charges/ch_1')).toHaveLength(2);
  });
});
