# Package Plan — Standalone npm Package for the Fetch Client

Status: **approved, not yet executed.** Extract the fetch client core
(`src/libs/fetch/core.ts`) into a standalone package that anyone can install
with npm, pnpm, bun, or yarn. This doc is the executable checklist; nothing
in this repo's `src/` changes to make it happen.

One publish/install source serves every package manager: npm, pnpm, bun and
yarn all resolve the same registry/git URLs, so the package does zero
per-manager work.

Approved decisions:

| Decision | Value |
|---|---|
| Package contents | Core only — `createClient`, `HttpError`, `createInterceptorManager`, all types |
| Home | Separate, standalone repo (not a workspace in this project) |
| Initial distribution | Git dependency (install straight from GitHub); npm publish later with zero rework |
| Module format | Dual ESM + CJS via tsup, with `.d.ts` |
| License | MIT |
| GitHub user | `shonenxnaifu` → repo `shonenxnaifu/fetch-kit` |
| Name | Scoped: `@shonenxnaifu/fetch-kit` (npm username confirmed = scope owner; no registry check needed) |

Related material in this folder:

- `README.md` + `fetch-interceptor.js` + `example.js` — the original prototype
- `MIGRATION-PLAN.md` — how the layer landed in this app
- `FETCH-CLIENT.md` — documentation of the implemented `src/libs/fetch/` layer
- `SECURITY.md` — security review; its findings are folded into this plan
  (§1a hardening items below)

---

## 1. Scope — what ships vs. what stays

| Part | Ships? | Why |
|---|---|---|
| `src/libs/fetch/core.ts` | ✅ Verbatim (one fix, section 3) | Zero dependencies, pure TS, no app imports — only needs a runtime with global `fetch` (Node 18+, Bun, Deno, all browsers) |
| `fetch-factory.ts` / `fetch-factory-cookies.ts` | ❌ Stays app-side | Hard-wired to this app: `useAuthStore` (Pinia), `ResponseApi` envelope, Indonesian error strings, 401 message substrings |
| `fetch-instances.ts` | ❌ Stays app-side | This app's env vars / baseURLs |

The auth-interceptor logic is documented in the package README as a
**recipe** (code the consumer copies), not shipped as code — it depends on
each consumer's token store. A generic `createAuthInterceptors({ getToken, on401 })`
helper is a possible future addon (section 12).

### 1a. v0.1.0 hardening additions (from `SECURITY.md`)

The security review folded three changes into v0.1.0 scope — these apply to
the **package's** ported core, not this app's `src/libs/fetch/core.ts`
(coexistence: app files stay untouched):

1. **`engines: { node: ">=22" }`** — the technical floor for global `fetch`
   is Node 18, but Node 18 (EOL 2025-04-30) and Node 20 (EOL 2026-04-30) no
   longer receive security fixes; the package floor is the oldest maintained
   LTS (SECURITY.md §4, risk R8).
2. **`RequestConfig.redirect?: RequestRedirect` passthrough** — flows into
   the `fetch` `RequestInit`, so consumers can set `redirect: 'error'` or
   `'manual'` for sensitive flows instead of the default
   follow-up-to-20-redirects behavior (R6).
3. **`createClient` default timeout of 30000 ms** — requests can no longer
   hang forever by default; overridable per request, disabled explicitly
   with `timeout: 0` (R4).

## 2. Portability fix required before porting

`src/libs/fetch/core.ts:89` uses `window.location.origin` — browsers only,
Node has no `window` (Bun is fine). The package version must be
environment-safe:

```ts
// BEFORE (app version — browser-only)
const base = full.startsWith('http') ? undefined : window.location.origin

// AFTER (package version — env-safe)
const isRelative = !/^https?:\/\//i.test(full)
if (isRelative && !globalThis.location?.origin)
  throw new Error(`Cannot resolve relative URL "${full}": provide a baseURL or run in a browser environment`)
const parsed = new URL(full, isRelative ? globalThis.location.origin : undefined)
```

Also declare `engines: { node: ">=22" }` (see §1a / `SECURITY.md` §4) — the
*technical* floor for global `fetch`, `FormData`, `Blob`, `AbortController`
and `Headers` is Node 18, but 18 and 20 are end-of-life and no longer receive
security fixes, so the supported floor is the oldest maintained LTS.

## 3. Repo structure

Location: `/Users/pawitrawarda/Data Pawitra/MYPROJECT/fetch-kit/`
(sibling to `Vue Starter/`).

