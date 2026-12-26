/**
 * What one OpenAPI document removed or retyped compared with the one it
 * replaces, as a small list pages can be searched for (`./api-mentions`).
 *
 * SERVER-ONLY (node:crypto). Deterministic: no page, network or clock is read.
 *
 * The rule that keeps false alarms down: a name counts as removed only when the
 * new document has it nowhere, as any kind of name. `name` leaving `Customer`
 * says nothing about a page while `Product` still has a `name`.
 *
 * Each document is walked once, over objects and never through a reference in
 * place, so the work grows with the document and circular schemas are safe. A
 * document with more than MAX_OBJECTS objects is not compared: half a document
 * can't show that a name is gone.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { isDistinctiveName, isPathParameter, pathSegments } from './api-mentions';

const MAX_OBJECTS = 200_000;
const MAX_CHANGES = 500;
const MAX_LIVE_PATHS = 2000;
const MAX_ANCHORS = 20;
const MAX_SERVERS = 10;
const MAX_NAME_LENGTH = 200;
/** Edges followed, over all names, to find the operations that used plain words. */
const MAX_ANCHOR_STEPS = 1_000_000;
/** Request and response headers from the IANA HTTP field name registry: pages
 *  write them whether or not a spec lists them. In lower case. */
const STANDARD_HEADERS = new Set(
  `accept accept-ch accept-charset accept-datetime accept-encoding accept-language accept-patch accept-post accept-ranges
  access-control-allow-credentials access-control-allow-headers access-control-allow-methods access-control-allow-origin
  access-control-expose-headers access-control-max-age access-control-request-headers access-control-request-method
  age allow alt-svc alt-used authentication-info authorization
  cache-control cache-status cdn-cache-control clear-site-data close connection content-digest content-disposition
  content-encoding content-language content-length content-location content-range content-security-policy
  content-security-policy-report-only content-type cookie cross-origin-embedder-policy cross-origin-opener-policy
  cross-origin-resource-policy
  dav date deprecation depth destination dpop dpop-nonce early-data etag expect expires forwarded from host
  if if-match if-modified-since if-none-match if-range if-schedule-tag-match if-unmodified-since keep-alive
  last-modified link location lock-token max-forwards memento-datetime mime-version nel origin overwrite
  permissions-policy pragma prefer preference-applied priority proxy-authenticate proxy-authentication-info
  proxy-authorization proxy-status range referer referrer-policy refresh reporting-endpoints repr-digest retry-after
  sec-fetch-dest sec-fetch-mode sec-fetch-site sec-fetch-user sec-gpc sec-purpose sec-websocket-accept
  sec-websocket-extensions sec-websocket-key sec-websocket-protocol sec-websocket-version server server-timing
  set-cookie signature signature-input slug sourcemap status-uri strict-transport-security sunset te timeout
  timing-allow-origin traceparent tracestate trailer transfer-encoding upgrade upgrade-insecure-requests user-agent
  vary via want-content-digest want-repr-digest www-authenticate x-content-type-options x-frame-options`.split(/\s+/),
);
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace', 'query'] as const;

/** A type in parts, so each language joins them in its own words. */
const apiTypeSchema = z.object({
  /** `integer`, or several when any of them may be sent. */
  names: z.array(z.string()),
  format: z.string().optional(),
  /** An array of these. */
  list: z.boolean().optional(),
});
export type ApiType = z.infer<typeof apiTypeSchema>;

const apiChangeSchema = z.object({
  /** Identifies the change across saves: a dismissal names it. */
  key: z.string(),
  change: z.enum(['removed', 'type']),
  kind: z.enum(['operation', 'name']),
  /** `charge_id`, or `DELETE /charges/{id}`. */
  name: z.string(),
  /** Operations: the method, and the path as the document wrote it. */
  method: z.string().optional(),
  path: z.string().optional(),
  /** Operations: the path still exists with other methods. */
  pathLives: z.boolean().optional(),
  /** Header names compare without case. */
  header: z.boolean().optional(),
  /** A plain word (`source`): it counts only in code, on a page that shows one of `anchors`. */
  plain: z.boolean().optional(),
  /** A plain word that was only ever an enum value: it counts only where it is written as a value. */
  value: z.boolean().optional(),
  /** Paths of the operations that used a plain word. */
  anchors: z.array(z.string()).optional(),
  from: apiTypeSchema.optional(),
  to: apiTypeSchema.optional(),
  /** The likely new name. */
  suggestion: z.string().optional(),
});

