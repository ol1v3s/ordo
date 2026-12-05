# Recent Changes

This is Ordo's rolling, human-readable record of recent meaningful product and
engineering changes. For what Ordo does today, see
[PRODUCT_OVERVIEW.md](PRODUCT_OVERVIEW.md). GitHub pull requests and issues remain
the permanent, complete archive.

## Maintenance

- Record meaningful merged PRs or completed changes, not individual commits,
  pushes, or every bounded correction within a larger feature. Update this file
  in the implementation PR when appropriate.
- Each entry includes the merge/completion date, a linked PR number (and issue
  number where useful), a short human title, and 1–3 concise bullets describing
  what materially changed.
- Keep entries **newest first**, with **at most 20 entries**. When adding entry
  21, remove the oldest entry. This cap keeps the file readable; GitHub retains
  the full history.
- Skip trivial typo-only or formatting-only changes and mechanical maintenance
  with no meaningful product or engineering effect.
- Do not backfill older history. The completed **Ordo UX V3 work governed by
  [#127](https://github.com/OL1V3S/ordo/issues/127)** is the starting point for
  this history.

## History

### 2026-12-04 — Web: lazy pages and cached page data

[Issue #366](https://github.com/OL1V3S/ordo/issues/366)

- Each web page's code loads only when it opens, so the first download is smaller. Charts load with Analytics. Once the app is idle after sign-in, the other page files load in the background so the first visit is not slower.
- A page you already visited shows its data at once, then refreshes in the background. Every write clears the cache; it lives in memory only, for 5 minutes. An edit made in another tab shows up here after the background refresh. No API, auth or hosting change.

### 2026-11-04 — Reports: daily spending pace and category trend

[Issue #359](https://github.com/OL1V3S/ordo/issues/359)

- Reports on web and iPhone add a spending-pace line (running total by day, against last month) and a stacked category chart over six months, each with an exact data table.
- The cash-flow response gains `days` and `categories` on every month; existing fields are unchanged. Until the backend is deployed, both charts show an empty state.

### 2026-11-04 — Reports: category share donut and six-month net line

[Issue #357](https://github.com/OL1V3S/ordo/issues/357) · [PR #358](https://github.com/OL1V3S/ordo/pull/358)

- Reports on web and iPhone show a donut of the month's spending by category (top five plus "Other" above six) above the unchanged ranked list.
- The six-month chart overlays a dashed net line with a highlighted zero line; the exact table already lists net. Charts only; no backend, API or schema change.

### 2026-11-03 — Web: access token kept in memory only

[Issue #337](https://github.com/OL1V3S/ordo/issues/337) · [PR #354](https://github.com/OL1V3S/ordo/pull/354)

- The web app no longer stores the access token in the browser. It lives in the tab's memory and is fetched through the HttpOnly session cookie on every page load, so script cannot read it from storage. A token left by an older version is deleted.
- Page load now waits for that refresh: a loading view (with a "taking longer than usual" note after 4 seconds) replaces sign-in, and it retries if the server cannot be reached. Reloading with cookies blocked signs you out. English and Spanish; no backend, API or iOS change.

### 2026-11-03 — JWT signing-key rotation

[Issue #338](https://github.com/OL1V3S/ordo/issues/338) · [PR #352](https://github.com/OL1V3S/ordo/pull/352)

- New optional `Jwt:PreviousKey` validates access tokens signed with the old key; the current `Jwt:Key` still signs. Unset, nothing changes and no new production secret is needed to deploy.
- Runbook gets a planned (three-deploy) and an emergency rotation procedure, plus an optional owner-run end-all-sessions step. No schema, endpoint or client change.

### 2026-11-03 — Request IDs and support references

[Issue #340](https://github.com/OL1V3S/ordo/issues/340) · [PR #353](https://github.com/OL1V3S/ordo/pull/353)

- Every API response now has an `X-Request-Id` (server-generated). Error bodies also carry `requestId`, and each request writes one privacy-safe `request_complete` log line, so a reported failure can be found in the host log. Additive; no status, body shape or auth change.
- The web app shows the ID after a server error as a reference to share (English and Spanish). iPhone display is a separate slice. Runbook adds release and rollback evidence.

### 2026-11-03 — Browser smoke tests for core money flows

[Issue #336](https://github.com/OL1V3S/ordo/issues/336) · [PR #350](https://github.com/OL1V3S/ordo/pull/350)

- Playwright tests run the web app against a local API and a disposable PostgreSQL database: sign in, add an expense, add a deposit, set a budget limit, link a paycheck deposit. Test tooling and a new non-required CI job only; no app change.
- A guard allows only local `budget_planner_test_e2e` and ignores any inherited production connection string. See `docs/verification.md`.

### 2026-11-03 — Access tokens end with their session

[Issue #337](https://github.com/OL1V3S/ordo/issues/337) · [PR #351](https://github.com/OL1V3S/ordo/pull/351)

- Every request with a bearer token now checks the token still belongs to a live session (or, for `/login` tokens, the user's current security stamp). Sign-out, password reset, reuse detection, eviction and expiry end a token on its next request instead of up to 2 hours later. The session id in the token is protected, never bare.
- No schema, endpoint or response change. Tokens issued before the deploy get one `401`, then web and iOS refresh and retry. Web memory-only token is a separate PR.

### 2026-11-03 — Paychecks in Needs your attention

[Issue #346](https://github.com/OL1V3S/ordo/issues/346) · [PR #347](https://github.com/OL1V3S/ordo/pull/347)

- Home flags paychecks expected now or not recorded (window passed in the last 30 days, no linked inflow). New `paycheckAttention` section; older apps ignore it. Read-only, no schema change.
- Needs your attention is hidden when nothing needs attention. Paychecks in that card no longer repeat in Coming Up. Web and iOS, English and Spanish.

### 2026-11-03 — One budget limit per category and month

[Issue #334](https://github.com/OL1V3S/ordo/issues/334)

- Budget categories are saved in canonical form (`Food` = `food`). Negative, over-precise and out-of-range limits are rejected; zero is allowed. Saving is an atomic upsert backed by a new unique index.
- The migration deletes nothing and aborts if existing rows are duplicates or non-canonical, so the owner runs a pre-check first. Web and iOS show localized messages for the new rejections.

### 2026-11-03 — Per-IP limits on sign-in and email endpoints

[Issue #332](https://github.com/OL1V3S/ordo/issues/332)

- Sign-in endpoints allow 20 requests a minute per client IP; register, resend and forgot-password allow 10. Over the limit returns the usual `429`, before any password hash or account lookup.
- The client IP comes from the rightmost `X-Forwarded-For` entry (Render's edge). Limits are in memory and reset on restart. No config, schema, web or iOS change.

### 2026-11-03 — Readiness check and deploy smoke script

[Issue #335](https://github.com/OL1V3S/ordo/issues/335)

- Added anonymous `/health/ready` (database reachability, fixed body, 503 when down); `/health` stays DB-free.
- Added `scripts/smoke-deploy.sh` and runbook guidance for post-deploy smoke and uptime monitors.

### 2026-11-03 — Budget limit save binds a request DTO

[PR #342](https://github.com/OL1V3S/ordo/pull/342) · [Issue #331](https://github.com/OL1V3S/ordo/issues/331)

- `POST /api/BudgetLimits` now binds a request type with `category`, `limitAmount` and `monthYear`, and returns a response type. Status codes and error texts are unchanged.
- The response no longer includes the always-null `user` key. No schema, web or iOS change.

### 2026-11-02 — Resend and forgot-password emails send in the background

[PR #324](https://github.com/OL1V3S/ordo/pull/324) · [Issue #319](https://github.com/OL1V3S/ordo/issues/319)

- Resend-confirmation and forgot-password now queue the email for an in-process worker, so response time no longer shows whether an account exists. Queued emails are lost on restart; the user can ask again.
- A non-delivery error or cancellation during the send now returns the normal `200`/`202` instead of `500` for existing accounts. Forgot-password sends to the stored address. No config, schema, web or iOS change.

### 2026-11-02 — Sign-in timing and reset-password no longer reveal accounts

[PR #323](https://github.com/OL1V3S/ordo/pull/323) · [Issue #319](https://github.com/OL1V3S/ordo/issues/319)

- Unknown emails and locked accounts now pay one dummy password hash at sign-in, so response time no longer shows whether an account exists. The stored hash of a locked account is still never checked.
- `reset-password` answers an unknown email with the same `InvalidToken` error as a known email with a bad token. No config, schema, web or iOS change. Resend and forgot-password timing follow in a second PR.

### 2026-11-02 — Access tokens must carry Ordo issuer and audience

[PR #322](https://github.com/OL1V3S/ordo/pull/322) · [Issue #301](https://github.com/OL1V3S/ordo/issues/301)

- The API now rejects access tokens whose `iss` is not `ordo-api` or whose `aud` does not include `ordo-clients` (phase 2 of #301). Tokens from before phase 1 carry neither and get `401`; web and iOS refresh or sign in again.
- Signature, lifetime and clock-skew checks are unchanged. No config, schema, web or iOS change.

### 2026-11-02 — Sign-in no longer reveals unconfirmed accounts

[PR #320](https://github.com/OL1V3S/ordo/pull/320) · [Issue #318](https://github.com/OL1V3S/ordo/issues/318)

- A correct password on an unconfirmed account now gets the same "incorrect email or password" answer as a wrong password, on all three sign-in endpoints. No email is sent from sign-in.
- Web and iOS show a neutral "Just created an account? Confirm your email first." hint with an inline "Resend confirmation email" button after any such failure.

### 2026-10-24 — Registration no longer reveals existing accounts

[PR #317](https://github.com/OL1V3S/ordo/pull/317) · [Issue #300](https://github.com/OL1V3S/ordo/issues/300)

- Registering with an email that already has an account returns the same `200` (or `503` when email fails) as a new registration. The owner gets a fixed "someone tried to create an account" email (English/Spanish, plain sign-in and forgot-password links, no token); the account is never changed. Weak-password `400` errors are unchanged.
- New in-memory registration limiter (global and per email, code defaults, no new settings) runs before the account check and returns the same `429` for everyone. Web and iOS now show "Too many requests" for it.

### 2026-10-24 — Access tokens: issuer and audience claims (phase 1)

[Issue #301](https://github.com/OL1V3S/ordo/issues/301)

- Every access token now carries `iss = ordo-api` and `aud = ordo-clients`; claims, lifetime and algorithm are otherwise unchanged.
- Validation stays off in this phase, so existing tokens keep working; phase 2 enables it after older tokens expire. No client, config or schema change.

### 2026-10-23 — Web security headers

[PR #315](https://github.com/OL1V3S/ordo/pull/315) · [Issue #307](https://github.com/OL1V3S/ordo/issues/307)

- The web app now sends a Content Security Policy (own scripts plus one hashed inline theme script; API calls only to the app and the Render backend) and `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy` and `Permissions-Policy` headers, set in `frontend/vercel.json`.
- A frontend test fails if the inline script changes without its hash, if the API origin and CSP drift apart, or if unsafe CSP sources are added. Backend, API and iOS are unchanged.
