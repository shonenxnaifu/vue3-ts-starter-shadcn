/**
 * Generic HTTP client built on native `fetch` with axios-style interceptors.
 *
 * This module is intentionally free of any app/auth logic: it only knows how to
 * build a URL, run an interceptor chain around `fetch`, and normalize the
 * result into an `HttpResponse` or throw an `HttpError`. Auth concerns (Bearer
 * injection, envelope validation, 401 refresh/retry) live in the factory
 * files (`fetch-factory.ts`, `fetch-factory-cookies.ts`) that consume this core.
 *
 * Style note: everything here is a closure factory (`createClient`,
 * `createInterceptorManager`) except `HttpError`, which stays a class because
 * it extends `Error` — `instanceof` checks and correct stack traces depend on
 * the prototype chain, which a factory function cannot provide cleanly.
 */

/**
 * Configuration for a single HTTP request — the subset of axios'
 * `AxiosRequestConfig` this client supports.
 *
 * `RequestConfig` is also the value that flows through the request
 * interceptor chain: each interceptor receives it, may mutate it in place,
 * and must return it.
 */
export interface RequestConfig {
  /** Endpoint path (joined to the client's `baseURL`) or an absolute URL. */
  url: string
  /**
   * HTTP verb. Normalized to `'GET'` by `request()` when omitted, so by the
   * time a request interceptor sees the config the method is always set.
   */
  method?: string
  /**
   * Request payload. Plain objects are JSON-stringified (with an automatic
   * `Content-Type: application/json`); `string`, `FormData` and `Blob` values
   * are sent untouched so the browser can set the multipart boundary itself.
   */
  data?: unknown
  /** Query params serialized into the final URL. `null`/`undefined` values are skipped. */
  params?: Record<string, unknown>
  /** Per-request headers merged over the client's default headers (request values win). */
  headers?: Record<string, string>
  /** Abort the request after this many milliseconds. Falsy (`0`, `undefined`) means no timeout. */
  timeout?: number
  /** Caller-provided abort signal; when set it takes precedence over the internal timeout controller. */
  signal?: AbortSignal
  /** Cookie policy for `fetch()`. `'include'` is the replacement for axios' `withCredentials: true`. */
  credentials?: RequestCredentials
}

/** Options accepted by the verb shortcuts (`get`, `post`, ...) — everything except the parts they fill in themselves (`url`, `method`). */
export type RequestOptions = Omit<RequestConfig, 'url' | 'method'>

/**
 * Normalized response, the fetch equivalent of axios' `AxiosResponse`.
 * Always returned by `request()` and by the response interceptor chain —
 * `data` is already parsed (JSON object, `null`, or text string).
 */
export interface HttpResponse<T = unknown> {
  /** HTTP status code, e.g. `200`. */
  status: number
  /** Status text, e.g. `'OK'`. */
  statusText: string
  /** Native `Headers` instance — read with `.get('content-type')`, not bracket access. */
  headers: Headers
  /** Parsed body: JSON object/array, `null` (204 or unparseable JSON), or raw text. */
  data: T
  /** The exact `RequestConfig` object this response was produced from — same reference the dispatch received. */
  config: RequestConfig
}

/** Details bag accepted by the `HttpError` constructor. */
interface HttpErrorDetails {
  /** Populated for HTTP-level failures (non-2xx). Absent for network/abort errors. */
  response?: HttpResponse
  /** Minimal info about the attempted request for logging/debugging. */
  request?: { url: string, method: string }
  /** Original error being wrapped (e.g. the `AbortError`). */
  cause?: unknown
}

/**
 * Error thrown for every failed request: non-2xx statuses, timeouts and
 * network failures.
 *
 * Deliberately a **class**, not a factory function: it extends `Error`, so
 * `err instanceof HttpError` (used by both factories' `errorHandler` to
 * distinguish HTTP errors from network errors) and `err instanceof Error`
 * (any generic `catch`) work through the real prototype chain, and stack
 * traces point at the right constructor.
 *
 * Shape parity with axios' `AxiosError`:
 * - `err.response` — normalized `{ status, headers, data, config }` (undefined on network/abort)
 * - `err.request` — `{ url, method }` of the attempted request
 * - `err.cause`   — original underlying error when this wraps one
 */
