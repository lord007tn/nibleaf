import { describe, expect, it } from 'vitest';
import { readApiChanges, type StoredApiChanges, updateApiChanges } from './openapi-changes';

type Json = Record<string, unknown>;
const ok = { 200: { description: 'OK' } };
const spec = (paths: Json, schemas: Json = {}, rest: Json = {}): Json => ({
  openapi: '3.1.0',
  info: { title: 'API', version: '1' },
  paths,
  components: { schemas },
  ...rest,
});
const charge = (properties: Json) => ({ Charge: { type: 'object', properties } });
const returns = (schema: string) => ({
  200: { description: 'OK', content: { 'application/json': { schema: { $ref: `#/components/schemas/${schema}` } } } },
});
/** The replaced document comes from the database, where no two places share an object. */
const fromDatabase = (value: Json): Json => JSON.parse(JSON.stringify(value));
const compare = (before: Json, after: Json, previous?: StoredApiChanges): StoredApiChanges => {
  const stored = updateApiChanges({ before: fromDatabase(before), after, contentHash: 'next', previous });
  if (!stored) throw new Error('not compared');
  return stored;
};
const names = (stored: StoredApiChanges) => stored.changes.map(({ change, name }) => `${change} ${name}`);
const string = { type: 'string' };

describe('removed names', () => {
  it('reports each kind of name that is gone', () => {
    const before = spec(
      {
        '/charges': {
          get: {
            operationId: 'listCharges',
            parameters: [
              { name: 'page_size', in: 'query', schema: string },
              { name: 'Idempotency-Key', in: 'header', schema: string },
            ],
            responses: { 200: { description: 'OK', headers: { 'X-Rate-Left': { schema: string } } } },
          },
        },
      },
      { ChargeV1: { type: 'object', properties: { charge_id: string, state: { type: 'string', enum: ['in_transit'] } } } },
    );
    const after = spec({ '/charges': { get: { responses: ok } } }, {});
    expect(names(compare(before, after)).sort()).toEqual([
      'removed Idempotency-Key',
      'removed X-Rate-Left',
      'removed charge_id',
      'removed in_transit',
      'removed listCharges',
      'removed page_size',
    ]);
    // `ChargeV1` and `state` are plain words that no endpoint reached.
  });

  it('reports nothing for a name that is still anywhere in the new document', () => {
    const before = spec(
      {},
      { ...charge({ charge_id: string, id: string, name: string }), Product: { type: 'object', properties: { name: string } } },
    );
    // `name` stays on Product; `charge_id` stays as a parameter, `id` as a path parameter.
    const after = spec(
      {
        '/charges/{id}': {
          get: {
            parameters: [
              { name: 'charge_id', in: 'query', schema: string },
              { name: 'id', in: 'path', required: true, schema: string },
            ],
            responses: ok,
          },
        },
      },
      { Charge: { type: 'object' }, Product: { type: 'object', properties: { name: string } } },
    );
    expect(names(compare(before, after))).toEqual([]);
  });

  it('finds a name that survives only deep inside a document, in a webhook or in an external file', () => {
    const before = spec({}, charge({ charge_id: string, line_items: string, hook_id: string }));
    const after = spec(
      { '/a': { get: { responses: { 200: { description: 'OK', content: { 'application/json': { schema: { $ref: '#/x-ext/ab12/Charge' } } } } } } } },
      {
        Charge: { allOf: [{ type: 'array', items: { anyOf: [{ type: 'object', additionalProperties: { properties: { line_items: string } } }] } }] },
      },
      {
        'x-ext': { ab12: { Charge: { type: 'object', properties: { charge_id: string } } } },
        webhooks: { 'charge.made': { post: { requestBody: { content: { 'application/json': { schema: { properties: { hook_id: string } } } } } } } },
      },
    );
    expect(names(compare(before, after))).toEqual([]);
  });

  it('never reports a header HTTP defines, and compares other headers without case', () => {
    const header = (name: string) => ({ name, in: 'header', schema: string });
    const before = spec({ '/a': { get: { parameters: ['Content-Type', 'Authorization', 'Idempotency-Key'].map(header), responses: ok } } });
    const after = spec({ '/a': { get: { parameters: [header('idempotency-key')], responses: ok } } });
    expect(names(compare(before, after))).toEqual([]);
  });

  it('keeps circular schemas finite', () => {
    const node = (extra: Json) => ({ Node: { type: 'object', properties: { next: { $ref: '#/components/schemas/Node' }, ...extra } } });
    expect(names(compare(spec({}, node({ parent_id: string })), spec({}, node({}))))).toEqual(['removed parent_id']);
  });

  it('ties a plain word to the endpoints that reach it through references', () => {
    const paths = { '/charges/{id}': { get: { responses: returns('Charge') } }, '/refunds': { get: { responses: ok } } };
    const before = spec(paths, {
      Charge: { type: 'object', properties: { card: { $ref: '#/components/schemas/Card' } } },
      Card: { type: 'object', properties: { source: string } },
    });
    const after = spec(paths, { Charge: { type: 'object', properties: { card: { $ref: '#/components/schemas/Card' } } }, Card: { type: 'object' } });
    expect(compare(before, after).changes).toMatchObject([{ name: 'source', plain: true, anchors: ['/charges/{id}'] }]);
  });

  it('never reports a standard request or response header, in any case', () => {
    const listed = [
      'Retry-After',
      'content-disposition',
      'WWW-Authenticate',
      'Last-Modified',
      'ETag',
      'If-Match',
      'IF-NONE-MATCH',
      'If-Modified-Since',
    ];
    const more = [
      'If-Unmodified-Since',
      'If-Range',
      'Range',
      'Content-Range',
      'Accept-Ranges',
      'Accept-Charset',
      'Vary',
      'Allow',
      'Expires',
      'Age',
      'Pragma',
    ];
    const others = [
      'Link',
      'Prefer',
      'Strict-Transport-Security',
      'Access-Control-Allow-Origin',
      'Proxy-Authorization',
      'Referer',
      'Transfer-Encoding',
    ];
    const all = [...listed, ...more, ...others];
    const before = spec({
      '/a': {
        get: {
          parameters: all.map((name) => ({ name, in: 'header', schema: string })),
          responses: { 429: { description: 'Wait', headers: Object.fromEntries([...all, 'X-Rate-Left'].map((name) => [name, { schema: string }])) } },
        },
      },
    });
    expect(names(compare(before, spec({ '/a': { get: { responses: ok } } })))).toEqual(['removed X-Rate-Left']);
  });

  it('says when a plain word was only ever a value', () => {
    const paths = { '/a': { get: { responses: returns('Charge') } } };
    const before = spec(paths, charge({ format: { type: 'string', enum: ['csv', 'source'] }, source: string }));
    expect(
      compare(before, spec(paths, charge({})))
        .changes.map(({ name, value }) => [name, value])
        .sort(),
    ).toEqual([
      ['csv', true],
      ['format', undefined],
      ['source', undefined],
    ]);
  });

  it('treats a camel case value as a plain word, and a property as distinctive', () => {
    const paths = { '/a': { get: { responses: returns('Charge') } } };
    const before = spec(paths, charge({ os: { type: 'string', enum: ['macOS'] }, lineItems: string }));
    expect(compare(before, spec(paths, charge({ os: string }))).changes.map(({ name, plain }) => [name, plain])).toEqual([
      ['lineItems', undefined],
      ['macOS', true],
    ]);
  });
});

