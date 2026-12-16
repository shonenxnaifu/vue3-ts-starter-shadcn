# Migration Plan — Native Fetch Client (Axios Coexistence)

Status: approved. Build a native-fetch client with axios-style interceptors as a
**parallel layer**. Axios stays installed, configured, and usable. No existing
file is modified or removed, and no service is rewired.

Related material in this folder:

- `fetch-interceptor.js` — the JS prototype this plan is based on
- `example.js` — prototype usage example
- `README.md` — prototype overview

---

## 1. Context

The project currently runs all HTTP through axios (`src/libs/axios-factory*.ts`).
We want a native-fetch equivalent that keeps the interceptor feature
(auth header injection, response envelope validation, 401 refresh-and-retry)
without pulling in a dependency.

Strategy: **coexistence, gradual adoption**.

- The new client lives in a new folder (`src/libs/fetch/`).
- The axios layer is untouched and remains the default for all services.
- Adoption (switching a service from `axiosBase` to `fetchBase`) can happen
  later, one service at a time, using section 7 as the recipe.
- `package.json` is unchanged. Note: `@vueuse/integrations` lists axios as an
  *optional* peer (only for its `useAxios` helper, never used here), so the
  two clients coexist without dependency conflicts.

## 2. Current axios state (reference — not modified)

| File | Role |
|---|---|
| `src/libs/axios-factory.ts` | localStorage-token variant. Envelope check: `data.code !== '200' && data.code !== '00'`. 401 retry trigger: message includes `'expired token'` |
| `src/libs/axios-factory-cookies.ts` | cookies variant — the one actually used by `axiosBase`. Envelope check: `!response.data && response.status !== 200`. 401 retry trigger: message includes `'Token Expired'` |
| `src/libs/axios-instances.ts` | `axiosMock` / `axiosInternal` / `axiosMitra` (stubs, env vars undefined) and `axiosBase` (live, `VITE_APP_BASE_URL` → dummyjson.com) |
| `src/stores/useAuthStore.ts` | token state, `_isRefreshing`, `addFailedRequest` queue, `refreshAccessToken()` |

Interceptor features that must be ported 1:1:

1. **Request interceptor** — injects `Authorization: Bearer <token>` from
   `useAuthStore().getUser()` at request time.
2. **Response success handler** — validates the `ResponseApi` envelope for
   JSON responses (each variant has its own check, see table above).
3. **Response error handler** —
   - no `error.response` → network error message
   - `401` + token-expired message + not already retried → refresh flow:
     mark config in a `retriedRequests` WeakMap, call
     `authStore.refreshAccessToken()`, retry the SAME config object with the
     new token; if a refresh is already in flight, queue the retry via
     `authStore.addFailedRequest(...)`; on refresh failure → `resetUser()` +
     redirect to `/login`
   - otherwise status switch: 400 / 401 (retried → resetUser + redirect) /
     409 / 500 / default, each rejecting with an Indonesian-language `Error`

Consumers (stay on axios, untouched): `src/modules/auth/api/authService.ts`,
`src/modules/account/api/accountService.ts`,
`src/modules/product/api/productService.ts`,
`src/modules/master/product/api/productService.ts`,
`src/modules/master/user/api/userService.ts`,
plus `src/libs/vue-query.ts` (`AxiosError` type in `MutationConfig`).

## 3. New layer design

```
src/libs/fetch/
├── core.ts                    # generic client — TS port of docs/custom-interceptor/fetch-interceptor.js
├── fetch-factory.ts           # localStorage variant — port of src/libs/axios-factory.ts
├── fetch-factory-cookies.ts  # cookies variant — port of src/libs/axios-factory-cookies.ts
├── fetch-instances.ts        # fetchMock / fetchInternal / fetchMitra / fetchBase
└── index.ts                   # barrel (kept separate from src/libs/index.ts on purpose)
```

Import path: `@/libs/fetch`. The existing barrel `src/libs/index.ts` is NOT
extended, so the axios barrel stays byte-identical.

Layering: `core.ts` is the generic client (interceptor chain, dispatch, error
type — no auth logic). `fetch-factory*.ts` create a core client and register
the auth interceptors, mirroring how `axios-factory*.ts` register interceptors
on an `Axios.create()` instance.

### 3.1 `core.ts` — exports

```ts
export class HttpError extends Error {
  // message, plus:
  response?: { status: number, statusText: string, headers: Headers, data: unknown, config: RequestConfig }
  request?: { url: string, method: string }
}

export interface RequestConfig {
  url: string
  method?: string
  data?: unknown
  params?: Record<string, unknown>
  headers?: Record<string, string>
  timeout?: number
  signal?: AbortSignal
  credentials?: RequestCredentials   // 'include' replaces axios withCredentials
}

export interface HttpResponse<T = unknown> {
  status: number
  statusText: string
  headers: Headers
  data: T
  config: RequestConfig
}

export function createClient(options?: {
  baseURL?: string
  headers?: Record<string, string>
  timeout?: number
}): {
  interceptors: { request: InterceptorManager<RequestConfig>, response: InterceptorManager<HttpResponse> }
  request: (config: RequestConfig) => Promise<HttpResponse>
  get / delete / post / put / patch: axios-shaped shortcuts
}
```