export class HttpError extends Error {
  response?: HttpResponse
  request?: { url: string, method: string }
  cause?: unknown

  constructor(message: string, details: HttpErrorDetails = {}) {
    super(message)
    this.name = 'HttpError'
    this.response = details.response
    this.request = details.request
    this.cause = details.cause
  }
}

/**
 * A single registered interceptor. `fulfilled` runs on success of the
 * previous stage, `rejected` on failure. Both are optional so a caller can
 * register only one side (e.g. `use(fn)` without an error handler).
 *
 * The `never` in the rejected return union lets handlers that always reject
 * (`Promise.reject(...)`) satisfy the contract while handlers that recover
 * (the 401 retry) can return a replacement `T`.
 */
export interface InterceptorHandler<T> {
  fulfilled?: (value: T) => T | Promise<T>
  rejected?: (error: unknown) => T | Promise<T> | never
}

/**
 * Public surface of an interceptor registry — the axios-shaped API
 * (`use` / `eject` / internal `forEach`).
 *
 * Declared in function-property style (per repo lint rules) and implemented
 * by `createInterceptorManager()`.
 */
export interface InterceptorManager<T> {
  /**
   * Register an interceptor pair; returns the numeric id needed by `eject()`.
   * `rejected` is optional — unhandled errors simply flow to the caller.
   */
  use: (fulfilled: (value: T) => T | Promise<T>, rejected?: (error: unknown) => T | Promise<T> | never) => number
  /** Deactivate the interceptor registered with `use()` without shifting other ids (the slot is nulled, not spliced). */
  eject: (id: number) => void
  /** Iterate over active handlers in registration order. Used by the chain runner. */
  forEach: (fn: (handler: InterceptorHandler<T>) => void) => void
}

/**
 * Closure-based implementation of `InterceptorManager<T>`.
 *
 * Chosen over a class on purpose: there is nothing to inherit, and closing
 * over `handlers` gives true runtime privacy (a TS `private` class field is
 * compile-time only). Two independent managers never share state because
 * each call creates a fresh `handlers` array.
 */
export function createInterceptorManager<T>(): InterceptorManager<T> {
  const handlers: Array<InterceptorHandler<T> | null> = []

  return {
    use(fulfilled, rejected) {
      handlers.push({ fulfilled, rejected })
      // The index doubles as the id — stable because eject nulls slots instead of removing them.
      return handlers.length - 1
    },
    eject(id) {
      // Nulling (not splicing) keeps every other id valid, exactly like axios.
      if (handlers[id]) {
        handlers[id] = null
      }
    },
    forEach(fn) {
      // Ejected handlers are skipped via the truthiness guard.
      handlers.forEach(handler => handler && fn(handler))
    },
  }
}

/**
 * The client produced by `createClient()` — a drop-in structural replacement
 * for the axios instance surface this codebase uses: `interceptors`,
 * `request(config)`, and typed verb shortcuts.
 *
 * The generic parameter `<T>` on each verb types only `response.data`, the
 * same way `axios.get<User>(...)` does.
 */
export interface FetchClient {
  /** Registries for request/response interceptors (same `use`/`eject` API as axios). */
  interceptors: {
    request: InterceptorManager<RequestConfig>
    response: InterceptorManager<HttpResponse>
  }
  /** Full-control entry point — also the retry path used by the factories' 401 handler. */
  request: (config: RequestConfig) => Promise<HttpResponse>
  get: <T = unknown>(url: string, options?: RequestOptions) => Promise<HttpResponse<T>>
  delete: <T = unknown>(url: string, options?: RequestOptions) => Promise<HttpResponse<T>>
  post: <T = unknown>(url: string, data?: unknown, options?: RequestOptions) => Promise<HttpResponse<T>>
  put: <T = unknown>(url: string, data?: unknown, options?: RequestOptions) => Promise<HttpResponse<T>>
  patch: <T = unknown>(url: string, data?: unknown, options?: RequestOptions) => Promise<HttpResponse<T>>
}