```
fetch-kit/
├── src/
│   ├── core.ts             # ported from the app + the section-2 fix
│   └── index.ts            # public API barrel: export * from './core'
├── tests/
│   └── core.test.ts        # vitest, mocked global fetch (section 6)
├── dist/                   # COMMITTED to git — see section 5
├── package.json            # section 4
├── tsup.config.ts          # dual ESM + CJS + dts, one command
├── tsconfig.json           # strict, same as this app
├── vitest.config.ts
├── eslint.config.js        # same antfu config as this app
├── README.md               # section 7
├── LICENSE                 # MIT
└── .gitignore              # node_modules — dist is NOT ignored
```

## 4. `package.json` spec

```jsonc
{
  "name": "@shonenxnaifu/fetch-kit",
  "version": "0.1.0",
  "description": "Axios-style interceptors on native fetch — createClient factory, HttpError, zero dependencies",
  "type": "module",
  "main": "./dist/index.cjs",
  "module": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js",
      "require": "./dist/index.cjs"
    }
  },
  "files": ["dist"],
  "engines": { "node": ">=22" },
  "publishConfig": { "access": "public" },
  "scripts": {
    "build": "tsup",
    "test": "vitest run",
    "lint": "eslint ."
  },
  "keywords": ["fetch", "interceptor", "http-client", "axios", "typescript", "zero-dependencies"],
  "license": "MIT",
  "repository": { "type": "git", "url": "git+https://github.com/shonenxnaifu/fetch-kit.git" }
}
```

`publishConfig.access: "public"` — npm defaults **scoped** packages to
restricted/private, which is a paid (Pro/Teams) feature; publishing a scoped
package *publicly is free* but must be declared explicitly — either via this
one-time `package.json` field or the `--access public` flag on every
publish. Inert during the git-dependency phase; it matters only when
registry publishing happens (§11).

`tsup.config.ts`:

```ts
import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
})
```

## 5. Git-dependency mechanics — why `dist/` is committed

Git dependencies install whatever is in the repo. Package managers do NOT
run build scripts for them (pnpm blocks postinstall scripts by default; bun
has its own trust model; a `prepare` build is unreliable across managers).
So the built artifacts live in the repo:

- `npm run build` (tsup) → verify `dist/` → commit it
- Tag every release so consumers can pin:
  `github:shonenxnaifu/fetch-kit#v0.1.0`
- `.gitignore` ignores `node_modules` but NOT `dist`

This is the standard, boring, reliable pattern for git-distributed packages.
When npm publishing happens later, the same committed `dist/` is what gets
uploaded — zero rework.

## 6. Test matrix (`tests/core.test.ts`, vitest + mocked `globalThis.fetch`)

| # | Case | Asserts |
|---|---|---|
| 1 | `get` with `params` | URL joined to `baseURL`, query string serialized, `null`/`undefined` params skipped |
| 2 | Absolute URL passthrough | `baseURL` ignored for `http(s)://` URLs |
| 3 | JSON body | Plain object auto-stringified, `Content-Type: application/json` set |
| 4 | `FormData` body | Passed through untouched, `Content-Type` header removed (browser sets boundary) |
| 5 | Non-2xx | Throws `HttpError` with `response.status/data/config` populated |
| 6 | Timeout | `AbortController` fires → `HttpError` "Request timed out or aborted" |
| 7 | Request interceptors | Run LIFO (last registered first), config mutated in place |
| 8 | Response interceptors | Run FIFO; a `rejected` handler can recover (retry pattern resolves the outer promise) |
| 9 | `eject(id)` | Interceptor deactivated without shifting other ids |
| 10 | **Retry identity** | `response.config` is the SAME object passed in — a WeakMap keyed on the original config survives `client.request(config)` retries |
| 11 | `204` response | `data` resolves to `null` |
| 12 | `credentials` | Passed through to the `fetch` call |
| 13 | Relative URL, no `location` (simulated Node) | Descriptive error instead of `new URL()` "Invalid URL" |
| 14 | `redirect` passthrough | `RequestConfig.redirect` (e.g. `'error'`) reaches the `fetch` `RequestInit` |
| 15 | Default timeout | Unspecified timeout → package default (30 s) applies; explicit `timeout: 0` disables it |

## 7. README requirements

