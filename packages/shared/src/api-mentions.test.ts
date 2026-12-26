import { describe, expect, it } from 'vitest';
import { findApiMentions, findTargetRanges, isDistinctiveName, readZones } from './api-mentions';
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
    // An accented letter, or an invisible break inside the word, goes on with it.
    for (const page of ['montant_dû', 'montant_du\u0302', 'montant_d\u200b_total', 'émontant_d'])
      expect(texts(page, [name('montant_d')]), page).toEqual([]);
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
      'charge_id\u200cको',
      'charge_id\u200dকে',
      '٣charge_id٤',
      'charge_id。',
      'charge_id۔',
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
    expect(texts('يعيد `GET /charges/ch_1` الحقل `\u2068source\u2069`، ثم', [source])).toEqual(['source']);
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

describe('where a path ends', () => {
  const removed = [operation('POST', '/refunds'), operation('GET', '/charges/{id}')];
  const live = { livePaths: ['/charges/search'] };
  /** What the 12 interface languages write right after a word, and direction marks. */
  const AFTER = {
    arabic: ['،', '؛', '؟', '٪', '…', '»'],
    urdu: ['۔', '،', '؛', '؟', '‘', '’'],
    'hindi and bengali': ['।', '॥', '”', '—'],
    chinese: ['。', '，', '、', '；', '：', '？', '！', '）', '」', '』', '》', '】', '……', '——', '\u3000'],
    european: ['.', ',', ';', ':', '!', '?', ')', '’', '”', '“', '»', '«', '–', '—', '…', '\u00a0', '\u00a0!', '\u202f?', ' ¿'],
    'direction marks': ['\u200e', '\u200f', '\u061c', '\u202c', '\u2069', '\u200f،', '\u2069۔'],
    symbols: ['→', '✓', '​'],
  };
  /** Marks and quotes that open before what they close. */
  const AROUND = [
    '\u2068|\u2069',
    '\u2066|\u2069',
    '\u202a|\u202c',
    '\u200e|\u200e',
    '\u200f|\u200f',
    '«|»',
    '„|“',
    '“|”',
    '（|）',
    '「|」',
    '《|》',
    '‘|’',
  ];
  const sentences = (written: string) => [`${written} ثم أعد المحاولة`, `استدعِ ${written} ثم أعد المحاولة`, `استدعِ ${written}`, `请调用${written}`];

  it.each(Object.entries(AFTER))('ends it at %s punctuation, at the start, middle and end of a sentence', (_, endings) => {
    for (const end of endings) {
      for (const page of sentences(`POST /refunds${end}`)) expect(texts(page, removed, live), JSON.stringify(page)).toEqual(['POST /refunds']);
      // A working endpoint must not be read as `/charges/{id}`.
      for (const page of sentences(`GET /charges/search${end}`)) expect(texts(page, removed, live), JSON.stringify(page)).toEqual([]);
      for (const page of sentences(`GET /charges/ch_1${end}`))
        expect(texts(page, removed, live), JSON.stringify(page)).toEqual(['GET /charges/ch_1']);
    }
  });

  it('reads one between marks or quotes, around the request or the path alone, in prose and in code', () => {
    for (const pair of AROUND) {
      const [before, after] = pair.split('|');
      for (const written of [`${before}POST /refunds${after}`, `POST ${before}/refunds${after}`]) {
        for (const page of [...sentences(written), fence(`# استدعِ ${written} ثم`)])
          expect(texts(page, removed, live), JSON.stringify(page)).toEqual(['POST /refunds']);
      }
      for (const page of sentences(`GET ${before}/charges/search${after}`)) expect(texts(page, removed, live), JSON.stringify(page)).toEqual([]);
    }
  });

  it('ends it where text in another script touches it, but reads names written in that script', () => {
    for (const page of ['请求POST /refunds接口', 'भेजें POST /refundsको', 'استدعِ POST /refundsثم'])
      expect(texts(page, removed, live), page).toEqual(['POST /refunds']);
    expect(texts('请求GET /charges/search接口', removed, live)).toEqual([]);
    for (const path of ['/charges/{معرّف}', '/charges/{标识}', '/charges/<идентификатор>', '/charges/معرّف', '/charges/١٢٣', '/charges/idé'])
      expect(texts(`استدعِ GET ${path}، ثم`, removed, live), path).toEqual([`GET ${path}`]);
    const own = [operation('GET', '/клиенты/{id}'), operation('GET', '/café')];
    expect(texts('GET /клиенты/7. GET /café.', own)).toEqual(['GET /клиенты/7', 'GET /café']);
  });

  it('never takes the first part of a longer path for a shorter one', () => {
    const short = [operation('GET', '/charges')];
    for (const path of [
      '/charges/\u200bsearch',
      '/charges\u200b/search',
      '/charges/\u200esearch',
      '/charges/…',
      '/charges/...',
      '/charges/\\{id\\}',
      '/charges\\_old',
      '/charges/搜索',
    ])
      expect(texts(`Call GET ${path} now.`, short), JSON.stringify(path)).toEqual([]);
  });

  it.each([
    ['two in one sentence', 'Call GET\u200b/charges now, or DELETE\u200e/refunds.', ['/charges', '/refunds']],
    ['one straight after another', 'GET\u200b/orders\u200bDELETE\u200b/refunds', ['/refunds']],
    ['one after an address', 'GET\u200bhttps://api.example.com/orders\u200bDELETE\u200b/refunds', ['/refunds']],
    ['one after a path with an escape', 'GET /line\\_items\u200bDELETE\u200b/refunds', ['/refunds']],
    ['three in a row', 'GET\u200b/orders\u200eGET\u200b/charges\u200fDELETE\u061c/refunds', ['/refunds']],
  ])('reads every path a method names: %s', (_, text, expected) => {
    for (const path of expected) expect(findTargetRanges(text, path).map(([start, end]) => text.slice(start, end))).toEqual([path]);
  });

  it('reads Markdown escapes in prose as the path, and finds the same place again', () => {
    const page = 'استدعِ POST /v1/line\\_items/\\{id\\}، ثم';
    expect(texts(page, [operation('POST', '/v1/line_items/{id}')])).toEqual(['POST /v1/line_items/{id}']);
    expect(findTargetRanges(page, 'POST /v1/line_items/{id}').map(([start, end]) => page.slice(start, end))).toEqual(['/v1/line\\_items/\\{id\\}']);
  });

  it('gives the editor the same place whatever follows the path', () => {
    for (const end of Object.values(AFTER).flat()) {
      const text = `استدعِ POST /refunds${end} ثم`;
      expect(
        findTargetRanges(text, 'POST /refunds').map(([from, to]) => text.slice(from, to)),
        JSON.stringify(end),
      ).toEqual(['/refunds']);
    }
  });
});