describe('removed operations', () => {
  it('reports a method or path that is gone, and says when the path lives on', () => {
    const before = spec({ '/charges/{id}': { get: { responses: ok }, delete: { responses: ok } }, '/refunds': { post: { responses: ok } } });
    const after = spec({ '/charges/{charge}': { get: { responses: ok } } });
    expect(compare(before, after).changes).toMatchObject([
      { name: 'DELETE /charges/{id}', pathLives: true },
      { name: 'POST /refunds', method: 'POST', path: '/refunds' },
    ]);
  });

  it('does not report a renamed path parameter, or a prefix moved between the paths and the server', () => {
    const op = { get: { responses: ok } };
    expect(names(compare(spec({ '/charges/{id}': op }), spec({ '/charges/{charge}': op })))).toEqual([]);
    const inPaths = spec({ '/v1/charges': op });
    const inServer = spec({ '/charges': op }, {}, { servers: [{ url: 'https://api.example.com/v1' }] });
    expect(names(compare(inPaths, inServer))).toEqual([]);
    expect(names(compare(inServer, inPaths))).toEqual([]);
  });

  it('reads both paths of a shared path item', () => {
    const shared = { get: { responses: returns('Charge') } };
    const paths = { '/a': { $ref: '#/components/pathItems/Shared' }, '/b': { $ref: '#/components/pathItems/Shared' } };
    const doc = (properties: Json) => ({ ...spec(paths), components: { pathItems: { Shared: shared }, schemas: charge(properties) } });
    expect(compare(doc({ source: string }), doc({})).changes[0]?.anchors?.sort()).toEqual(['/a', '/b']);
  });
});

