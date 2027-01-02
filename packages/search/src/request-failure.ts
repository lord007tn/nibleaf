/** What is kept of a failed provider request: never its message, body or headers,
 * which can carry keys and page content. */
interface RequestFailure {
  /** The error's class name. */
  error: string;
  /** The HTTP status, when the provider answered. */
  status?: number;
  /** The network error code, or the provider's own error code. */
  code?: string;
  host?: string;
  /** Whether the same request can succeed later without anyone changing anything. */
  temporary: boolean;
}

/** A failed embedding request, without the SDK error that carries its credentials. */
export class EmbeddingRequestError extends Error {
  constructor(readonly failure: RequestFailure) {
    super('Embedding provider returned an unexpected vector response or could not complete the request.');
  }
}

const TEMPORARY_CODES = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);

/** Timeouts and rate limits the OpenAI, OpenRouter and Qdrant SDKs report by class alone. */
const TEMPORARY_ERRORS = new Set([
  'APIConnectionTimeoutError',
  'QdrantClientResourceExhaustedError',
  'QdrantClientTimeoutError',
  'RequestTimeoutError',
  'TimeoutError',
]);

/** A status decides first, then an error code (an expired certificate is also a
 * "fetch failed"), then the error itself. Anything unrecognized is not temporary. */
const isTemporary = ({ error, status, code }: Omit<RequestFailure, 'temporary'>, fetchFailed: boolean) => {
  // OpenAI answers an exhausted quota with a 429 too; waiting does not refill it.
  if (status !== undefined) return status === 408 || (status === 429 && code !== 'insufficient_quota') || status >= 500;
  if (code !== undefined) return TEMPORARY_CODES.has(code);
  return fetchFailed || TEMPORARY_ERRORS.has(error);
};

/** SDKs wrap the network error, so each field comes from the first error in the
 * cause chain that has it. `host` names the provider for a failed request whose
 * error does not. */
export const requestFailure = (error: unknown, host?: string): RequestFailure => {
  const failure: Omit<RequestFailure, 'temporary'> = { error: 'unknown' };
  let fetchFailed = false;
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth += 1) {
    if (current instanceof EmbeddingRequestError) return current.failure;
    const { status, statusCode, code, hostname, url } = current as Error & Record<string, unknown>;
    if (depth === 0) failure.error = current.name === 'Error' ? current.constructor.name || 'Error' : current.name;
    const httpStatus = status ?? statusCode;
    if (typeof httpStatus === 'number') failure.status ??= httpStatus;
    if (typeof code === 'string' && /^\w{1,64}$/.test(code)) failure.code ??= code;
    if (typeof hostname === 'string') failure.host ??= hostname;
    else if (typeof url === 'string') failure.host ??= URL.parse(url)?.hostname;
    fetchFailed ||= current.message === 'fetch failed';
  }
  const temporary = isTemporary(failure, fetchFailed);
  if (temporary || fetchFailed || failure.status !== undefined) failure.host ??= host;
  return { ...failure, temporary };
};