export type ApiChange = z.infer<typeof apiChangeSchema>;

const storedApiChangesSchema = z.object({
  version: z.literal(1),
  /** The document the list describes; a list for another one is stale. */
  contentHash: z.string(),
  changes: z.array(apiChangeSchema),
  /** Current paths, so `/charges/search` is not read as `/charges/{id}`. */
  livePaths: z.array(z.string()),
  /** Paths and hosts of the servers, old and new. */
  basePaths: z.array(z.string()),
  hosts: z.array(z.string()),
});

export type StoredApiChanges = z.infer<typeof storedApiChangesSchema>;

/** The stored list, when it describes the document with this hash. */
export const readApiChanges = (stored: unknown, contentHash: string): StoredApiChanges | null => {
  const parsed = storedApiChangesSchema.safeParse(stored);
  return parsed.success && parsed.data.contentHash === contentHash ? parsed.data : null;
};

/* ------------------------------------------------------------------------ */
/* One document, indexed                                                     */
/* ------------------------------------------------------------------------ */

type Json = Record<string, unknown>;
type NameKind = 'parameter' | 'header' | 'property' | 'enum' | 'operationId' | 'schema';

interface NameUse {
  kind: NameKind;
  node: string;
  type?: ApiType;
}

interface Operation {
  method: string;
  path: string;
  operationId?: string;
}

interface DocumentIndex {
  names: Map<string, NameUse[]>;
  /** Every name and word that shows a name is still in use, and all of them in lower case. */
  present: Set<string>;
  presentLower: Set<string>;
  /** By method and path shape. */
  operations: Map<string, Operation>;
  /** Who refers to a node: reference target → the nodes that use it. */
  usedBy: Map<string, Set<string>>;
  /** The operation a node belongs to. */
  operationNodes: Map<string, string>;
  paths: Set<string>;
  basePaths: Set<string>;
  hosts: Set<string>;
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
const entries = (value: unknown): Array<[string, unknown]> => (isObject(value) ? Object.entries(value) : []);

/** `/charges/{id}` and `/charges/{charge}` have one shape. */
const pathShape = (path: string): string =>
  `/${pathSegments(path)
    .map((segment) => (isPathParameter(segment) ? '{}' : segment))
    .join('/')}`;

/** What a part of the document is, which decides where its names are. */
type Role = 'schema' | 'parameter' | 'header' | 'response' | 'body' | 'media' | 'callback' | 'pathItem' | 'operation';

const COMPONENT_ROLES: Record<string, Role> = {
  schemas: 'schema',
  parameters: 'parameter',
  headers: 'header',
  responses: 'response',
  requestBodies: 'body',
  callbacks: 'callback',
  pathItems: 'pathItem',
};

const resolvePointer = (document: Json, reference: string): unknown => {
  if (!reference.startsWith('#/')) return undefined;
  let value: unknown = document;
  for (const raw of reference.slice(2).split('/')) {
    let token = raw;
    try {
      token = decodeURIComponent(raw);
    } catch {
      // A bare `%` is part of the name.
    }
    token = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, token)) return undefined;
    value = (value as Json)[token];
  }
  return value;
};

/** A type or format as documents write them. Anything longer or stranger is not kept or shown. */
const isTypeWord = (value: unknown): value is string => typeof value === 'string' && /^[\w.-]{1,40}$/.test(value);

/** `integer` as `int64`, a list of `string`, or undefined when the schema doesn't say.
 *  `null` is left out, so 3.0's `nullable` equals 3.1's `[string, null]`. */