describe('changed types', () => {
  const change = (from: Json, to: Json) => compare(spec({}, charge({ total_due: from })), spec({}, charge({ total_due: to }))).changes;

  it('reports a type that changed everywhere', () => {
    expect(change(string, { type: 'integer' })).toMatchObject([
      { change: 'type', name: 'total_due', from: { names: ['string'] }, to: { names: ['integer'] } },
    ]);
    expect(change({ type: 'array', items: string }, { type: 'array', items: { type: 'integer' } })).toMatchObject([
      { from: { names: ['string'], list: true }, to: { names: ['integer'], list: true } },
    ]);
  });

  it('reports nothing for nullable syntax, an added format, or a type it cannot tell', () => {
    expect(change({ type: 'string', nullable: true }, { type: ['string', 'null'] })).toEqual([]);
    expect(change(string, { type: 'string', format: 'uuid' })).toEqual([]);
    expect(change(string, { oneOf: [string, { type: 'integer' }] })).toEqual([]);
  });

  it('keeps no format or type that is not a short word, and reads hostile ones in linear time', () => {
    const hostile = ' ('.repeat(200_000);
    const started = performance.now();
    expect(change({ type: 'string', format: hostile }, { type: 'string', format: `${hostile}x` })).toEqual([]);
    expect(change({ type: hostile }, string)).toEqual([]);
    expect(change({ type: 'string', format: hostile }, { type: 'integer', format: 'int64' })).toMatchObject([
      { from: { names: ['string'] }, to: { names: ['integer'], format: 'int64' } },
    ]);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('reports nothing when the name has several types', () => {
    const two = (type: string) => spec({}, { A: { properties: { total_due: { type } } }, B: { properties: { total_due: { type: 'boolean' } } } });
    expect(names(compare(two('string'), two('integer')))).toEqual([]);
  });
});

describe('suggested names', () => {
  it('suggests the only name added where one was removed, with the same type', () => {
    const suggested = (properties: Json) =>
      compare(spec({}, charge({ charge_id: string, id: string })), spec({}, charge({ id: string, ...properties }))).changes[0]?.suggestion;
    expect(suggested({ payment_id: string })).toBe('payment_id');
    expect(suggested({ payment_id: { type: 'integer' } })).toBeUndefined();
    expect(suggested({ payment_id: string, other_id: string })).toBeUndefined();
  });

  it('suggests the new operation ID of the same operation', () => {
    const doc = (operationId: string) => spec({ '/charges': { get: { operationId, responses: ok } } });
    expect(compare(doc('listCharges'), doc('searchCharges')).changes).toMatchObject([{ name: 'listCharges', suggestion: 'searchCharges' }]);
  });
});

describe('the list across saves', () => {
  const doc = (properties: Json) => spec({}, charge(properties));

  it('keeps an earlier change until the name is back', () => {
    const first = compare(doc({ charge_id: string, order_id: string }), doc({ order_id: string }));
    const second = compare(doc({ order_id: string }), doc({}), first);
    expect(names(second)).toEqual(['removed order_id', 'removed charge_id']);
    expect(names(compare(doc({}), doc({ charge_id: string }), second))).toEqual(['removed order_id']);
  });

  it('follows a type from the first change, drops it when undone, and turns it into a removal', () => {
    const typed = (type: string) => doc({ total_due: { type } });
    const first = compare(typed('string'), typed('integer'));
    const second = compare(typed('integer'), typed('boolean'), first);
    expect(second.changes).toMatchObject([{ change: 'type', from: { names: ['string'] }, to: { names: ['boolean'] } }]);
    expect(second.changes).toHaveLength(1);
    expect(second.changes[0]?.key).not.toBe(first.changes[0]?.key);
    expect(names(compare(typed('integer'), typed('string'), first))).toEqual([]);
    expect(names(compare(typed('integer'), doc({}), first))).toEqual(['removed total_due']);
  });

  it('gives a type change the same key after the database reorders its fields', () => {
    const typed = (type: Json) => doc({ total_due: type });
    const [before, middle, after] = [{ type: 'array', items: { type: 'integer', format: 'int32' } }, string, { type: ['integer', 'boolean'] }];
    const first = compare(typed(before), typed(middle));
    const reordered = JSON.parse(JSON.stringify(first), (_, value) =>
      value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value,
    );
    const stored = readApiChanges(reordered, 'next');
    expect(compare(typed(middle), typed(after), stored ?? undefined).changes[0]?.key).toBe(compare(typed(before), typed(after)).changes[0]?.key);
  });

  it('forgets a suggestion that is itself removed', () => {
    const first = compare(doc({ charge_id: string }), doc({ payment_id: string }));
    expect(first.changes[0]?.suggestion).toBe('payment_id');
    const second = compare(doc({ payment_id: string }), doc({ order_id: string }), first);
    expect(second.changes.find(({ name }) => name === 'charge_id')?.suggestion).toBeUndefined();
  });

  it('gives the same change the same key, and is ignored for another document', () => {
    const first = compare(doc({ charge_id: string }), doc({}));
    expect(compare(doc({ charge_id: string }), doc({ other_id: string })).changes[0]?.key).toBe(first.changes[0]?.key);
    expect(first.changes[0]?.key).toMatch(/^[a-f0-9]{32}$/);
    expect(readApiChanges(JSON.parse(JSON.stringify(first)), 'next')).toEqual(first);
    expect(readApiChanges(first, 'another')).toBeNull();
    expect(readApiChanges(null, 'next')).toBeNull();
  });
});

describe('limits', () => {
  it('keeps 500 changes, operations first', () => {
    const paths = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`/gone/${index}`, { get: { responses: ok } }]));
    const properties = Object.fromEntries(Array.from({ length: 600 }, (_, index) => [`field_${index}`, string]));
    const { changes } = compare(spec(paths, charge(properties)), spec({}));
    expect(changes).toHaveLength(500);
    expect(changes.slice(0, 20).every(({ kind }) => kind === 'operation')).toBe(true);
  });

  it('does not compare a document with too many objects', () => {
    const huge = spec({}, charge(Object.fromEntries(Array.from({ length: 200_001 }, (_, index) => [`f${index}`, {}]))));
    expect(updateApiChanges({ before: spec({}, charge({ charge_id: string })), after: huge, contentHash: 'next' })).toBeNull();
  });

  it('leaves out path templates and plain words when the current paths are too many to keep', () => {
    const op = { get: { responses: returns('Charge') } };
    const many = Object.fromEntries(Array.from({ length: 2001 }, (_, index) => [`/live/${index}`, op]));
    const before = spec({ ...many, '/charges/{id}': op, '/refunds': op }, charge({ source: string, charge_id: string }));
    const stored = compare(before, spec(many, charge({})));
    expect(names(stored)).toEqual(['removed GET /refunds', 'removed charge_id']);
    expect(stored.livePaths).toHaveLength(2000);
  });
});