/**
 * Build the final request URL.
 *
 * Behavior:
 * 1. Absolute URLs (`http://` / `https://`) pass through untouched.
 * 2. Otherwise the path is joined to `baseURL` (trailing/leading slashes trimmed once).
 * 3. If the joined result is still relative (empty `baseURL` — the three stub
 *    instances get `undefined` env vars), it is resolved against
 *    `window.location.origin`, mirroring axios' behavior for missing base and
 *    preventing `new URL()` from throwing `Invalid URL`.
 * 4. `params` are appended as query string entries; `null`/`undefined` values
 *    are skipped so callers can pass optional filters without pre-filtering.
 */
function buildUrl(baseURL: string, url: string, params?: Record<string, unknown>): string {
  const full = /^https?:\/\//i.test(url)
    ? url
    : `${baseURL.replace(/\/$/, '')}/${url.replace(/^\//, '')}`
  const base = full.startsWith('http') ? undefined : window.location.origin
  const parsed = new URL(full, base)

  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value != null) {
        parsed.searchParams.append(key, String(value))
      }
    }
  }

  return parsed.toString()
}

/**
 * Parse a `fetch` `Response` body into `HttpResponse.data`.
 *
 * - `204 No Content` → `null` (no body to read).
 * - JSON content type → parsed object/array; a parse failure resolves to
 *   `null` instead of rejecting, so a malformed body never masks the
 *   original status/error handling.
 * - Anything else → raw text (HTML, CSV, empty bodies...).
 */
async function parseBody(res: Response): Promise<unknown> {
  const type = res.headers.get('content-type') || ''
  if (res.status === 204) {
    return null
  }
  if (type.includes('application/json')) {
    return res.json().catch(() => null)
  }
  return res.text()
}

/**
 * Create a configured fetch client — the fetch equivalent of `axios.create()`.
 *
 * - `baseURL`   — prefix for relative request URLs (default `''`).
 * - `headers`   — default headers sent with every request; per-request
 *                 `config.headers` override them.
 * - `timeout`   — default request timeout in ms; per-request
 *                 `config.timeout` overrides it.
 *
 * The returned client is fully independent: two `createClient()` calls share
 * nothing (separate interceptor registries, defaults, and dispatch closure).
 * Auth interceptors are NOT registered here — that is the factories' job.
 */