describe('values', () => {
  const value = (text: string) => name(text, { plain: true, value: true, anchors: ['/reports/{id}'] });
  const endpoint = '`GET /reports/{id}`';

  it('ignores a file extension and the scheme of an address', () => {
    expect(texts(fence('curl https://api.acme.com/reports/1 -o report.csv'), [value('csv'), value('https'), value('http')])).toEqual([]);
    for (const code of [
      'webhook = https://x.test/a',
      'url: https://x.test/a',
      '"https://x.test"',
      'file: csv.gz',
      'export.csv = 1',
      '{"csv": 1}',
      'csv: 1',
    ])
      expect(texts(`${endpoint}\n\n${fence(code)}`, [value('csv'), value('https')]), code).toEqual([]);
  });

  it('finds one written as a value of its own', () => {
    for (const code of [
      '`csv`',
      '`"csv"`',
      '`format=csv`',
      fence('{ "format": "csv" }'),
      fence('format: csv'),
      fence('/reports/1?format=csv&page=2'),
      fence("case 'csv':"),
    ])
      expect(texts(`${endpoint}\n\n${code}`, [value('csv')]), code).toEqual(['"csv"']);
    expect(texts(`${endpoint}\n\n${fence('protocol: https')}`, [value('https')])).toEqual(['"https"']);
    expect(texts('يعيد `GET /reports/7` القيمة `csv`، ثم', [value('csv')])).toEqual(['"csv"']);
  });

  it('takes the editor to the value only', () => {
    const code = fence('curl /reports/1?format=csv -o report.csv');
    expect(findTargetRanges(code, '"csv"')).toEqual([[code.indexOf('csv'), code.indexOf('csv') + 3]]);
  });

  it('never reads the scheme of an address as a field either', () => {
    expect(texts(`${endpoint}\n\n${fence('curl https://x.test')}`, [word('https', '/reports/{id}')])).toEqual([]);
  });
});

