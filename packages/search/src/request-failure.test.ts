import type { Fetcher } from '@openrouter/sdk';
import { describe, expect, it } from 'vitest';
import { OpenAIEmbeddingProvider, OpenRouterEmbeddingProvider } from './providers';
import { EmbeddingRequestError, requestFailure } from './request-failure';

const named = (name: string) => Object.assign(new Error('private detail'), { name });
const fetchFailed = (code?: string) =>
  new TypeError('fetch failed', { cause: code ? Object.assign(new Error('private detail'), { code }) : undefined });

describe('requestFailure', () => {
  it.each([
    ['a refused connection', fetchFailed('ECONNREFUSED')],
    ['a connect timeout', fetchFailed('UND_ERR_CONNECT_TIMEOUT')],
    ['a failed fetch with no code', fetchFailed()],
    ['a request timeout', new DOMException('private detail', 'TimeoutError')],
    ['a Qdrant timeout', named('QdrantClientTimeoutError')],
    ['a request the server timed out', Object.assign(new Error('private detail'), { status: 408 })],
    ['a rate limit', Object.assign(new Error('private detail'), { status: 429 })],
    ['a server error', Object.assign(new Error('private detail'), { statusCode: 503 })],
  ])('treats %s as temporary', (_case, error) => {
    expect(requestFailure(error).temporary).toBe(true);
  });

  it.each([
    ['a rejected key', Object.assign(new Error('private detail'), { status: 401 })],
    ['an account without credit', Object.assign(new Error('private detail'), { statusCode: 402 })],
    ['a refused request', Object.assign(new Error('private detail'), { status: 400 })],
    ['an exhausted quota', Object.assign(new Error('private detail'), { status: 429, code: 'insufficient_quota' })],
    ['an expired certificate', fetchFailed('CERT_HAS_EXPIRED')],
    ['a wrong vector size', new TypeError('Qdrant point dense vector has the wrong dimension.')],
    ['a value that is not an error', 'fetch failed'],
  ])('does not treat %s as temporary', (_case, error) => {
    expect(requestFailure(error).temporary).toBe(false);
  });

  it('keeps the class, status, code and host, and nothing else', () => {
    const error = Object.assign(new Error('Bearer secret-key page text'), {
      name: 'ApiError',
      status: 401,
      code: 'Bearer secret-key',
      url: 'https://user:secret-key@qdrant.test/collections?api-key=secret-key',
      headers: { authorization: 'secret-key' },
      data: 'page text',
    });
    expect(requestFailure(error)).toEqual({ error: 'ApiError', status: 401, host: 'qdrant.test', temporary: false });
  });

  it('names the given host only for a failed request', () => {
    expect(requestFailure(fetchFailed('ECONNREFUSED'), 'qdrant.test')).toEqual({
      error: 'TypeError',
      code: 'ECONNREFUSED',
      host: 'qdrant.test',
      temporary: true,
    });
    expect(requestFailure(new Error('database'), 'qdrant.test')).toEqual({ error: 'Error', temporary: false });
  });
});

describe('embedding request failures', () => {
  const failureOf = async (provider: OpenAIEmbeddingProvider | OpenRouterEmbeddingProvider) => {
    const error = await provider.embed(['page text']).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(EmbeddingRequestError);
    expect(JSON.stringify(error)).not.toContain('secret-key');
    return requestFailure(new Error('embedding_failed', { cause: error }));
  };
  const options = { apiKey: 'secret-key', dimensions: 2, sdkRetries: false };

  it('reports a provider that cannot be reached, after one request', async () => {
    let calls = 0;
    const fetch = async () => {
      calls += 1;
      throw fetchFailed('ECONNRESET');
    };
    expect(await failureOf(new OpenRouterEmbeddingProvider({ ...options, fetch }))).toMatchObject({
      code: 'ECONNRESET',
      host: 'openrouter.ai',
      temporary: true,
    });
    expect(await failureOf(new OpenAIEmbeddingProvider({ ...options, fetch }))).toMatchObject({
      code: 'ECONNRESET',
      host: 'api.openai.com',
      temporary: true,
    });
    expect(calls).toBe(2);
  });

  it.each([
    [503, true],
    [401, false],
  ])('reports HTTP %i from either provider', async (status, temporary) => {
    const fetch = async () => Response.json({ error: { code: status, message: 'secret-key' } }, { status });
    expect(await failureOf(new OpenRouterEmbeddingProvider({ ...options, fetch }))).toMatchObject({ status, temporary });
    expect(await failureOf(new OpenAIEmbeddingProvider({ ...options, fetch }))).toMatchObject({ status, temporary });
  });

  it('reports a timeout from either provider', async () => {
    const fetch: Fetcher = (input, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
    expect(await failureOf(new OpenRouterEmbeddingProvider({ ...options, fetch, timeoutMs: 5 }))).toMatchObject({ temporary: true });
    expect(await failureOf(new OpenAIEmbeddingProvider({ ...options, fetch, timeoutMs: 5 }))).toMatchObject({ temporary: true });
  });

  it('does not treat vectors of the wrong size as temporary', async () => {
    const fetch = async () => Response.json({ object: 'list', model: 'test', data: [{ object: 'embedding', index: 0, embedding: [1] }] });
    expect(await failureOf(new OpenRouterEmbeddingProvider({ ...options, fetch }))).toMatchObject({ temporary: false });
  });
});
