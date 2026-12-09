# Financial Domain Invariants

## Purpose and authority

This document records the approved meaning of Ordo's core financial
concepts. `AGENTS.md` governs workflow and agent authority, while `ROADMAP.md`
governs engineering sequencing. This document governs financial-domain
semantics. Changing these semantics requires explicit human approval.

The target representations below describe approved future behavior. They do
not imply that the current API, schema, or stored data already conforms.

Approved recurring-commitment semantics and V1 boundaries are defined in
[`commitment-intelligence.md`](commitment-intelligence.md).

## Expense invariant

For the current product scope, an expense is an authenticated user's debit or
outflow from the tracked checking account. Its amount:

- must be strictly greater than zero;
- must have at most two decimal places; and
- may use the existing application and database representable monetary range.

There is no additional product-specific monetary ceiling. Economic meaning in
another account does not exclude a valid tracked-account debit: ordinary
purchases, subscriptions, bills, credit-card or loan payments, person-to-person
payments, transfers, bank fees, and brokerage or investment-funding debits may
all be represented as positive expenses when they reduce the tracked checking
account balance.

Deposits, refunds, credits, income, and other movements that increase the
tracked checking account balance are not negative expenses and must not be
persisted as expenses merely by changing their sign.

If Ordo later tracks multiple accounts, this invariant must be
revisited before cross-account transfers are represented so the product does
not accidentally double-count the same movement across tracked accounts.

## Account inflow invariant

An `AccountInflow` is owner-scoped evidence that money increased the one
tracked checking account. It is not an `Expense`, does not use a negative
amount, and does not by itself classify the movement as income or a paycheck.
Transfers, refunds, reimbursements, and other non-paycheck credits may therefore
be retained as inflow evidence without acquiring income meaning.

Its amount is strictly positive, uses at most two decimal places, and shares the
application's `numeric(18,2)` monetary range. Its posted date is a calendar date
using API `YYYY-MM-DD`, .NET `DateOnly`, and PostgreSQL `date`. Its description
is required, outer-trimmed at the authoritative write boundary, limited to 500
characters, and preserves meaningful case and internal text.

Ownership comes only from authenticated identity. Manual inflows have no import
provenance. A confidently directed imported credit becomes an `AccountInflow`
only when the user explicitly selects it during statement review; that selection
is false by default. Credits never become Expenses, and saving an imported
credit does not call it income or a paycheck.

## Create request idempotency

`POST /api/expenses` and `POST /api/inflows` may carry one optional
`Idempotency-Key` header holding exactly one canonical UUID (the all-zero UUID
and any other format are rejected with `400 idempotency_key_invalid`). Without
the header, creation is unchanged and a retry can still create a duplicate.

With a key, one authenticated owner gets at most one expense or cash-in per key;
the key space is per owner and shared by both endpoints. The first save returns
`201`. A retry with the same normalized stored values (a SHA-256 fingerprint
of the trimmed description, two-decimal amount, date and normalized category,
plus the record kind) returns `200` with that same record as it is now, including
later edits. The same key with different values, or on the other endpoint,
returns `422 idempotency_key_reused` and saves nothing. If the original record
was deleted, the replay returns `409 idempotency_key_record_deleted` and
creates nothing, so deleted money is never brought back. Receipts live in a
separate `CreateRequestReceipts` table, are kept until the user is deleted, and
are not removed with their record. Request keys, amounts and descriptions are
never logged, and error details never echo them.

## Confirmed paycheck profiles