Dispatch behavior (from the prototype, kept as-is):

- request interceptors run LIFO (axios order), response interceptors FIFO
- `interceptors.request.use(fn)` / `interceptors.response.use(ok, fail)` /
  `.eject(id)` — same API as axios
- non-2xx → throws `HttpError` (fetch does not throw on 4xx/5xx, so the client
  throws for it, matching axios behavior)
- `AbortController` + `timeout` → abort produces `HttpError`
- JSON body auto-stringified with `Content-Type: application/json`;
  `FormData` / `Blob` / string passed through untouched
- `204` → `data: null`; JSON parsed (parse failure → `null`); else text

### 3.2 `fetch-factory.ts` / `fetch-factory-cookies.ts` — exports

```ts
export function createFetchInstance(option: { baseURL: string }): Client
// fetch-factory-cookies.ts:
export function createFetchInstanceCookies(option: { baseURL: string }): Client
```

Each factory: `createClient({ baseURL, headers: { 'Content-Type': 'application/json' } })`
then registers the request + response interceptors ported from its axios twin
(section 2 list). The envelope check and the 401 message substring are the
per-variant differences — copy them exactly.

### 3.3 `fetch-instances.ts`

```ts
export const fetchMock = createFetchInstance({ baseURL: import.meta.env.VITE_APP_API_MOCK_BASE_URL })
export const fetchInternal = createFetchInstance({ baseURL: import.meta.env.VITE_APP_API_BASE_URL_INTERNAL })
export const fetchMitra = createFetchInstance({ baseURL: import.meta.env.VITE_APP_API_BASE_URL_MITRA })
export const fetchBase = createFetchInstanceCookies({ baseURL: import.meta.env.VITE_APP_BASE_URL })
```

Same env vars, same stub/live status as the axios instances.

### 3.4 Critical implementation notes

1. **Retry must reuse the SAME config object.** The 401 handler must do
   `config.headers.Authorization = ...; return client.request(config)` on the
   exact object stored in the `retriedRequests` WeakMap. The prototype's
   `example.js` spreads into a new object (`{ ...err.response.config, ... }`)
   — that loses the WeakMap entry and can loop forever. Port the axios
   behavior, not the example.
2. **Second 401 after retry** → falls into the status switch, where the
   `retriedRequests.has(config)` check triggers `resetUser()` +
   `window.location.href = '/login'`. Same as axios.
3. **Lazy store access (circular dependency).** The axios chain is
   `factory → useAuthStore → authService.refreshToken → axiosBase`. It only
   works because the store is called at request time, not at import time.
   Call `useAuthStore()` inside interceptor callbacks only.
4. **Tolerate `undefined` baseURL.** Three stub instances get `undefined` env
   vars. `createClient` must default `baseURL` to `''`, and `buildUrl` must
   resolve relative URLs against `window.location.origin` when the base is
   empty — this matches axios behavior and prevents `new URL()` crashes.
5. **Request-interceptor errors bubble as-is.** The axios factories also pass
   `errorHandler` as the request *rejected* handler, which mislabels any
   request-interceptor failure as a network error. The fetch port runs request
   interceptors with fulfilled handlers only — intentional improvement,
   documented here as a deliberate deviation.
6. **Refresh still goes through axios for now.** The 401 handler calls
   `authStore.refreshAccessToken()` → `authService.refreshToken()` →
   `axiosBase`. That is fine: the refresh flow is client-agnostic, and if the
   refresh call itself fails auth, the axios handler already resets + redirects
   (no loop). This untangles itself naturally when/if authService migrates.
7. **Lint style.** The prototype uses double quotes + semicolons. The project
   uses `@antfu/eslint-config`: single quotes, no semicolons. The TS port must
   conform, plus `strict` mode (`noUnusedLocals`, `noUnusedParameters`).

## 4. Prototype gap analysis

| Needed for production parity | In `fetch-interceptor.js` prototype? |
|---|---|
| Interceptor chain LIFO/FIFO, `eject`, `HttpError`, timeout via `AbortController` | Yes |
| Query-param serialization (`params` → URL) | Yes |
| FormData / Blob / string body passthrough | Yes |
| TypeScript strict types | No — plain JS |
| `credentials: 'include'` (replaces `withCredentials`) | No |
| `ResponseApi` envelope validation in response interceptor | No |
| Pinia `useAuthStore` Bearer injection | No |
| 401 refresh + retry queue (`_isRefreshing`, `addFailedRequest`, `retriedRequests` WeakMap) | No — naive single-retry hint in `example.js` only |
| `undefined` baseURL / relative-URL tolerance | No — `new URL()` would throw |
| antfu lint style | No — semicolons, double quotes |

## 5. Axios → fetch mapping