export function createClient(options: { baseURL?: string, headers?: Record<string, string>, timeout?: number } = {}): FetchClient {
  const { baseURL = '', headers: defaultHeaders = {}, timeout: defaultTimeout = 0 } = options
  const interceptors = {
    request: createInterceptorManager<RequestConfig>(),
    response: createInterceptorManager<HttpResponse>(),
  }

  /**
   * Perform the actual `fetch` call for a fully-prepared config and
   * normalize the outcome into an `HttpResponse` or an `HttpError`.
   *
   * Steps:
   * 1. Timeout: an `AbortController` aborts the request when
   *    `config.timeout` elapses. A caller-supplied `config.signal` wins.
   * 2. Body: `string` / `FormData` / `Blob` pass through untouched; any
   *    other defined value is JSON-stringified.
   * 3. Headers: defaults ← per-request merge (request wins), then
   *    `Content-Type: application/json` is forced for string bodies, and
   *    deleted for `FormData` so the browser can set the multipart boundary.
   * 4. Result: non-2xx (`!res.ok`) throws an `HttpError` carrying the
   *    normalized response — fetch does not throw on 4xx/5xx, the client
   *    throws for it, matching axios semantics.
   * 5. Errors: an `HttpError` is rethrown untouched; an `AbortError` is
   *    wrapped as an `HttpError` ("timed out or aborted"); anything else
   *    (e.g. the network `TypeError`) bubbles raw — the factories'
   *    `errorHandler` treats "not an HttpError" as a network failure, the
   *    equivalent of axios' missing `error.response`.
   *
   * Note: `response.config` holds the SAME object that was passed in —
   * the 401-retry WeakMap in the factories depends on this identity.
   */
  async function dispatch(config: RequestConfig): Promise<HttpResponse> {
    const controller = new AbortController()
    const timer = config.timeout ? setTimeout(() => controller.abort(), config.timeout) : null
    const url = buildUrl(baseURL, config.url, config.params)

    const body = config.data === undefined
      ? undefined
      : (typeof config.data === 'string' || config.data instanceof FormData || config.data instanceof Blob)
          ? config.data
          : JSON.stringify(config.data)

    const finalHeaders = new Headers({ ...defaultHeaders, ...config.headers })
    if (typeof body === 'string') {
      finalHeaders.set('Content-Type', 'application/json')
    }
    else if (body instanceof FormData) {
      finalHeaders.delete('Content-Type')
    }

    try {
      const res = await fetch(url, {
        method: config.method,
        headers: finalHeaders,
        body,
        signal: config.signal ?? controller.signal,
        credentials: config.credentials,
      })
      const data = await parseBody(res)
      const response: HttpResponse = {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
        data,
        config,
      }
      if (!res.ok) {
        throw new HttpError(`Request failed with status ${res.status}`, { response, request: { url, method: config.method || 'GET' } })
      }
      return response
    }
    catch (err) {
      if (err instanceof HttpError) {
        throw err
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new HttpError('Request timed out or aborted', { request: { url, method: config.method || 'GET' }, cause: err })
      }
      throw err
    }
    finally {
      if (timer) {
        clearTimeout(timer)
      }
    }
  }

  /**
   * Run the full interceptor chain around `dispatch` — the heart of the
   * axios compatibility layer.
   *
   * 1. Normalize the config IN PLACE (`??=`), never rebuilding it with a
   *    spread. This is load-bearing: the factories' 401 handler retries by
   *    calling `client.request(config)` with the SAME object it marked in
   *    its `retriedRequests` WeakMap. A spread-rebuilt config would lose
   *    the WeakMap entry and the "already retried" loop protection would
   *    silently stop working.
   * 2. Request interceptors run LIFO (last registered runs first) — the same
   *    order axios uses. Only `fulfilled` handlers run here; a failing
   *    request interceptor rejects with its real error (the axios factories
   *    mislabel such failures as network errors — a documented deviation).
   * 3. `dispatch` starts immediately after the request chain.
   * 4. Response interceptors wrap the dispatch promise FIFO (first
   *    registered first) via `.then(fulfilled, rejected)`, so a rejected
   *    handler may recover — that is exactly how the 401 retry resolves the
   *    caller's promise with the retried response.
   */
  async function request(config: RequestConfig): Promise<HttpResponse> {
    config.method ??= 'GET'
    config.headers ??= {}
    config.timeout ??= defaultTimeout

    const chain: Array<InterceptorHandler<RequestConfig>> = []
    interceptors.request.forEach(handler => chain.unshift(handler))
    for (const handler of chain) {
      if (handler.fulfilled) {
        config = await handler.fulfilled(config)
      }
    }

    let promise: Promise<HttpResponse> = dispatch(config)
    interceptors.response.forEach((handler) => {
      promise = promise.then(handler.fulfilled, handler.rejected)
    })
    return promise
  }

  // Verb shortcuts: build a fresh config for a first-time call (spreading
  // is safe here — the identity rule only matters for retries), fill in the
  // verb (and payload for post/put/patch), and cast the result so the
  // generic <T> types response.data, mirroring axios' `axios.get<User>()`.
  const client: FetchClient = {
    interceptors,
    request,
    get: <T = unknown>(url: string, options?: RequestOptions) => request({ ...options, url, method: 'GET' }) as Promise<HttpResponse<T>>,
    delete: <T = unknown>(url: string, options?: RequestOptions) => request({ ...options, url, method: 'DELETE' }) as Promise<HttpResponse<T>>,
    post: <T = unknown>(url: string, data?: unknown, options?: RequestOptions) => request({ ...options, url, method: 'POST', data }) as Promise<HttpResponse<T>>,
    put: <T = unknown>(url: string, data?: unknown, options?: RequestOptions) => request({ ...options, url, method: 'PUT', data }) as Promise<HttpResponse<T>>,
    patch: <T = unknown>(url: string, data?: unknown, options?: RequestOptions) => request({ ...options, url, method: 'PATCH', data }) as Promise<HttpResponse<T>>,
  }

  return client
}
