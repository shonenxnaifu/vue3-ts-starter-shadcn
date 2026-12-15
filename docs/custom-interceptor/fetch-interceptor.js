// fetch-interceptor.js — mini axios-style client built on native fetch
export class HttpError extends Error {
  constructor(message, { response, request, cause } = {}) {
    super(message, { cause });
    this.name = "HttpError";
    this.response = response;   // { status, headers, data }
    this.request = request;     // { url, method, headers, body }
  }
}

class InterceptorManager {
  constructor() { this.handlers = []; }
  use(fulfilled, rejected) {
    this.handlers.push({ fulfilled, rejected });
    return this.handlers.length - 1;       // id, for eject()
  }
  eject(id) { if (this.handlers[id]) this.handlers[id] = null; }
  forEach(fn) { this.handlers.forEach(h => h && fn(h)); }
}

function buildUrl(baseURL, url, params) {
  const full = /^https?:\/\//i.test(url) ? url : `${baseURL.replace(/\/$/, "")}/${url.replace(/^\//, "")}`;
  const u = new URL(full);
  if (params) for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.append(k, v);
  return u.toString();
}

async function parseBody(res) {
  const type = res.headers.get("content-type") || "";
  if (res.status === 204) return null;
  if (type.includes("application/json")) return res.json().catch(() => null);
  return res.text();
}

export function createClient({ baseURL = "", headers = {}, timeout = 0 } = {}) {
  const interceptors = { request: new InterceptorManager(), response: new InterceptorManager() };

  // Core: takes a config, performs fetch, returns normalized response.
  async function dispatch(config) {
    const controller = new AbortController();
    const timer = config.timeout ? setTimeout(() => controller.abort(), config.timeout) : null;
    const url = buildUrl(baseURL, config.url, config.params);
    const body = config.data === undefined ? undefined
      : (typeof config.data === "string" || config.data instanceof FormData || config.data instanceof Blob)
        ? config.data : JSON.stringify(config.data);
    const finalHeaders = new Headers({ ...(body && typeof body === "string" ? { "Content-Type": "application/json" } : {}), ...headers, ...config.headers });
    try {
      const res = await fetch(url, {
        method: config.method, headers: finalHeaders, body,
        signal: config.signal ?? controller.signal,
      });
      const data = await parseBody(res);
      const response = { status: res.status, statusText: res.statusText, headers: res.headers, data, config };
      if (!res.ok) throw new HttpError(`Request failed with status ${res.status}`, { response, request: { url, method: config.method } });
      return response;
    } catch (err) {
      if (err.name === "AbortError") throw new HttpError("Request timed out or aborted", { cause: err, request: { url } });
      throw err;
    } finally { if (timer) clearTimeout(timer); }
  }

  // Run request interceptors -> dispatch -> response interceptors (chain like axios).
  async function request(method, url, data, options = {}) {
    let config = { method: method.toUpperCase(), url, data, timeout, headers: {}, ...options };
    const chain = [];
    interceptors.request.forEach(h => chain.unshift(h));          // LIFO for request
    for (const h of chain) if (h.fulfilled) config = await h.fulfilled(config);

    let p = dispatch(config);
    interceptors.response.forEach(h => { p = p.then(h.fulfilled, h.rejected); });
    return p;
  }

  const client = {
    interceptors,
    request: (cfg) => request(cfg.method || "GET", cfg.url, cfg.data, cfg),
    get: (url, opts) => request("GET", url, undefined, opts),
    delete: (url, opts) => request("DELETE", url, undefined, opts),
    post: (url, data, opts) => request("POST", url, data, opts),
    put: (url, data, opts) => request("PUT", url, data, opts),
    patch: (url, data, opts) => request("PATCH", url, data, opts),
  };
  return client;
}