| axios | fetch client |
|---|---|
| `Axios.create({ baseURL, headers })` | `createClient({ baseURL, headers })` |
| `axios.get(url, { params })` | `client.get(url, { params })` |
| `axios.post(url, data, { withCredentials: true })` | `client.post(url, data, { credentials: 'include' })` |
| `resp.data` (auto-parsed) | `resp.data` (parsed by `parseBody`) |
| `resp.headers['content-type']` | `resp.headers.get('content-type')` |
| throws on 4xx/5xx | client throws `HttpError` on `!res.ok` |
| `error.response` (`AxiosError`) | `err.response` (`HttpError`) |
| `error.response.data` | `err.response.data` |
| `error.config` | `err.response.config` |
| `error.code === 'ERR_NETWORK'` / no `error.response` | `!err.response` on `HttpError` (network/abort) |
| `timeout` option | `AbortController` + `setTimeout` |
| `config.headers.authorization = ...` | `config.headers.Authorization = ...` (plain object, easy to mutate) |
| `axios(config)` (retry, full chain) | `client.request(config)` (same object! see 3.4.1) |
| `AxiosError` type (vue-query, services) | `HttpError` type |
| `AxiosResponse` type (services) | `HttpResponse<T>` type |

## 6. Implementation checklist

No existing file is touched. Each step's acceptance: `vue-tsc` clean + eslint clean.

- [ ] **Step 1 — `src/libs/fetch/core.ts`**
      Port `docs/custom-interceptor/fetch-interceptor.js` to strict TS:
      `HttpError`, `RequestConfig`, `HttpResponse`, `InterceptorManager`,
      `buildUrl`, `parseBody`, `dispatch`, `createClient`. Additions vs the
      prototype: `credentials` pass-through to `fetch()`, `baseURL` default
      `''`, relative-URL resolution against `window.location.origin`
      (see 3.4.4). antfu style.
- [ ] **Step 2 — `src/libs/fetch/fetch-factory.ts`**
      `createFetchInstance` — port `src/libs/axios-factory.ts` interceptor
      logic (Bearer injection, envelope check `code !== '200' && code !== '00'`,
      401 `'expired token'` refresh/retry queue, 400/401/409/500 switch).
      Respect 3.4.1–3.4.7.
- [ ] **Step 3 — `src/libs/fetch/fetch-factory-cookies.ts`**
      `createFetchInstanceCookies` — port `src/libs/axios-factory-cookies.ts`.
      Per-variant differences only: envelope check
      `!response.data && response.status !== 200`, 401 `'Token Expired'`.
- [ ] **Step 4 — `src/libs/fetch/fetch-instances.ts`**
      The 4 instances from 3.3, mirroring `src/libs/axios-instances.ts`.
- [ ] **Step 5 — `src/libs/fetch/index.ts`**
      Barrel: `export * from './core'`, `export * from './fetch-instances'`
      (factories stay internal, matching the axios layer's surface).
- [ ] **Step 6 — gates**
      `npm run build` (vue-tsc + vite) and eslint pass.
- [ ] **Step 7 — optional smoke test (temporary, revert after)**
      In a throwaway component or console: `fetchBase.get('/products/1')`
      against dummyjson.com; confirm response envelope, Bearer header, and a
      forced 401 path. Not committed.

## 7. Adoption guide (reference only — not applied now)

Switching a service from axios to fetch later is a two-line change per call:

```ts
// BEFORE (axios)
import type { AxiosResponse } from 'axios'
import { axiosBase } from '@/libs'

export function detailProduct(id: number | undefined): Promise<Product> {
  return axiosBase.get(`/products/${id}`)
    .then((resp: AxiosResponse) => resp.data)
}

// AFTER (fetch)
import type { HttpResponse } from '@/libs/fetch'
import { fetchBase } from '@/libs/fetch'

export function detailProduct(id: number | undefined): Promise<Product> {
  return fetchBase.get(`/products/${id}`)
    .then(resp => resp.data)
}
```

Cookie-authenticated calls:

```ts
// axios
axiosBase.post('/auth/login', payload, { withCredentials: true })
// fetch
fetchBase.post('/auth/login', payload, { credentials: 'include' })
```

Rules of thumb when adopting:

- One service at a time; verify with the manual login (`emilys` / `emilyspass`
  on DummyJSON) and product/user CRUD before moving to the next.
- `MutationConfig` in `src/libs/vue-query.ts` types errors as `AxiosError`;
  once a mutation's service moves to fetch, use `HttpError` (or a union) in
  that composable's own error type. Do not change `vue-query.ts` globally
  while axios consumers remain.
- `logoutDefault()`/`resetUser()` flows and the router guard read the same
  Pinia/localStorage state — they are client-agnostic and need no change.

## 8. Verification

- `npm run build` — `vue-tsc` is the only automated gate (no test suite exists).
- eslint clean (antfu config).
- Manual smoke (optional, step 7): login, 401 refresh path, product list via
  the new client.

## 9. Out of scope (explicit)

- Removing axios or any `package.json` change
- Modifying/deleting any file in `src/libs/` (axios layer) or `src/stores/`
- Rewiring the 5 service files (`vue-query.ts` included)
- Env fixes — known issues, deliberately untouched:
  `VITE_APP_BASE_URL` missing in `.env.production`; the three stub env vars
  undefined in both env files
- `src/composables/useManualPagination.ts` (already raw fetch, no interceptors)
- `src/mocks/` (unwired)
