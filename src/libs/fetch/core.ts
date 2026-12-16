export interface RequestConfig {
  url: string
  method?: string
  data?: unknown
  params?: Record<string, unknown>
  headers?: Record<string, string>
  timeout?: number
  signal?: AbortSignal
  credentials?: RequestCredentials
}

export type RequestOptions = Omit<RequestConfig, 'url' | 'method'>

export interface HttpResponse<T = unknown> {
  status: number
  statusText: string
  headers: Headers
  data: T
  config: RequestConfig
}

interface HttpErrorDetails {
  response?: HttpResponse
  request?: { url: string, method: string }
  cause?: unknown
}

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

export interface InterceptorHandler<T> {
  fulfilled?: (value: T) => T | Promise<T>
  rejected?: (error: unknown) => T | Promise<T> | never
}

export class InterceptorManager<T> {
  private handlers: Array<InterceptorHandler<T> | null> = []

  use(fulfilled: (value: T) => T | Promise<T>, rejected?: (error: unknown) => T | Promise<T> | never): number {
    this.handlers.push({ fulfilled, rejected })
    return this.handlers.length - 1
  }

  eject(id: number): void {
    if (this.handlers[id]) {
      this.handlers[id] = null
    }
  }

  forEach(fn: (handler: InterceptorHandler<T>) => void): void {
    this.handlers.forEach(handler => handler && fn(handler))
  }
}

export interface FetchClient {
  interceptors: {
    request: InterceptorManager<RequestConfig>
    response: InterceptorManager<HttpResponse>
  }
  request: (config: RequestConfig) => Promise<HttpResponse>
  get: <T = unknown>(url: string, options?: RequestOptions) => Promise<HttpResponse<T>>
  delete: <T = unknown>(url: string, options?: RequestOptions) => Promise<HttpResponse<T>>
  post: <T = unknown>(url: string, data?: unknown, options?: RequestOptions) => Promise<HttpResponse<T>>
  put: <T = unknown>(url: string, data?: unknown, options?: RequestOptions) => Promise<HttpResponse<T>>
  patch: <T = unknown>(url: string, data?: unknown, options?: RequestOptions) => Promise<HttpResponse<T>>
}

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

export function createClient(options: { baseURL?: string, headers?: Record<string, string>, timeout?: number } = {}): FetchClient {
  const { baseURL = '', headers: defaultHeaders = {}, timeout: defaultTimeout = 0 } = options
  const interceptors = {
    request: new InterceptorManager<RequestConfig>(),
    response: new InterceptorManager<HttpResponse>(),
  }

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
