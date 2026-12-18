# Fetch Client — `src/libs/fetch/` (implemented)

Status: **implemented and live** for the product list. Axios remains installed
and untouched (coexistence strategy). This doc describes the layer as built.

Related material in this folder:

- `README.md` + `fetch-interceptor.js` + `example.js` — the original JS prototype
- `MIGRATION-PLAN.md` — the approved plan this implementation follows
  (section 5 there has the full axios → fetch mapping table)
- `SECURITY.md` — security review of the kit (verified-safe properties,
  risk register, hardened auth recipe)

---

## 1. Overview

A dependency-free HTTP client built on native `fetch` that keeps the axios
features this app relies on: `interceptors.request.use()` /
`interceptors.response.use()`, typed verb shortcuts, envelope validation,
Bearer injection, and 401 refresh-and-retry.

```ts
import { fetchBase } from '@/libs/fetch'

const { data } = await fetchBase.get<ListProduct>('/products/search', {
  params: { limit: 10, skip: 0 },
})
```

Import path is `@/libs/fetch` — deliberately separate from the axios barrel
`@/libs`, which stays byte-identical.

## 2. File map

| File | Role |
|---|---|
| `src/libs/fetch/core.ts` | Generic client: `HttpError`, `createInterceptorManager`, `createClient`. No app/auth logic — only URL building, the interceptor chain, dispatch, and response normalization |
| `src/libs/fetch/fetch-factory.ts` | `createFetchInstance({ baseURL })` — localStorage variant. Port of `src/libs/axios-factory.ts`: envelope check `code !== '200' && code !== '00'`, 401 retry trigger `'expired token'` |
| `src/libs/fetch/fetch-factory-cookies.ts` | `createFetchInstanceCookies({ baseURL })` — cookies variant. Port of `src/libs/axios-factory-cookies.ts`: envelope check `!response.data && status !== 200`, 401 retry trigger `'Token Expired'` |
| `src/libs/fetch/fetch-instances.ts` | Configured instances: `fetchMock` / `fetchInternal` / `fetchMitra` (stubs — env vars undefined) and `fetchBase` (live → `VITE_APP_BASE_URL`, dummyjson.com) |
| `src/libs/fetch/index.ts` | Barrel: `export * from './core'` + `export * from './fetch-instances'` (factories stay internal, matching the axios layer's surface) |

Layering mirrors axios: **core** = what `Axios.create()` does, **factories** =
the interceptor registration, **instances** = the configured clients.

## 3. Request lifecycle

```
fetchBase.get('/products/search', { params })      // verb shortcut (fresh config)
  └─> request(config)                               // chain runner
        ├─ config normalized IN PLACE: method ??= 'GET', headers ??= {}, timeout ??= default
        ├─ request interceptors (LIFO — last registered runs first)
        │     └─ Bearer injection from useAuthStore()
        ├─ dispatch(config)                         // buildUrl + body + headers + fetch
        │     ├─ non-2xx  → throw HttpError (fetch never throws for 4xx/5xx)
        │     ├─ abort    → HttpError("Request timed out or aborted")
        │     └─ network  → raw TypeError bubbles (no HttpError.response)
        └─ response interceptors (FIFO — first registered runs first)
              ├─ responseHandler: ResponseApi envelope validation
              └─ errorHandler:   network / 401-refresh-retry / status switch
```

The caller's promise resolves with the final `HttpResponse` or rejects with
an `Error`/`HttpError` carrying an Indonesian-language message.

## 4. The 401 refresh-and-retry flow

Ported 1:1 from the axios factories, working with the existing
`src/stores/useAuthStore.ts`:

1. Request fails with `401` and a body whose `message` contains
   `'Token Expired'` (cookies variant) / `'expired token'` (localStorage
   variant), and the config is not in the `retriedRequests` WeakMap.
2. If no refresh is in flight (`authStore._isRefreshing === false`):
   mark the config in the WeakMap → `authStore.refreshAccessToken()` →
   on success, retry the **same config object** via `client.request(config)`
   (request interceptors re-inject the new token from the store);
   on failure → `resetUser()` + redirect to `/login`.
3. If a refresh is already in flight: queue the retry callback with
   `authStore.addFailedRequest(...)` — it fires automatically once the
   in-flight refresh completes.
4. If the retry 401s again: the WeakMap hit skips the refresh branch and the
   status switch's `case 401` resets the user and redirects — **no loop**.

The refresh call itself still travels through axios
(`authService.refreshToken()` → `axiosBase`) until authService migrates;
that is safe and client-agnostic (see MIGRATION-PLAN §3.4.6).

## 5. Design decisions

| Decision | Why |
|---|---|
| `HttpError` is a class | It `extends Error`: `instanceof HttpError` (both factories' error routing) and `instanceof Error` (generic catches) need the real prototype chain; stack traces stay correct |
| `createInterceptorManager()` is a closure factory | Nothing to inherit; closing over `handlers` gives true runtime privacy (`private` class fields are compile-time only); consistent with `createClient()` and the codebase's closure style (Pinia setup stores) |
| `request()` normalizes config **in place** (`??=`) | Retries from the 401 handler must reuse the exact same object so the `retriedRequests` WeakMap entry survives. A spread-rebuilt config would break the loop protection (MIGRATION-PLAN §3.4.1 — the prototype's `example.js` has exactly this bug) |
| Request interceptors run `fulfilled` only | The axios factories also pass `errorHandler` as the request rejected handler, which mislabels request-interceptor failures as network errors. Real errors now bubble as-is (documented deviation) |
| Empty/`undefined` baseURL tolerated | The three stub instances get `undefined` env vars; `buildUrl` resolves relative URLs against `window.location.origin` instead of crashing in `new URL()` |
| `FormData` body → `Content-Type` header deleted | Lets the browser set the multipart boundary; string bodies get `application/json` forced |
| `useAuthStore()` called inside interceptor callbacks only | The chain `factory → useAuthStore → authService → axiosBase` is a cycle that only works because the store is resolved lazily at request time |

Every decision is also documented as JSDoc in the source files
(`core.ts` has detailed per-block explanations).

## 6. Usage

Verb shortcuts (generic types `response.data`, like `axios.get<T>()`):

```ts
import { fetchBase } from '@/libs/fetch'

// GET with query params
const resp = await fetchBase.get<ListProduct>('/products/search', {
  params: { limit: 10, skip: 0, q: 'phone' },
})
console.log(resp.status, resp.data)

// POST with JSON body — auto-stringified, Content-Type set automatically
await fetchBase.post<Product>('/products/add', { title: 'New', price: 99 })

// Cookie-authenticated call — 'include' replaces axios withCredentials
await fetchBase.post<Auth>('/auth/login', { username, password }, { credentials: 'include' })

// File upload — FormData passes through untouched
const form = new FormData()
form.append('file', fileInput.files[0])
await fetchBase.post('/upload', form)

// Full control / retry-shaped entry point
await fetchBase.request({ url: '/products/1', method: 'GET', timeout: 5000 })

// Interceptors with eject (same API as axios)
const id = fetchBase.interceptors.request.use(config => config)
fetchBase.interceptors.request.eject(id)
```

Error handling — `HttpError` mirrors `AxiosError`'s useful parts:

```ts
import { fetchBase, HttpError } from '@/libs/fetch'

try {
  await fetchBase.get('/products/999999')
}
catch (e) {
  if (e instanceof HttpError && e.response) {
    console.error(e.response.status, e.response.data) // HTTP-level failure
  }
  else if (e instanceof HttpError) {
    console.error('timeout/abort') // no response attached
  }
  else {
    console.error('network failure')
  }
}
```

## 7. Live pilot — product list

The layer is exercised by the product list page (`/product`):

| File | Role |
|---|---|
| `src/modules/product/api/productServiceFetch.ts` | `getListProduct()` via `fetchBase` (twin of the axios service, list-only) |
| `src/modules/product/composables/useProductFetchQuery.ts` | `useListProduct()` composable wrapping it in `useQuery` |
| `src/modules/product/components/datatable/DataTable.vue` | Imports the fetch composable (the only 1-line change to an existing file) |

The fetch composable uses a distinct query key (`'list-product-fetch'`) so the
manual test genuinely exercises the fetch path instead of being served from
the axios composable's TanStack cache.

**Manual test:** `npm run dev` → login (`emilys` / `emilyspass` on DummyJSON) →
open Product Management → the table loads through `fetchBase`. In DevTools →
Network, `dummyjson.com/products/search` should carry an
`Authorization: Bearer` header. The add/delete dialogs on that page still use
axios by design (list-only pilot).

## 8. Extending

- **More service functions:** copy the pattern from `productServiceFetch.ts`
  (or follow MIGRATION-PLAN §7's before/after recipe to migrate an axios
  service function — usually a two-line change per call:
  `axiosBase.get(url)` → `fetchBase.get<T>(url)`, `withCredentials: true` →
  `credentials: 'include'`).
- **More instances:** add one line to `fetch-instances.ts` using either
  factory, mirroring `axios-instances.ts`.

## 9. Verification

- `npm run build` — `vue-tsc` type gate + vite build (clean as of writing)
- `npx eslint src/libs/fetch ...` — lint gate (clean)
- Node note: run gates with a modern Node (e.g. nvm `v22.21.1`); the default
  `node` on this machine is `v10.20.1`, which crashes `vue-tsc`/`eslint`
  binaries before they even start.
- No test suite exists in this project — the manual login/CRUD smoke test in
  section 7 is the functional gate.
