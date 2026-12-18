# Security Review — Fetch Kit

Status: review completed; findings folded into the package plan
(`PACKAGE-PLAN.md` §1a) and the recipe guidance below. No `src/` changes —
the app's files stay untouched; recipe-level mitigations are documented for
adoption by consumers (including this app's factories, later, if desired).
Post-review addendum (2026-12): §8 cross-references the 2026 axios advisory
batch; as a result the app's axios pin was bumped from exact `1.13.2` to
`^1.22.0` (dependency-level change only, no source-code change).

Related material in this folder:

- `README.md` + `fetch-interceptor.js` + `example.js` — the original prototype
- `MIGRATION-PLAN.md` — how the layer landed in this app
- `FETCH-CLIENT.md` — documentation of the implemented `src/libs/fetch/` layer
- `PACKAGE-PLAN.md` — the standalone-package plan (carries this review's
  v0.1.0 hardening items)

---

## 1. Scope & threat model

Reviewed: the kit itself (`src/libs/fetch/core.ts`), the auth-interceptor
recipe implemented by the app's factories, and the planned distribution model
(git-dependency package).

Two execution contexts, different threat profiles:

| Context | What contains the damage | Primary risks |
|---|---|---|
| Browser (this app today) | Same-origin policy + CORS — a cross-origin request needs the server's cooperation | Token leakage via logging (R3), credential scope (R5) |
| Node / Bun server (enabled by the package) | **Nothing** — no CORS on the server | SSRF via absolute URLs (R1), token attachment to third-party hosts (R2), runtime patch level (R8) |

Trust boundary: caller code → kit (`createClient` + interceptors) → runtime
`fetch()` (header validation, TLS) → network. The kit deliberately delegates
the last hop to the platform — that is correct, and it makes the runtime's
patch level part of the consumer's security posture (section 4).

## 2. Verified-safe properties (checked in code)

| # | Property | Evidence |
|---|---|---|
| S1 | Zero runtime dependencies | No `dependencies` — minimal transitive supply-chain surface |
| S2 | No monkey-patching, no dynamic code execution | Unlike `fetch-intercept`-style libraries, the kit wraps only its own calls; no `eval`, no global patching |
| S3 | Query params properly encoded | `buildUrl` uses `URLSearchParams.append()` — percent-encoding is handled by the platform; no query-string injection |
| S4 | No prototype pollution | Header merge uses object spread (CreateDataProperty semantics — `__proto__`/`constructor` become ordinary own keys, never setters) and `new Headers()` validates names/values per the WHATWG spec |
| S5 | Header validation delegated to the runtime's `fetch()` | undici's CRLF header-injection history (CVE-2022-31150 in `undici.request`; CVE-2026-15157 in the HTTP/1.1 dispatcher via duck-typed blob bodies, fixed in 6.28.0 / 7.29.0 / 8.9.0) explicitly **does not affect the `fetch()` path** — fetch validates headers before dispatch. The kit passes native `Blob`/`FormData` objects only, never hand-built duck-typed bodies |
| S6 | The core never logs | No `console` in `core.ts` — no built-in channel for token/body leakage; tokens live in the consumer's store, not the kit |
| S7 | The 401-retry is replay-safe | The retry only triggers when the server rejected *authentication* — the request was never executed, so the retried request cannot double-apply side effects. This holds only while the retry trigger stays this narrow (guardrail R10) |
| S8 | Login redirect is not an open redirect | Both factories use the hardcoded relative path `/login` in `window.location.href` — no attacker-controlled URL reaches it |

## 3. Risk register

| ID | Risk | Severity | Context & mitigation |
|---|---|---|---|
| R1 | **SSRF via absolute-URL passthrough** — `buildUrl` forwards any `http(s)://` URL untouched | High (Node/Bun), contained (browser) | Treat URLs as trusted configuration, never user input. Node context: an attacker-influenced URL can reach cloud metadata (`169.254.169.254`), localhost services, internal panels. Future hardening option for the package: `allowedOrigins` / `allowAbsoluteUrls: false` enforced in `buildUrl` |
| R2 | **Bearer injected regardless of destination host** — the auth recipe's request interceptor attaches the token to every config, including absolute third-party URLs | High (with R1) | Scope token injection — see §3.1 recipe below. This is the single most important recipe change |
| R3 | **Token/secret leakage through `HttpError`** — `err.response.config.headers` contains the injected `Authorization` header; `err.response.data` contains the raw body | Medium | Redact before logging — see §3.2. Never send a raw `HttpError` to telemetry/logs |
| R4 | **No default timeout** — `timeout: 0` means hang forever | Medium (availability) | Set a default in `createClient`/factories — see §3.3. Carried into package v0.1.0 (PACKAGE-PLAN §1a) |
| R5 | `credentials: 'include'` sends cookies to whatever origin the request hits | Medium | Only for first-party origins; pair with the R2 origin check. Browser default (`same-origin`) is the safe fallback |
| R6 | `redirect` not controllable via `RequestConfig` — fetch follows up to 20 redirects by default | Low | Maintained runtimes strip `Authorization` on cross-origin redirects per the fetch spec; the gap matters on unpatched runtimes and for strict flows. Carried into package v0.1.0 as a `redirect` passthrough option |
| R7 | Unbounded body handling — responses buffered whole by `parseBody`, request payloads likewise uncapped | Low (availability) | Hostile endpoints can return huge payloads (request size matters only with attacker-influenced input); consumers can pre-check `content-length` or cap streams. Documented, not enforced — same class as the 2026 axios size-limit CVEs, see §8 |
| R8 | **Runtime trust boundary** — header validation/TLS correctness depends on a maintained runtime | Medium | Node 18: EOL 2025-04-30 (final 18.20.8, ~31 unfixed vulns); Node 20: EOL 2026-04-30. Supported LTS: 22 / 24 / 26. Package `engines` floor set to `>=22` (PACKAGE-PLAN §1a) |
| R9 | Secrets placed in `params` end up in URLs → server access logs, proxies, browser history | Guidance | Never put tokens/PII in query params; bodies and headers are the right channels |
| R10 | **Retry scope creep** — extending retries beyond the 401-pre-execution trigger (e.g. network/5xx retries) makes POST double-execution possible | Guidance | Keep the retry trigger narrow (auth failure before execution), or restrict broader retries to idempotent methods (GET/HEAD/PUT/DELETE) |
| R11 | Git-dependency trust — consumers get exactly what is committed to the repo | Low | Installers run no build scripts for git deps (pnpm blocks by default; bun trust model) — good. Harden with signed tags (`git tag -s`), documented fingerprints; enable npm provenance when registry publishing happens |
| R12 | Adjacent app note (outside kit scope): auth tokens stored in `localStorage` (`useAuthStore`) — readable by any XSS | Note | App-level architecture decision, unaffected by the fetch kit. Standard hardening would move to httpOnly cookies |

## 3.1 Origin-scoped Bearer injection (mitigates R1 + R2 + R5)

The recipe the package README should publish — and the shape this app's
factories can adopt later:

```ts
const TRUSTED_ORIGINS = ['https://dummyjson.com']

function isTrustedTarget(url: string): boolean {
  // Relative paths are safe: they resolve against the client's own baseURL.
  if (!/^https?:\/\//i.test(url))
    return true
  return TRUSTED_ORIGINS.some(origin => url.startsWith(origin))
}

client.interceptors.request.use((config) => {
  const token = getAccessToken()
  if (token && isTrustedTarget(config.url)) {
    config.headers = config.headers ?? {}
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})
```

With this guard, even an attacker-influenced absolute URL can no longer
receive the Authorization header or, combined with `credentials: 'include'`,
the user's cookies.

## 3.2 Error redaction (mitigates R3)

`HttpError` is convenient — which makes it dangerous in logs. Redact before
any `console.error` / telemetry:

```ts
function redactError(error: HttpError): HttpError {
  if (error.response?.config.headers)
    delete error.response.config.headers.Authorization
  return error
}

try {
  await client.get('/orders')
}
catch (e) {
  if (e instanceof HttpError) {
    // Log only safe fields — never the raw error object.
    console.error('request failed:', redactError(e).message, e.response?.status)
  }
}
```

Also avoid logging full `err.response.data` — response bodies can contain
PII or session material.

## 3.3 Default timeout (mitigates R4)

Hanging requests pin consumers' workers and enable slow-decay resource
exhaustion. Set a default at creation; allow per-request override and an
explicit opt-out:

```ts
const client = createClient({ baseURL, timeout: 15000 })
await client.get('/slow', { timeout: 60000 }) // override
await client.get('/stream', { timeout: 0 })   // explicit opt-out
```

Package v0.1.0 ships a default of 30000 ms (PACKAGE-PLAN §1a).

## 3.4 Retry guardrail (mitigates R10)

The existing 401 trigger is safe by construction. Keep it that way:

- Only retry when the failure is **auth rejection before execution** (401 +
  token-expired message), as both factories already do.
- If retries are ever extended to network/5xx errors, gate them on idempotent
  methods (`GET`, `HEAD`, `PUT`, `DELETE`) — a retried `POST` can double-charge,
  double-create, double-send.

## 4. Runtime patching policy (R8)

| Runtime | Status (as of writing) | Note |
|---|---|---|
| Node 18 | EOL 2025-04-30 | Final release 18.20.8; ~31 published vulns never backported |
| Node 20 | EOL 2026-04-30 | — |
| Node 22 | Supported until 2027-04-30 | Package `engines` floor |
| Node 24 / 26 | Supported until 2028 / 2029 | Preferred targets |
| Bun / Deno / browsers | Follow their release channels | Same principle: global-`fetch` implementation receives the security fixes |

Sources: nodejs.org release schedule, endoflife.org/nodejs.

The kit's header-validation safety (S5) is only as good as the runtime's
patch level — that is why the package's `engines` floor is a security
decision, not just a feature-compatibility one. (Adjacent, tooling-only
note: this dev machine's default `node` is v10.20.1 — gates must run via nvm
Node 22+; irrelevant to the published package but relevant to anyone
building it here.)

## 5. Supply-chain posture (R11)

| Property | Status |
|---|---|
| Runtime dependencies | Zero — no transitive supply-chain risk |
| Install-time code execution for git deps | None — package managers run no build scripts for git dependencies; `dist/` is committed prebuilt |
| Registry payload (future publish) | `files: ["dist"]` limits what is uploaded |
| Artifact integrity | Recommendation: sign release tags (`git tag -s v0.1.0`), document the fingerprint in the README |
| Build dependencies | tsup / vitest / eslint / typescript — dev-only, never shipped |

## 6. Package impact — approved v0.1.0 hardening (see PACKAGE-PLAN §1a)

1. `engines: { node: ">=22" }` — replaces the earlier `>=18` floor (R8)
2. `RequestConfig.redirect?: RequestRedirect` passthrough — flows into the
   `fetch` `RequestInit` so consumers can set `redirect: 'error'` /
   `'manual'` for sensitive flows (R6)
3. `createClient` default timeout of 30000 ms, overridable per request,
   disable with `timeout: 0` (R4)

Test matrix additions for all three live in `PACKAGE-PLAN.md` §6.

## 7. Out of review scope

- The app's axios layer (legacy, untouched)
- The app's token-storage choice (`localStorage`, R12) — noted, not acted on
- TLS configuration, DNS, proxy behavior — delegated to the runtime/OS
- The unwired `src/mocks/` fetch patch

---

## 8. 2026 axios CVE cross-reference

Reviewed: 2026-12-18, prompted by the 2026 axios advisory batch. Latest
axios release at review time: 1.22.0 (2026-12-02). The app was pinned to
exact `1.13.2`, which sat inside ~10 advisory ranges; resolved by the
`^1.22.0` bump (no source-code change).

### 8.1 The app's axios 1.13.2 — version-affected, usage-profile-safe

| CVE (2026) | Class | Fixed in | Exploitable via this app? |
|---|---|---|---|
| CVE-2026-67312 | DoS via `formToJSON` recursion (crafted FormData) | 1.18.0 | No — services never send FormData |
| CVE-2026-151515 (+ `toFormData` serializer advisory) | Heap-exhaustion DoS via `{length: N}` in serialized objects | 1.21.0 | No — JSON-only bodies, no multipart/url-encoded |
| CVE-2026-44496 | ReDoS via XSRF cookie-name regex (browser) | 1.16.0 | ~No — attacker cannot influence the app's `xsrfCookieName` config |
| CVE-2026-44488 | Fetch adapter ignores request/response size limits | 1.16.0 | No — app uses the default browser XHR adapter, not the fetch adapter |
| CVE-2026-67318 | HTTP/2 DoS (`httpVersion: 2` + attacker streams) | open at review time | No — browser-only, never sets `httpVersion` |
| CVE-2025-62718 (GHSA-3p68-rc4w-qgx5) | NO_PROXY hostname-normalization bypass → SSRF | 1.15.0 | No — no proxy/NO_PROXY config, URLs hardcoded |
| CVE-2026-42038 | no_proxy IP-alias bypass → SSRF | 1.15.1 | No — same |
| CVE-2026-40175 | Header-injection chain (needs a separate proto-pollution bug in the stack) | — (all versions) | No — no untrusted config merging |
| maxBodyLength bypass (string streams) | Node HTTP/1 transport counts UTF-16, writes UTF-8 | 1.21.0 | No — browser app |
| maxContentLength bypass (`data:` URL base64 flag) | Node adapter `data:` URL handling | 1.21.0 | No — no `data:` URLs |

Not in range (introduced after 1.13.2): CVE-2026-67315 (`0.0.0.0` loopback
miss, 1.15.0–1.16.1), CVE-2026-44492 (IPv4-mapped IPv6, 1.15.0–1.16.0),
CVE-2026-101907 (`maxRedirects: 0` unenforced in the fetch adapter,
1.17.0–1.20.0), CVE-2026-101903 (`data:` URL parse DoS, introduced ≥1.16.x).

Verdict: version-stale but practically unexploitable through this app's
usage profile (browser-only, hardcoded URLs, JSON bodies, no
FormData/proxy/`data:`-URLs). The exact pin would have kept it there
forever — the `^1.22.0` bump resolves all published ranges at once.

### 8.2 The fetch-kit — no direct hit; overlapping classes already tracked

| 2026 CVE class | Fetch-kit status |
|---|---|
| NO_PROXY / proxy / loopback bypass family (62718, 42038, 44492, 67315) | **Structurally absent** — the kit has no proxy logic at all; requests go through runtime `fetch` |
| `data:` URL machinery (101903, maxContentLength bypass) | **Absent** — `buildUrl` only special-cases `http(s)`; a `data:` string would just become a path on `baseURL`; the kit has no data-URL parser |
| XSRF / cookie logic (44496) | **Absent** — the kit touches no cookies |
| Form serialization DoS (`formToJSON`, `toFormData`) | **Absent** — native `FormData` is passed straight to `fetch`; no custom serializers (that surface belongs to the runtime — S5 / R8 patching policy) |
| Redirect-based SSRF (101907 — `maxRedirects: 0` unenforced in axios's fetch adapter) | **Already tracked as R6** — v0.1.0 adds `redirect` passthrough, and native `fetch` enforces `redirect: 'error'` at the platform level, not in library code |
| Size limits (44488, maxBodyLength/maxContentLength bypasses) | **Already tracked as R7** — unbounded request/response body handling; the v0.1.0 default timeout covers the hang class, consumer-level caps cover the bulk class |
| Header-injection chain (40175) | **Mitigated by design** — S4/S5: spread copies own-properties only, validation delegated to native `Headers`/`fetch`; no custom header serializer exists in the kit |
| HTTP/2 transport DoS (67318) | **Delegated to the runtime** (undici) — covered by the R8 patching policy |

Conclusion: no 2026 axios CVE directly affects the fetch-kit (different
codebase), and the two CVE classes that conceptually overlap — redirect
enforcement and size limits — were already in the risk register with
v0.1.0 mitigations before this review. The axios layer's exposure was
resolved by the version bump, not by the migration.