const typeOf = (document: Json, schema: unknown, depth = 0): ApiType | undefined => {
  let value = schema;
  if (isObject(value) && typeof value.$ref === 'string') value = resolvePointer(document, value.$ref);
  if (!isObject(value)) return undefined;
  const types = (Array.isArray(value.type) ? value.type : [value.type]).filter((type): type is string => isTypeWord(type) && type !== 'null');
  if (types.length === 0) return undefined;
  if (types.length === 1 && types[0] === 'array') {
    const item = depth === 0 ? typeOf(document, value.items, 1) : undefined;
    return item && { ...item, list: true };
  }
  return { names: [...new Set(types)].sort(), ...(isTypeWord(value.format) ? { format: value.format } : {}) };
};

/** The database keeps no field order, so types compare and hash by this. */
const typeKey = (type: ApiType | undefined): string | null => (type ? JSON.stringify([type.list ?? false, type.names, type.format ?? null]) : null);

/** Adding or removing only a format doesn't make a page wrong. */
const sameType = (left: ApiType, right: ApiType | undefined): boolean =>
  right !== undefined &&
  typeKey({ ...left, format: undefined }) === typeKey({ ...right, format: undefined }) &&
  (left.format === right.format || !(left.format && right.format));

const addServers = (index: DocumentIndex, servers: unknown): void => {
  for (const { url } of objects(servers)) {
    if (typeof url !== 'string') continue;
    const absolute = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url);
    const path = (absolute ? url.slice(absolute[0].length) : url).split(/[?#]/, 1)[0] ?? '';
    if (absolute?.[1]) index.hosts.add(absolute[1].toLowerCase());
    const segments = pathSegments(path);
    if (segments.length > 0 && index.basePaths.size < MAX_SERVERS) index.basePaths.add(`/${segments.join('/')}`);
  }
};

/** Index a document, or null when it holds too many objects to compare. */
function indexDocument(document: Json): DocumentIndex | null {
  const index: DocumentIndex = {
    names: new Map(),
    present: new Set(),
    presentLower: new Set(),
    operations: new Map(),
    usedBy: new Map(),
    operationNodes: new Map(),
    paths: new Set(),
    basePaths: new Set(),
    hosts: new Set(),
  };
  // The node each walked object belongs to: met again, it becomes an edge.
  const owner = new Map<object, string>();
  const stack: Array<{ value: Json; role: Role; node: string }> = [];
  let walked = 0;

  const mark = (name: unknown) => {
    if (typeof name !== 'string' || !name || name.length > MAX_NAME_LENGTH) return false;
    index.present.add(name);
    index.presentLower.add(name.toLowerCase());
    return true;
  };
  const use = (name: unknown, kind: NameKind, node: string, type?: ApiType) => {
    if (typeof name !== 'string' || !mark(name)) return;
    const uses = index.names.get(name) ?? [];
    uses.push({ kind, node, ...(type ? { type } : {}) });
    index.names.set(name, uses);
  };
  const link = (from: string, to: string) => {
    if (from === to) return;
    const users = index.usedBy.get(to) ?? new Set<string>();
    users.add(from);
    index.usedBy.set(to, users);
  };
  const push = (value: unknown, role: Role, node: string) => {
    if (isObject(value)) stack.push({ value, role, node });
  };

  const walkSchema = (schema: Json, node: string) => {
    for (const [name, child] of entries(schema.properties)) {
      use(name, 'property', node, typeOf(document, child));
      push(child, 'schema', node);
    }
    for (const value of Array.isArray(schema.enum) ? schema.enum : []) use(value, 'enum', node);
    use(schema.const, 'enum', node);
    for (const name of Array.isArray(schema.required) ? schema.required : []) mark(name);
    if (isObject(schema.discriminator)) {
      mark(schema.discriminator.propertyName);
      for (const [value] of entries(schema.discriminator.mapping)) mark(value);
    }
    for (const list of ['allOf', 'oneOf', 'anyOf', 'prefixItems'] as const) for (const child of objects(schema[list])) push(child, 'schema', node);
    for (const key of [
      'items',
      'additionalProperties',
      'not',
      'if',
      'then',
      'else',
      'contains',
      'propertyNames',
      'unevaluatedProperties',
      'unevaluatedItems',
    ])
      push(schema[key], 'schema', node);
    for (const key of ['patternProperties', '$defs', 'definitions', 'dependentSchemas'])
      for (const [, child] of entries(schema[key])) push(child, 'schema', node);
  };
  const walkContent = (content: unknown, node: string) => {
    for (const [, media] of entries(content)) push(media, 'media', node);
  };
  const walkOperation = (operation: Json, node: string) => {
    use(operation.operationId, 'operationId', node);
    addServers(index, operation.servers);
    for (const parameter of objects(operation.parameters)) push(parameter, 'parameter', node);
    push(operation.requestBody, 'body', node);
    for (const [, response] of entries(operation.responses)) push(response, 'response', node);
    for (const [, callback] of entries(operation.callbacks)) push(callback, 'callback', node);
  };
  /** `path` is absent for webhooks and callbacks: their names count, their addresses don't. */
  const walkPathItem = (item: Json, node: string, path?: string) => {
    addServers(index, item.servers);
    for (const parameter of objects(item.parameters)) push(parameter, 'parameter', node);
    for (const method of METHODS) {
      const operation = item[method];
      if (!isObject(operation)) continue;
      if (path === undefined) {
        push(operation, 'operation', node);
        continue;
      }
      const id = `operation ${method} ${path}`;
      const operationId = typeof operation.operationId === 'string' ? operation.operationId : undefined;
      index.operations.set(`${method} ${pathShape(path)}`, { method: method.toUpperCase(), path, ...(operationId ? { operationId } : {}) });
      index.operationNodes.set(id, path);
      // Parameters of the whole path belong to each of its operations.
      link(id, node);
      push(operation, 'operation', id);
    }
  };

  const visit = ({ value, role, node }: { value: Json; role: Role; node: string }): void => {
    if (typeof value.$ref === 'string' && role !== 'operation') {
      const target = resolvePointer(document, value.$ref);
      if (isObject(target)) {
        const known = owner.get(target);
        link(node, known ?? value.$ref);
        if (known === undefined) push(target, role, value.$ref);
        const component = /\/components\/schemas\/([^/]+)$/.exec(value.$ref)?.[1];
        if (component) mark(component.replaceAll('~1', '/').replaceAll('~0', '~'));
      }
      // OpenAPI 3.1 lets a reference carry its own fields, so those are read too.
    }
    const known = owner.get(value);
    if (known !== undefined) {
      link(node, known);
      return;
    }
    walked += 1;
    owner.set(value, node);
    switch (role) {
      case 'schema':
        walkSchema(value, node);
        break;
      case 'parameter':
        use(value.name, value.in === 'header' ? 'header' : 'parameter', node, typeOf(document, value.schema ?? entries(value.content)[0]?.[1]));
        push(value.schema, 'schema', node);
        walkContent(value.content, node);
        break;
      case 'header':
        push(value.schema, 'schema', node);
        walkContent(value.content, node);
        break;
      case 'response':
        for (const [name, header] of entries(value.headers)) {
          use(name, 'header', node, isObject(header) ? typeOf(document, header.schema) : undefined);
          push(header, 'header', node);
        }
        walkContent(value.content, node);
        break;
      case 'body':
        walkContent(value.content, node);
        break;
      case 'media':
        push(value.schema, 'schema', node);
        push(value.itemSchema, 'schema', node);
        break;
      case 'callback':
        for (const [, item] of entries(value)) push(item, 'pathItem', node);
        break;
      case 'pathItem':
        walkPathItem(value, node);
        break;
      default:
        walkOperation(value, node);
    }
  };
  /** Finish everything queued; false when the document is too large. */
  const drain = (): boolean => {
    for (let next = stack.pop(); next; next = stack.pop()) {
      if (walked > MAX_OBJECTS) return false;
      visit(next);
    }
    return walked <= MAX_OBJECTS;
  };

  addServers(index, document.servers);
  for (const tag of objects(document.tags)) mark(tag.name);
  const components = isObject(document.components) ? document.components : {};
  for (const [section, role] of Object.entries(COMPONENT_ROLES)) {
    for (const [name, value] of entries(components[section])) {
      const node = `#/components/${section}/${name.replaceAll('~', '~0').replaceAll('/', '~1')}`;
      if (role === 'schema') use(name, 'schema', node);
      push(value, role, node);
      if (!drain()) return null;
    }
  }
  for (const [name, scheme] of entries(components.securitySchemes)) {
    mark(name);
    if (isObject(scheme)) use(scheme.name, scheme.in === 'header' ? 'header' : 'parameter', 'security');
  }
  for (const [name, item] of entries(document.webhooks)) {
    mark(name);
    push(item, 'pathItem', `webhook ${name}`);
    if (!drain()) return null;
  }
  for (const [path, item] of entries(document.paths)) {
    if (!(path.startsWith('/') && isObject(item))) continue;
    index.paths.add(path);
    for (const segment of pathSegments(path)) mark(segment);
    const node = `path ${path}`;
    // Walked here, not from the queue: an item two paths share names the operations of both.
    const target = typeof item.$ref === 'string' ? resolvePointer(document, item.$ref) : undefined;
    if (isObject(target)) walkPathItem(target, node, path);
    walkPathItem(item, node, path);
    if (!drain()) return null;
  }
  return index;
}

/* ------------------------------------------------------------------------ */
/* The difference                                                            */
/* ------------------------------------------------------------------------ */

const changeKey = ({ change, kind, name, from, to }: Omit<ApiChange, 'key'>): string =>
  createHash('sha256')
    .update(JSON.stringify([change, kind, name, typeKey(from), typeKey(to)]))
    .digest('hex')
    .slice(0, 32);
const withKey = (change: Omit<ApiChange, 'key'>): ApiChange => ({ ...change, key: changeKey(change) });

/** Each operation under every address it answers on: its path alone, and after
 *  each server's path. Moving `/v1` from the paths to the server removes nothing. */
const operationAddresses = (index: DocumentIndex): Set<string> => {
  const addresses = new Set<string>();
  for (const key of index.operations.keys()) {
    const [method, shape] = key.split(' ') as [string, string];
    addresses.add(key);
    for (const base of index.basePaths) addresses.add(`${method} ${pathShape(base)}${shape === '/' ? '' : shape}`);
  }
  return addresses;
};

const answers = (addresses: ReadonlySet<string>, bases: readonly string[], method: string, path: string): boolean => {
  const shape = pathShape(path);
  return addresses.has(`${method} ${shape}`) || bases.some((base) => addresses.has(`${method} ${pathShape(base)}${shape === '/' ? '' : shape}`));
};

const isPresent = (index: DocumentIndex, name: string, header: boolean | undefined): boolean =>
  header ? index.presentLower.has(name.toLowerCase()) : index.present.has(name);

/** The one type every parameter and property with this name has, or undefined. */
const soleType = (uses: readonly NameUse[] | undefined): ApiType | undefined => {
  const typed = uses?.filter(({ kind }) => kind === 'parameter' || kind === 'property' || kind === 'header') ?? [];
  const type = typed[0]?.type;
  return type && typed.every((use) => typeKey(use.type) === typeKey(type)) ? type : undefined;
};

const isEnumOnly = (uses: readonly NameUse[]): boolean => uses.every(({ kind }) => kind === 'enum');
/** `macOS` and `in-progress` are ordinary words as values, so a value needs an underscore to stand alone. */
const isPlain = (name: string, uses: readonly NameUse[]): boolean => !isDistinctiveName(name) || (isEnumOnly(uses) && !name.includes('_'));

/** A name's likely successor: the only name added where it was the only one
 *  removed, with the same type. Two places that disagree suggest nothing. */
function renamed(before: DocumentIndex, after: DocumentIndex, removed: ReadonlySet<string>): Map<string, string> {
  type Side = { names: Map<string, ApiType | undefined> };
  const group = (index: DocumentIndex, wanted: (name: string) => boolean): Map<string, Side> => {
    const groups = new Map<string, Side>();
    for (const [name, uses] of index.names) {
      if (!wanted(name)) continue;
      for (const { kind, node, type } of uses) {
        if (kind !== 'parameter' && kind !== 'property' && kind !== 'header') continue;
        const side = groups.get(`${kind} ${node}`) ?? { names: new Map() };
        side.names.set(name, type);
        groups.set(`${kind} ${node}`, side);
      }
    }
    return groups;
  };
  const gone = group(before, (name) => removed.has(name));
  const added = group(after, (name) => !isPresent(before, name, true));
  const suggestions = new Map<string, string>();
  const unclear = new Set<string>();
  const suggest = (name: string, next: string | undefined) => {
    if (!next || (suggestions.has(name) && suggestions.get(name) !== next)) unclear.add(name);
    else suggestions.set(name, next);
  };
  for (const [node, { names }] of gone) {
    const candidates = added.get(node)?.names;
    const [name, type] = [...names][0] ?? [];
    const [next, nextType] = [...(candidates ?? [])][0] ?? [];
    if (name && names.size === 1 && candidates?.size === 1 && type && typeKey(type) === typeKey(nextType)) suggest(name, next);
    else for (const other of names.keys()) unclear.add(other);
  }
  for (const [key, operation] of before.operations) {
    const next = after.operations.get(key)?.operationId;
    if (operation.operationId && removed.has(operation.operationId) && next && !before.present.has(next)) suggest(operation.operationId, next);
  }
  for (const name of unclear) suggestions.delete(name);
  return suggestions;
}

/** Paths of the operations that reach a name, following references backwards. */
function anchorsOf(index: DocumentIndex, uses: readonly NameUse[], budget: { steps: number }): string[] {
  const seen = new Set(uses.map(({ node }) => node));
  const queue = [...seen];
  const anchors = new Set<string>();
  for (let at = 0; at < queue.length && anchors.size < MAX_ANCHORS; at += 1) {
    const node = queue[at] as string;
    const path = index.operationNodes.get(node);
    if (path !== undefined) anchors.add(path);
    for (const user of index.usedBy.get(node) ?? []) {
      budget.steps -= 1;
      if (budget.steps < 0) return [...anchors];
      if (!seen.has(user)) {
        seen.add(user);
        queue.push(user);
      }
    }
  }
  return [...anchors];
}

function diff(before: DocumentIndex, after: DocumentIndex, bases: readonly string[]): ApiChange[] {
  const addresses = operationAddresses(after);
  const operations: ApiChange[] = [];
  for (const [key, { method, path }] of before.operations) {
    const verb = key.split(' ', 1)[0] as string;
    if (answers(addresses, bases, verb, path)) continue;
    operations.push(withKey({ change: 'removed', kind: 'operation', name: `${method} ${path}`, method, path }));
  }

  const removed = new Set<string>();
  const distinctive: Array<Omit<ApiChange, 'key'>> = [];
  const plain: Array<Omit<ApiChange, 'key'>> = [];
  for (const [name, uses] of before.names) {
    const header = uses.every(({ kind }) => kind === 'header') || undefined;
    if (header && STANDARD_HEADERS.has(name.toLowerCase())) continue;
    const isRemoved = !isPresent(after, name, header);
    const from = isRemoved ? undefined : soleType(uses);
    const to = from ? soleType(after.names.get(name)) : undefined;
    if (isRemoved) removed.add(name);
    else if (!(from && to) || sameType(from, to)) continue;
    const change = {
      kind: 'name' as const,
      name,
      ...(header ? { header } : {}),
      ...(isRemoved ? { change: 'removed' as const } : { change: 'type' as const, from, to }),
    };
    if (isPlain(name, uses)) plain.push({ ...change, plain: true, ...(isEnumOnly(uses) ? { value: true } : {}) });
    else distinctive.push(change);
  }
  const suggestions = renamed(before, after, removed);
  const budget = { steps: MAX_ANCHOR_STEPS };
  const kept = [...distinctive, ...plain].slice(0, Math.max(0, MAX_CHANGES - operations.length));
  const names = kept.flatMap((change) => {
    const anchors = change.plain ? anchorsOf(before, before.names.get(change.name) ?? [], budget) : undefined;
    // Nothing ties this plain word to an endpoint, so no page could show it.
    if (anchors?.length === 0) return [];
    const suggestion = change.change === 'removed' ? suggestions.get(change.name) : undefined;
    return [withKey({ ...change, ...(anchors ? { anchors } : {}), ...(suggestion ? { suggestion } : {}) })];
  });
  return [...operations, ...names];
}

/** Earlier changes that are still true of the new document. */
function carry(previous: readonly ApiChange[], after: DocumentIndex, bases: readonly string[]): ApiChange[] {
  const addresses = operationAddresses(after);
  return previous.flatMap((change): ApiChange[] => {
    if (change.kind === 'operation') {
      const { method, path } = change;
      return method && path && !answers(addresses, bases, method.toLowerCase(), path) ? [change] : [];
    }
    const present = isPresent(after, change.name, change.header);
    if (change.change === 'removed') {
      if (present) return [];
      const { suggestion, ...rest } = change;
      return [suggestion && !after.present.has(suggestion) ? rest : change];
    }
    // Now gone altogether, which the new comparison reports.
    if (!(present && change.from && change.to)) return [];
    const to = soleType(after.names.get(change.name));
    if (!to || sameType(change.from, to)) return [];
    return [typeKey(to) === typeKey(change.to) ? change : withKey({ ...change, to })];
  });
}

/**
 * The list to keep once `after` replaces `before`: what this save changed, then
 * what earlier saves changed and is still true. Null when either document is too
 * large to compare.
 */
export function updateApiChanges(input: {
  before: unknown;
  after: unknown;
  contentHash: string;
  previous?: StoredApiChanges | null;
}): StoredApiChanges | null {
  const { previous, contentHash } = input;
  if (!(isObject(input.before) && isObject(input.after))) return null;
  const before = indexDocument(input.before);
  const after = before && indexDocument(input.after);
  if (!(before && after)) return null;
  // The newest servers first: they are the ones a full list must not lose.
  const union = (key: 'basePaths' | 'hosts') => [...new Set([...after[key], ...before[key], ...(previous?.[key] ?? [])])].slice(0, MAX_SERVERS);
  const basePaths = union('basePaths');

  const carried = carry(previous?.changes ?? [], after, basePaths);
  const carriedTypes = new Set(carried.filter(({ change }) => change === 'type').map(({ name }) => name));
  // A type that changed twice stays one change, from the type pages were written for.
  const fresh = diff(before, after, basePaths).filter(({ change, name }) => change !== 'type' || !carriedTypes.has(name));
  // Changed, then changed back: the carried entry is gone, and this save's own
  // comparison would report the way back as news.
  const undone = new Set(
    (previous?.changes ?? []).flatMap(({ change, name, from }) =>
      change === 'type' && from && sameType(from, soleType(after.names.get(name))) ? [name] : [],
    ),
  );
  const byKey = new Map<string, ApiChange>();
  for (const change of [...fresh, ...carried])
    if (!(change.change === 'type' && undone.has(change.name)) && !byKey.has(change.key)) byKey.set(change.key, change);

  const liveShapes = new Set([...after.paths].map(pathShape));
  // With more paths than the list holds, a template can't be told from the
  // current paths it also fits, so templates and plain words are left out.
  const complete = after.paths.size <= MAX_LIVE_PATHS;
  const changes = [...byKey.values()]
    .filter((change) => complete || !(change.plain || (change.path && pathSegments(change.path).some((segment) => segment.includes('{')))))
    .slice(0, MAX_CHANGES)
    .map((change) => {
      if (!change.path) return change;
      const { pathLives: _stale, ...rest } = change;
      return liveShapes.has(pathShape(change.path)) ? { ...rest, pathLives: true } : rest;
    });
  return { version: 1, contentHash, changes, livePaths: [...after.paths].slice(0, MAX_LIVE_PATHS), basePaths, hosts: union('hosts') };
}