The owner-approved Stage 4 plan on [issue #114](https://github.com/OL1V3S/ordo/issues/114)
establishes the backend profile and API boundary. A detector candidate is derived
evidence until the user explicitly confirms it. A manual profile is a separate
explicit statement of expected paycheck behavior; creating an `AccountInflow`
alone never creates a paycheck. Multiple profiles per owner remain valid.

Profiles store a user-controlled display name, paycheck-specific lifecycle
(`active`, `paused`, `ended`), immutable schedule, accepted timing windows, and
either a fixed amount or an explicitly accepted range. Names are outer-trimmed,
nonblank, and at most 500 characters. Amounts are positive `numeric(18,2)` values
with at most two decimals; range minimum must be strictly less than maximum.
Each timing window is explicitly supplied and is between zero and three days.
An observed variable amount requires an explicit confirmed range; raw detector
minimum/maximum values are never automatically adopted as the expectation.

Schedules reuse the unchanged Stage 2 types and rules:

- weekly and biweekly use only a reference anchor date;
- monthly uses one canonical day-of-month or month-end anchor;
- semimonthly uses two ordered canonical anchors that remain at least seven
  days apart within and across months;
- a day-of-month API anchor has `kind: day_of_month` and day `1..30`; a month-end
  anchor has `kind: month_end` and null day. Persistence encodes month end as 31.

All schedule variants have exclusive shapes: interval schedules cannot contain
month anchors, and calendar schedules cannot contain an interval reference.
Candidate confirmation must explicitly accept the exact detector schedule;
changing it returns `400 candidate_schedule_mismatch`. Changing a durable
schedule requires explicitly ending the old profile and creating/confirming a
replacement. Updates may change only the display name, accepted windows, and
amount. All lifecycle transitions, including reactivation, are explicit. There
is no profile-delete API, automatic transition, or automatic evidence release.

### Evidence, decisions, and concurrency

Each `PaycheckOccurrence` stores one exact inflow-to-profile membership with a
kind of `ConfirmationEvidence` or `RecordedReceipt`: profile/inflow IDs,
consistent owner, evidence revision at assignment, slot anchor, exact timing
offset, and link time. Confirmation evidence remains constrained to the
detector's three-day timing boundary. A recorded receipt may preserve an exact
out-of-window offset when it fits the existing `smallint`; the mismatch does not
rewrite the expectation. Composite foreign keys enforce owner consistency, a
unique inflow index prevents assignment to a second profile, and a unique
profile/slot index permits at most one receipt for a paycheck slot. Occurrences
do not imply employer verification, gross pay, taxes, deductions,
payroll-document truth, or earned-income classification.

Editing an assigned inflow keeps its assignment. The stored revision enables an
`editedSinceConfirmation` flag without retaining duplicate financial snapshots
or diagnosing a paycheck change. Deleting an inflow removes only its occurrence
link, leaving the profile unchanged. Pausing or ending a profile retains its
assignments. Candidate detection excludes claimed inflows before invoking the
unchanged `paycheck-candidate-v1` detector. A later disjoint set of evidence may
surface a new candidate, including for the same exact normalized description.
There is no fuzzy matching or automatic attachment to an existing profile.

Dismissal identity is owner + algorithm version + cadence + exact fingerprint.
Reads partition current candidates into available/dismissed arrays without
deleting obsolete decisions. Dismiss is idempotent for an existing exact row;
otherwise it requires the current candidate. Reconsider removes only that exact
owner decision and is idempotent even after the candidate changes.

Confirmation recomputes owner-scoped candidates in a serializable transaction,
checks the exact version/fingerprint and accepted schedule, rejects an exact
dismissal, locks selected inflows in ascending ID order, and revalidates their
revisions and assignment state. One profile and every candidate occurrence are
written atomically. The unique owner/version/origin fingerprint makes a retry
return the existing profile, even after later profile edits or evidence deletion.
Conflicting confirmations cannot both claim an inflow; a loser returns the same
winner for an identical origin or a stable conflict after rollback. Manual
creation accepts no evidence IDs and creates no occurrences.

Recording a receipt is active-profile-only and uses one of two explicit sources:
create a validated `AccountInflow` in the same transaction, or link an existing
owner-scoped unclaimed inflow. The backend accepts only its derived current or
immediately previous unoccupied schedule slot. Weekly/biweekly receipt slots do
not precede their persisted reference anchor. A new link must also use the
deposit's nearest schedule anchor: it is rejected with `receipt_date_invalid`
when another engine anchor (the previous one before the date, or the first on or
after it) is strictly nearer to the deposit date than the selected slot. An exact
tie is allowed. Exact normalized new-inflow
content or an exact existing inflow/profile/slot retry returns the existing link,
even for an older link that would fail the nearest-anchor rule;
conflicting concurrent claims roll back without duplicate cash. Removing a
`RecordedReceipt` link is idempotent and leaves the inflow intact, including
after the profile is paused or ended. Confirmation-evidence links are protected
from that correction route.

### Authenticated API and projection contract

Owner identity comes only from claims. Request and response DTOs expose no
authoritative owner IDs. Candidate evidence contains current dates, descriptions,
amounts, manual/imported source, and exact slot assignments; no evidence revision
is exposed. Candidates sort by normalized identity and fingerprint ordinal;
evidence sorts by posted date and inflow ID. Profiles sort by lifecycle rank
(`active`, `paused`, `ended`), display name ordinal, then ID.

| Route | Result |
| --- | --- |
| `GET /api/paycheck-candidates` | Evaluation date, available and dismissed candidates |
| `POST /api/paycheck-candidates/dismiss` | Exact version/cadence/fingerprint dismissal; `204` |
| `POST /api/paycheck-candidates/reconsider` | Exact decision removal; `204` |
| `POST /api/paycheck-candidates/confirm` | Profile plus `alreadyConfirmed`; `201`, or `200` on retry |
| `POST /api/paychecks` | Explicit active manual profile; `201` with item location |
| `GET /api/paychecks` | One evaluation date and ordered profiles |
| `GET /api/paychecks/{id}` | Current profile, evidence, and projection |
| `PUT /api/paychecks/{id}` | Update display name, windows, and accepted amount |
| `PATCH /api/paychecks/{id}/lifecycle` | Explicit active/paused/ended transition |
| `POST /api/paychecks/{id}/receipts` | Create/link actual cash in to an allowed slot; `201`, or `200` on exact retry |
| `DELETE /api/paychecks/{id}/receipts/{accountInflowId}` | Remove only a recorded-receipt link; preserve cash in |

Missing and foreign profile operations return the same empty `404`.
Validation returns privacy-safe `400` ProblemDetails with stable codes. Candidate
staleness, dismissal, and conflicting confirmation return `409` without foreign
owner disclosure. Receipt races, occupied slots, and unavailable/foreign/already
claimed inflows return privacy-safe conflicts. Failed database writes roll back
and return generic `500` errors without database details. Financial content,
request bodies, and tokens are not logged.

Only active profiles invoke the unchanged `paycheck-projector-v1`. The confirmed
pattern maps directly from persisted schedule/windows/amount and the maximum
slot anchor among currently linked occurrences, or null when no links remain.
The response supplies algorithm version, one captured UTC evaluation date,
anchor, earliest/latest expected dates, and accepted amount. Paused/ended
profiles return null projection. These dates are **expected, not guaranteed**;
Home may flag an expected window that passed with no linked inflow as *not
recorded*. This is a read-only prompt. It never creates money, a missed-pay
status, or any stored state. There is no amount/timing change detection. Writes whose
projection window would exceed the representable calendar are rejected before
persisting that state.

Active profile responses also expose up to two backend-derived unoccupied
receipt slots: the current projected anchor and its immediately preceding
schedule anchor. Linking a receipt naturally advances the unchanged projector
because all linked occurrence anchors participate in the maximum confirmed slot.
The nearest-anchor receipt rule keeps a late deposit from linking to the next
slot, so the latest linked anchor never jumps ahead of a due paycheck. Clients
default the slot to the one whose expected range contains the deposit date, else
the nearest offered anchor (a tie picks the earlier).
An expected date passing by itself never creates an inflow or occurrence.

The Stage 4 migration is additive and has no backfill. An ordinary application
rollback leaves the added tables inert. Production schema readiness must precede
application rollout; creating/testing this migration locally or in CI does not
authorize production application. Down removes occurrence links before decision
and profile tables and would destroy durable decisions. Production Down or data
cleanup requires separate explicit authorization and a retention/export decision.

The recorded-receipt readiness migration is additive with no backfill. It adds
the second occurrence kind, kind-specific timing constraints, and unique
profile/slot enforcement. The compatible pre-feature application revision is
the rollback target after receipt rows exist; production Down would reject or
destroy durable receipt meaning and is not an ordinary rollback.

## Historical cash-flow analytics

The [owner-approved issue #126 plan](https://github.com/OL1V3S/ordo/issues/126#issuecomment-5562641437)
defines historical cash flow for the single tracked checking account:

| Quantity | Meaning |
| --- | --- |
| Recorded cash in | Every owner-scoped `AccountInflow` in the period, once per stored ID |
| Confirmed paychecks | The cash-in subset currently linked by `PaycheckOccurrence` to an owner-confirmed profile |
| Other cash in | All remaining recorded inflows, exactly cash in minus the linked subset |
| Spent | Every recorded Expense in the period |
| Net recorded cash flow | Recorded cash in minus Spent; negative results are preserved |

The two cash-in components partition both amounts and record counts. Confirming
a paycheck changes the partition, never total cash in or net flow. Active,
paused, and ended profiles contribute their linked evidence identically. Other
cash in means not currently linked; it can contain an actual paycheck. It is
not a non-paycheck-income classification. Refunds, reimbursements, transfers,
and other recorded credits count as received cash without acquiring income
meaning. A refund does not erase or reduce an Expense/category total.

Manual and saved imported inflows count identically. Unsaved previews, manual
expectations, candidate/projection amounts, budget limits, and future
commitments add no money to historical totals. A candidate or dismissed
candidate's saved inflows already count as other cash in. Later matching
deposits count as cash in but do not automatically gain occurrence links.
Distinct saved records remain distinct even when description/date/amount match;
analytics introduces no economic-transaction deduplication.

Use each surviving record's current amount and posted calendar date, not an
expectation, slot anchor, or link timestamp. Edits can change historical totals
or move a record between months. A retained linked edit remains in the paycheck
subset, with its existing edited-evidence flag available in secondary detail.
Deletion removes the contribution; profile lifecycle/expectation changes do not
rewrite observed cash. These are current recorded observations, not immutable
historical ledger snapshots.

The UI supplies one browser-local calendar `throughDate` per request. This is
an explicit read filter, not a timestamp or the paycheck projector's UTC
evaluation date. A selected month spans its first date through the earlier of
its last date and `throughDate`, inclusive. A selected month after the cutoff
month is invalid. The trend contains six consecutive months ending with the
selection, including empty buckets; at the calendar floor it begins at
`0001-01`. Month discovery includes all inflow and Expense months through the
cutoff plus the cutoff's month. Calendar values never undergo timezone shifts.

Amounts cross the cash-flow API as canonical integer-cent strings, with a minus
sign only for negative net flow. Exact arithmetic preserves the existing full
monetary range and aggregate values; no lower ceiling is introduced. Only chart
geometry may use approximate JavaScript numbers. Percentage spent is
`100 * spent / cashIn`; cash-in shares use cash in as denominator, and Expense
category shares use Spent. A zero denominator means not applicable. Percentages
round to the nearest tenth with exact halfway values rounded upward; values
above 100% are not capped. Rounded shares may not sum to exactly 100.0%.

The authenticated read-only endpoint
`GET /api/analytics/cash-flow?month=YYYY-MM&throughDate=YYYY-MM-DD` uses one
repeatable-read, read-only PostgreSQL snapshot for amounts, membership, counts,
categories, and available-month metadata. Ownership is checked across every
source and membership relationship. The response excludes raw descriptions,
authoritative owner IDs, import provenance, and projections. Invalid calendar
filters return privacy-safe `400` ProblemDetails.

Each month also carries one `days` entry per calendar date from its `from` to
its `to`, zero days included, and its Expense `categories` in the top-level
order. A month's days and its categories each sum exactly to its Spent. The
top-level `categories` equal the selected month's.

The primary UI labels are Deposits, Spent, and Deposits minus spending (Spanish: Depósitos, Gastado, and Depósitos menos gastos), shown under a heading stating that these are the deposits and spending the user recorded; the cash-in breakdown is labeled Confirmed paychecks and Other deposits (Spanish: Pagos de nómina confirmados and Otros depósitos). These labels display the Recorded cash in, Spent, Net recorded cash flow, Confirmed paychecks, and Other cash in quantities defined above, whose names remain the domain terms.
Coverage, record counts, and the precise paycheck-subset meaning belong in
secondary disclosure. Zero recorded sums mean no cash in/spending recorded;
neither zero nor positive sums prove complete account activity. Net flow is not
current/available balance, savings, or safe-to-spend capacity. Paycheck cycles,
expense-to-paycheck allocation, reconciliation, forecasts, and Safe-to-Spend
remain deferred. This read model introduces no schema or migration.

## Home composition invariant

The authenticated `GET /api/home?activityThroughDate=YYYY-MM-DD` read model
composes existing owner-scoped facts without creating or reclassifying financial
records. Recent Activity contains bounded current Expenses and AccountInflows;
a paycheck-linked inflow appears once with relationship metadata. Coming Up
contains only bounded active paycheck projections and remains structurally
separate from actual activity. Needs Attention evaluates pending commitment
change reviews, recorded-spending-versus-budget conditions, and paychecks
expected or not recorded, and recurring expenses due today, independently.
The paycheck and due prompts are read-only and create no money or status.
Confirming a due recurring expense records an ordinary Expense through the
existing create endpoint, dated with the server's `evaluatedOn`; nothing is
auto-created. Alternatively the owner can link an existing Expense to the due
slot; that stores a payment link only and changes no totals. Routes (all
owner-scoped, `api/commitments`):
`GET {id}/payment-candidates?slotAnchor=` lists candidates,
`POST {id}/payments {expenseId, slotAnchor}` links (201, or 200 with
`alreadyLinked`), and `DELETE {id}/payments/{expenseId}` unlinks (204).
Commitment responses list linked payments (`payments`, read-only). Unlinking
removes only the link: the Expense, totals and the paid rule are unchanged.
Error codes: `commitment_not_found` (404); `commitment_not_active`,
`payment_slot_unavailable`, `payment_expense_unavailable`, `payment_conflict`,
`payment_link_protected` (409); `payment_request_invalid`,
`payment_date_invalid` (400); `payment_failed` (500, outcome unknown). Due-slot rules are in
[`commitment-intelligence.md`](commitment-intelligence.md#commitment-due-slots).
Each family's availability distinguishes a successful quiet result from an
unavailable evaluation; failure in one family does not erase a trustworthy
result from the other.

Actual and expected monetary values are fixed-two-decimal strings. The caller's
local calendar cutoff for stored date-only activity and the projector's UTC
evaluation date remain explicit and distinct. Partial section availability must
never turn a failed read into an empty result or guessed fact. This endpoint
performs no writes, defines no balance or completeness semantics, and introduces
no schema or migration. The complete contract is documented in
[`home-read-model.md`](home-read-model.md).

## Description invariant

An expense description is required. At the authoritative write boundary it is
trimmed of leading and trailing whitespace, rejected if blank after trimming,
and limited to 500 characters. Case and meaningful internal text are
preserved.

Raw bank descriptions and source provenance are separate import concerns and
must not be overloaded into the expense description.

## Category invariant

Categories remain strings and may be custom. At the authoritative backend
boundary, a category is:

- trimmed of leading and trailing whitespace;
- normalized by collapsing repeated internal whitespace;
- lowercased invariantly;
- rejected if blank after normalization; and
- limited to 100 characters.

`"other"` is a UI-only sentinel or control value and is not a persisted
category. `"uncategorized"` is the canonical persisted value for a transaction
that has not yet been assigned a meaningful category. A category-ID or taxonomy
subsystem requires a separate demonstrated product need and approval.

## Expense date invariant

An expense date is a business or calendar date, not an instant in time. It has
no timezone or implicit local/UTC clock meaning. The approved targets are:

- API: `YYYY-MM-DD`;
- .NET: `DateOnly`; and
- PostgreSQL: `date`.

Existing data must be inspected before any date migration. No date conversion
or migration policy is authorized by this document. Preserving the stored
calendar date is the presumptive goal, but it must first be validated against
real data.

## Budget invariant

A budget belongs to one calendar month. Its target API representation is
`YYYY-MM`, and its canonical storage representation is the first day of that
month as a date without timezone semantics.

A configured budget amount:

- must be greater than or equal to zero;
- may be zero to express an intentional zero-spend limit;
- must not be negative; and
- must have at most two decimal places.

A zero-valued budget record and an absent budget record are distinct: zero is
an intentional no-spend budget, while absence means no budget is configured.

There is at most one budget per:

`(UserId, CanonicalCategory, BudgetMonth)`

- The canonical category is the expense form: trim, collapse inner whitespace,
  lowercase. `Food`, ` food ` and `FOOD` are one category. Blank, `other` and
  more than 100 characters are rejected.
- A unique index on `(UserId, Category, MonthYear)` enforces this. Saving is one
  atomic `INSERT ... ON CONFLICT DO UPDATE`; the last committed write wins.
- Amounts are validated on save: zero allowed, negative, more than two decimals
  or above the supported range rejected (400, nothing written, stable codes
  `limit_amount_*` and `category_*`).
- Migration `AddBudgetLimitUniqueness` deletes and rewrites nothing. A guard at
  the top aborts it if any row has a blank or non-canonical category, a negative
  amount, a `MonthYear` that is not the first day of a UTC month, or a duplicate
  canonical (user, category, month). The owner runs the read-only pre-check in
  the PR and resolves rows separately before deploy. No row is selected,
  merged, or deleted automatically.

### Home budget attention

Budget attention uses only owner-scoped persisted Expenses in the calendar
month containing Home's `activityThroughDate`, from month start through that
date inclusive. The supplied caller-local calendar date is used directly; it
does not undergo timezone conversion. Expenses after the cutoff and Expenses
from other months are excluded. Categories match by exact persisted string;
this read path adds no normalization, case folding, aliases, or fuzzy matching.

For an exact category/month budget, a positive limit is quiet while spending is
below it, `at_limit` when spending equals it, and `over_limit` when spending
exceeds it. A zero limit is quiet at zero spending and emits
`zero_limit_spending` when spending is positive. An absent budget is quiet.
The existing UI-only 90% near-limit state is not an authoritative Home
attention state. Forecasts, pacing, expected paychecks, balance, and
Safe-to-Spend semantics are excluded.

All comparison and aggregation uses exact cents. Duplicate rows for the same
owner, exact category, and month, a negative budget, any zero or negative
Expense in the evaluated period, a null/blank/whitespace-only category in an
evaluated budget or Expense row, invalid precision/range, or total overflow
makes only the budget attention family unavailable. No such row is silently
omitted, combined, repaired, normalized, deleted, or rewritten. Nonblank
category strings are still matched exactly. Budgets are now stored in canonical
form and the read path is unchanged; older non-canonical Expense rows only match
after a separate normalization decision. A budget family failure must not
hide valid commitment-change attention, and vice versa.
The full response contract is documented in [`home-read-model.md`](home-read-model.md).

## Paycheck matching suggestions

The Paychecks page may suggest that an unlinked deposit matches an open receipt
slot of an active pay schedule (`paycheck-match-v1`, computed in the frontend
from `GET /api/paychecks` and `GET /api/inflows`). A suggestion is advisory: it
is never persisted, never links automatically, and changes no total, net flow,
or Confirmed paychecks / Other deposits partition until the user chooses Link,
which uses the existing receipt write. A match needs the deposit date inside the
slot's expected window (inclusive, plain calendar strings) and the amount equal
to a fixed amount in cents or inside an inclusive range, with no tolerance and no
description check. Deposits already linked to any schedule, paused or ended
schedules, and ambiguous matches (a deposit fitting several slots or a slot
fitting several deposits, evaluated before dismissals) yield nothing. Dismissals
are stored per account in browser storage on that device only, under an opaque
key, as IDs and a date; they are not synced and not cleared on logout. The
backend does not check that a linked deposit's date or amount fits the slot.

Statement import review uses the same `paycheck-match-v1` for deposit rows that
are not yet saved. It is still advisory: a suggestion is never persisted, rows
with a possible-duplicate signal get none, and nothing is linked unless the user
ticks "Link to ... when saved" for that row. A link is made only after the
statement is saved, as a separate request through the existing receipt write
(`existingInflowId`), so saving and linking are not atomic: if the link fails,
the deposit stays saved and unlinked.

## Ownership and API boundary

Financial ownership comes exclusively from authenticated identity claims.
Clients must not control or provide authoritative ownership. Future financial
request DTOs must not accept `userId`; user-scoped response DTOs should omit
`userId`, and persistence or navigation fields such as `user` must not be
public API fields.

Financial APIs must use explicit request and response DTOs rather than EF
entities. Unrelated behavior, including the existing expense `PUT` route/body
ID agreement, must be preserved during the initial DTO transition. Cross-user
isolation remains mandatory, including the current `404` behavior used to
avoid disclosing another user's resource.

## Validation responsibilities

- **Frontend:** provides UX feedback only and is never authoritative.
- **Request DTO/API boundary:** validates required fields, formats, lengths,
  ranges, and monetary precision.
- **Application/domain logic:** applies canonicalization, authenticated
  ownership, and business semantics.
- **Controllers:** handle HTTP, authentication, and routing concerns.
- **EF configuration:** defines persistence representations, lengths,
  precision, and conversions.
- **PostgreSQL:** enforces important invariants whose violation could corrupt
  financial meaning, including appropriate checks and uniqueness.
- **Tests:** verify the relevant boundary and cross-layer behavior.

Rules should be enforced where they provide protection, not duplicated blindly
in every layer.

## Existing behavior that will intentionally change

The A1 characterization baseline records current behavior; it must not be
changed until a separately approved implementation issue changes the behavior.
Known differences between that baseline and the approved targets include:

- zero and negative expenses are currently accepted, but both will be invalid;
- zero and negative budgets are currently accepted, but only zero will remain
  valid;
- description and category case or whitespace may currently be preserved;
- category equality is currently case- and whitespace-sensitive;
- expense dates and budget months currently use timestamp-shaped values;
- duplicate budget rows can currently exist and be returned; and
- financial API responses currently expose `userId` and `user` fields.

These are intentional future semantic changes, not documentation-only changes
to current executable behavior.

## Data-inspection requirements

Restrictive validation, constraints, normalization, or migrations require a
read-only inspection of relevant existing data first. At minimum, inspect for:

- non-positive expense amounts;
- negative budget amounts;
- invalid monetary precision;
- blank, oversized, or otherwise invalid descriptions and categories;
- collisions caused by proposed category normalization;
- legacy expense and budget timestamps;
- duplicate budgets under current and canonical keys; and
- ownership anomalies.

Inspection does not authorize cleanup. Do not automatically delete records,
flip signs, round values, truncate text, merge or normalize categories, convert
dates, remove duplicate budgets, or recategorize transactions. Any destructive
or semantic cleanup requires separate human approval.

## Sunflower import blockers

Before imported transactions can safely persist as expenses, the applicable
implementation must provide:

- the positive tracked-account outflow model;
- reliable debit/credit direction so supported debits are eligible and credits
  or deposits remain excluded;
- monetary precision enforcement;
- date-only semantics;
- description requirements;
- category canonicalization and `"uncategorized"` handling;
- ownership derived from authenticated identity;
- authoritative backend validation; and
- PostgreSQL-backed verification for relevant persistence guarantees.

## Deferred import decisions

The following remain for F1, F2, or later approved product work:

- refund and reversal relationships beyond current direction-based treatment;
- a broader income model beyond the explicitly confirmed paycheck boundary;
- merchant extraction;
- provenance and raw descriptions;
- parser versions;
- duplicate fingerprints and idempotency;
- preview and review workflows;
- statement reconciliation;
- batch atomicity; and
- source-account semantics beyond the current single tracked checking account.

## Implementation destinations

- **A3 — Financial write boundaries:** request/response DTOs, authoritative
  write validation, ownership assignment, and the minimum safe normalization.
- **A4 — Budget uniqueness and concurrency:** inspected cleanup planning,
  atomic upsert behavior, and database-enforced uniqueness.
- **A5 — Date, month, and category semantics:** aligned API, application,
  frontend, and persistence representations.
- **B1 — PostgreSQL verification:** integration evidence for constraints,
  persistence types, migrations, and concurrency behavior.
- **F1 — Import threat model:** risks and trust boundaries for user-provided
  financial documents.
- **F2 — Normalized import pipeline:** classification, normalization, review,
  and safe persistence of imported transactions.

Refer to `ROADMAP.md` for sequencing, dependencies, and completion criteria.