1. **Install** — all four managers, git dependency form:

   ```
   npm install github:shonenxnaifu/fetch-kit
   pnpm add github:shonenxnaifu/fetch-kit
   bun add github:shonenxnaifu/fetch-kit
   yarn add github:shonenxnaifu/fetch-kit
   ```

   plus version pinning (`#v0.1.0`) and the future
   `npm install @shonenxnaifu/fetch-kit` line for after registry publishing.
2. **Quickstart** — `createClient({ baseURL })`, verb shortcuts with
   `<T>` generics, `interceptors.request.use` / `response.use`, `eject`,
   `HttpError` handling, `credentials: 'include'`, FormData, timeout.
3. **Auth-interceptor recipe** — the pattern from this app's
   `fetch-factory-cookies.ts` (Bearer injection + 401 refresh-and-retry),
   with the two gotchas spelled out:
   - retry must reuse the **same config object** (WeakMap loop protection
     depends on object identity — spreading breaks it)
   - call the token store lazily inside interceptor callbacks (circular-import
     safety)
4. Environment support table: browsers, Node 18+, Bun, Deno.
5. Comparison blurb vs existing packages (most monkey-patch global `fetch`;
   this one is a client factory with the axios API surface).

## 8. Name decision — scoped `@shonenxnaifu/fetch-kit`

Fixed at decision time; **no registry verification needed** for the
git-dependency phase — installing from GitHub reads the repo's
`package.json` directly and never consults the npm registry.

- **Scope ownership**: npm scopes are owned by the account/org of the same
  name — npm username confirmed as `shonenxnaifu`, so `@shonenxnaifu` is
  guaranteed available when registry publishing happens (§11).
- **Why scoped**: the unscoped candidates are all taken (`fetch-interceptor`,
  `fetch-intercept`, `fetch-interceptors`, `axios-fetch-interceptors`);
  scoping removes the collision problem entirely.
- **Pricing note**: public scoped packages are **free**; only
  *private/restricted* scoped packages are a paid (Pro/Teams) feature — and
  restricted is npm's **default** for scoped publishes, which is why
  `publishConfig.access: "public"` (§4) is required to publish for free.

## 9. Release flow

- [ ] Scaffold repo at the section-3 path (name fixed — section 8, no verification step)
- [ ] Port `src/core.ts` with the section-2 fix, add `src/index.ts`
- [ ] `package.json` (section 4), tsup/tsconfig/vitest/eslint configs
- [ ] `npm install` → `npm run build` → verify `dist/` (ESM + CJS + dts)
- [ ] Write `tests/core.test.ts` (section 6) → `npm run test` green
- [ ] README (section 7) + MIT LICENSE + `.gitignore`
- [ ] `npm run lint` green (antfu)
- [ ] `git init` → commit everything **including `dist/`** → tag `v0.1.0`
- [ ] **Manual step (you):** create an empty repo `github.com/shonenxnaifu/fetch-kit`
      (no README/license — the local one is the source of truth)
- [ ] Push:

  ```bash
  git remote add origin git@github.com:shonenxnaifu/fetch-kit.git
  # or: git remote add origin https://github.com/shonenxnaifu/fetch-kit.git
  git push -u origin main --tags
  ```

## 10. Verification checklist (end-to-end)

- [ ] Scratch project installs from the **local path** (`file:../fetch-kit`)
      with npm AND pnpm AND bun
- [ ] After GitHub push: install via `github:shonenxnaifu/fetch-kit` resolves
- [ ] ESM import works: `import { createClient } from '@shonenxnaifu/fetch-kit'`
- [ ] CJS require works: `const { createClient } = require('@shonenxnaifu/fetch-kit')`
- [ ] TypeScript consumer: types resolve from `dist/index.d.ts` (hover works,
      no `any`)
- [ ] All gates green in the package repo: build, lint, test

## 11. Follow-ups enabled by this (not part of v0.1.0)

- **npm publish** — `npm publish` uploads the same committed `dist/`; the
  README's install lines get the registry form added; `publishConfig.access`
  (§4) already makes it a free public publish, no `--access` flag needed
- **App adoption** — this app's `src/libs/fetch/core.ts` becomes a one-line
  re-export of the package (`export * from '@shonenxnaifu/fetch-kit'`), the
  factories keep working unchanged
- **Auth addon** — generic `createAuthInterceptors({ getToken, on401 })`
  shipped in the package so consumers don't copy the recipe

## 12. Explicitly out of scope

- Any change to this app's `src/` (factories, instances, services stay as-is)
- Publishing to the npm registry (git dependency only for now)
- The Pinia-coupled auth factories as package code
- `docs/` files in this repo beyond this plan