describe('many names at once', () => {
  // The rules for a distinctive name and a header, read the slow way: each name on its own, at every place it is written.
  const LETTER = /[A-Za-z0-9_$\p{Script=Latin}]|[\u0300-\u036f]/u;
  const HIDDEN = /[\u00ad\u061c\u200b-\u200f\u2060\ufeff]/;
  const isMentioned = (markdown: string, { name: value, header }: ApiChange): boolean =>
    readZones(markdown).some((zone) =>
      (zone.kind === 'prose' ? [value, value.replaceAll('_', '\\_')] : [value]).some((written) => {
        const [text, wanted] = header ? [markdown.toLowerCase(), written.toLowerCase()] : [markdown, written];
        for (let at = text.indexOf(wanted, zone.start); at !== -1 && at + wanted.length <= zone.end; at = text.indexOf(wanted, at + 1)) {
          const beside = (from: number, step: number) => {
            let next = from;
            while (Math.abs(next - from) < 4 && HIDDEN.test(text.charAt(next))) next += step;
            return LETTER.test(text.charAt(next)) || (wanted.includes('-') && text.charAt(next) === '-');
          };
          if (!beside(at - 1, -1) && !beside(at + wanted.length, 1)) return true;
        }
        return false;
      }),
    );
  /** The same numbers on every run (mulberry32). */
  const randomFrom = (seed: number) => {
    let state = seed;
    return () => {
      state = (state + 0x6d_2b_79_f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    };
  };

  it('finds in random texts what reading each name alone finds', () => {
    // Names that start, end or contain each other, or share all but one character.
    const always = ['a_b', 'a_b.a_b', 'b.a_b', 'a_', '_b', 'a_-b', 'a_b-a_b', '@a_b', '#a_b', 'a_é', 'éa_', 'aB', 'aB.a_b'].map((value) =>
      name(value),
    );
    const headers = ['X-A', 'X-A-B', 'A-B', 'X-A_b'].map((value) => name(value, { header: true }));
    const words = [word('ab', '/p'), word('b', '/p'), name('csv', { plain: true, value: true, anchors: ['/p'] })];
    const operations = [operation('GET', '/p'), operation('POST', '/a_b')];
    const changes = [...always, ...headers, ...words, ...operations];
    const parts = ['a_b', 'a_', '_b', 'aB', 'ab', 'a', 'b', 'X-A', 'x-a', '-b', '-', '.', '@', '#', 'é', 'e\u0301', 'طلب', '订', '\u200b', '\u2067'];
    parts.push('a\\_b', 'csv', '"', '`', '=', ':', ' ', ' ', '\n', '\n\n', '\n```\n', 'GET /p', 'POST\u200b/a_b', '](', ')', '<!--', '-->');
    const random = randomFrom(20_261_223);
    const alone = changes.map((change) => stored([change]));
    const all = stored(changes);
    let mentions = 0;
    for (let round = 0; round < 3000; round += 1) {
      const markdown = Array.from({ length: 2 + Math.floor(random() * 14) }, () => parts[Math.floor(random() * parts.length)]).join('');
      const found = findApiMentions(markdown, all).map(({ change }) => change);
      mentions += found.length;
      const distinctive = [...always, ...headers];
      expect([markdown, found.filter((change) => distinctive.includes(change))]).toEqual([
        markdown,
        distinctive.filter((change) => isMentioned(markdown, change)),
      ]);
      // Words need their endpoint, which each list on its own still names.
      expect([markdown, found]).toEqual([markdown, alone.flatMap((list) => findApiMentions(markdown, list).map(({ change }) => change))]);
    }
    expect(mentions).toBeGreaterThan(2000);
  });

  it('asks whether to go on every few thousand characters, in text and in paths, and stops when told', () => {
    const list = stored([name('charge_id'), operation('GET', '/charges')]);
    for (const block of ['word ', 'GET /orders ', 'GET\u200b/', '`x` ', 'x_', '- item\n\n']) {
      let asked = 0;
      const page = block.repeat(Math.ceil(100_000 / block.length));
      findApiMentions(page, list, () => {
        asked += 1;
      });
      expect(asked).toBeGreaterThan(20);
      const limit = asked / 2;
      asked = 0;
      const stop = new Error('stop');
      expect(() =>
        findApiMentions(page, list, () => {
          asked += 1;
          if (asked > limit) throw stop;
        }),
      ).toThrow(stop);
      expect(asked).toBe(Math.floor(limit) + 1);
    }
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
