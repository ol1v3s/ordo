# Commitment Intelligence V1

## Purpose and authority

This document defines the approved V1 financial semantics for recurring
commitment intelligence. It supplements
[`financial-domain-invariants.md`](financial-domain-invariants.md); changes to
these semantics require the approval process in `AGENTS.md`.

V1 derives candidate commitments from a user's own expense history. A candidate
does not become durable financial state until the user confirms it. Dismissals
are durable and reversible user decisions.

## Candidate derivation

Candidate grouping uses the canonical expense category and this normalized
description:

1. trim leading and trailing whitespace;
2. collapse each internal whitespace run to one space; and
3. compare case-insensitively.

The detector evaluates at most the latest 36 calendar months, ordered by
calendar date and then Expense ID. V1 applies these exact cadence gates:

- monthly: at least 3 occurrences in 3 consecutive calendar months, exactly
  one occurrence per month, with normal days of month in a 7-day inclusive
  span; when every occurrence is in its month's last 4 days, use a month-end
  anchor and require the offsets from month end to fit within 3 days;
- weekly: at least 4 occurrences spanning at least 21 days, exactly one per
  calendar week, with every consecutive gap between 6 and 8 days; or
- yearly: at least 3 occurrences in 3 consecutive calendar years, all in the
  same calendar month, with observed days in a 7-day inclusive span or
  consistently month-end anchored.

Groups with more than one occurrence in a hypothesized cadence period are
ambiguous and withheld. Biweekly, quarterly, semimonthly, and arbitrary
intervals are not V1 cadences.

The detector must use an explicit algorithm version. Candidate evidence is an
ordered sequence of `(ExpenseId, CommitmentEvidenceRevision)` pairs. Its
fingerprint includes the algorithm version and cadence as well as that ordered
sequence. The server recomputes this fingerprint when confirming or dismissing
a candidate; a client-supplied fingerprint is never authoritative.

An expense receives a new `CommitmentEvidenceRevision` only when its date,
amount, normalized description, or canonical category materially changes.
Presentation-only description changes that preserve the normalized value do not
rotate the revision.

## Amount and timing semantics

When every evidence amount is exactly equal in cents, the candidate amount is
fixed. Otherwise it is variable and records the evidence median, minimum, and
maximum. V1 does not assign a confidence score.

Supported cadences are weekly, monthly, and yearly. Their timing shapes are:

- weekly: weekday;
- monthly: day of month or month end; and
- yearly: month and day.

Commitments also persist nonnegative before/after timing windows. Month-end
anchors resolve to the last valid calendar day, including leap-year behavior.
Fingerprint serialization must be defined by the versioned detector
implementation before candidate APIs are exposed.

## Durable state

A confirmed commitment is user-owned and has an `active`, `paused`, or `ended`
lifecycle. It records its cadence, timing, timing windows, fixed or variable
amount model, and the expense links used as confirmation evidence. A single
expense can be confirmation evidence for at most one commitment.

The durable origin records the detector algorithm version and evidence
fingerprint together. Repeating a confirmation with the same owner and origin
fingerprint must be idempotent. A dismissal records the owner, algorithm
version, cadence, and evidence fingerprint; the same tuple cannot be stored
twice. Removing that record reverses the dismissal.

Deleting an expense removes its occurrence link but does not delete the
commitment. Deleting a user deletes that user's commitments and dismissals.

## Explicit V1 boundaries

The first slice does not provide confidence scoring, late or missing
commitment detection, upcoming projections, or automatic transaction matching.
These are separate product decisions. Schema and backend foundations must not
be treated as authorization to expose an incomplete user workflow, run a
production migration, deploy, or perform production data operations.

## Commitment change detection V1

The approved first change-detection slice is a pure, explicitly versioned
`commitment-change-v1` detector. The authenticated read-only
`GET /api/commitment-changes` endpoint evaluates it on demand for the current
owner and returns explicit response DTOs; it does not expose a UI or persist
derived matches or proposals.

Only active, owner-scoped commitments participate. Observation identity comes
from at least two surviving confirmation-linked Expenses that all share one
normalized description and canonical category. Name and display-category edits
do not redefine that identity. If confirmation evidence is insufficient or
inconsistent, matching is unavailable. If multiple active commitments derive
the same identity, matching fails closed for the entire identity group; paused
and ended commitments neither participate nor create ambiguity.

An identity-matching Expense dated after the latest confirmation evidence and
not linked as confirmation evidence to any of the owner's commitments is
qualified to a cadence slot only inside a bounded plausibility envelope. Weekly
anchors use `max(the accepted window, 3 days)` on each corresponding side;
monthly and yearly anchors use `max(the accepted window, 6 days)`. These bounds
come from the existing weekday and seven-day candidate timing semantics. In
overlapping envelopes the uniquely nearest anchor wins; equal-distance ties,
or multiple qualified Expenses in one slot, are ambiguous. Ambiguous evidence
is never treated as missing. Day-of-month and yearly anchors clamp to the last
valid calendar day, including February 29 resolving to February 28 in a
non-leap year; month-end anchors use the actual last day.

For amounts, exact fixed equality or inclusion in the accepted range is normal.
One, two, or at least three consecutive outside observations mean isolated
outlier, possible change, or proposed change. A proposal uses at most the six
latest deviations and proposes a fixed amount when all are equal, otherwise
their observed minimum/maximum range with the lower median as evidence. A
normal, missing, or ambiguous closed slot breaks the run.

For timing, accepted before/after windows are inclusive. One, two, or at least
three consecutive outside observations on the same side mean isolated outlier,
possible change, or proposed change. An in-window observation, a closed gap,
ambiguity, or a direction reversal breaks the run. Proposed timing uses at most
the six latest deviations and the existing weekday, day/month-end, and yearly
calendar shapes. Amount and timing assessments are independent.

A slot is missed only after its accepted after-window closes. Weekly and
monthly commitments become `not_seen_recently` after two consecutive missed
slots and `possibly_ended` after three. Yearly commitments use one and two
missed slots respectively. No state changes automatically, and evaluation is
on demand from an injected current date; there is no scheduler.

Non-normal assessments use a SHA-256 fingerprint with an explicit domain and
algorithm version. It serializes exact semantic baseline fields (not broad
`UpdatedAt`, name, or display category), derived identity, ordered confirmation
and qualified Expense IDs with evidence revisions, relevant closed slots, and
the exact assessment result. The action boundary recomputes this
authoritatively and rejects stale decisions.

Each read captures one UTC calendar date and returns it as `evaluatedOn`. Every
active-commitment result contains the exact commitment snapshot supplied to the
detector in that invocation: display name/category, lifecycle, cadence,
timing/window fields, and amount fields. Display name and editable category are
presentation-only and remain distinct from the evidence-derived normalized
description/category identity. Owner identity comes only from the authenticated
claim, and commitments, Expenses, confirmation evidence, and import provenance
are filtered to that owner before response mapping. Paused and ended
commitments are not returned. Matching-unavailable cases are successful data,
and a user with no active commitments receives a dated empty collection.

### Commitment due slots

Home shows a due recurring expense (#365). `DetectDueSlots` reuses the same
preparation as `Detect` (owner filter, active only, identity, shared-identity
fail closed, slots, assignment). `Detect` output and fingerprints are
unchanged (golden test).

For an active, matching-available commitment and `T` = UTC `evaluatedOn`,
slot S is due only if all hold; otherwise there is no row (fail closed):

- S is one of the slots `Detect` builds for `T`.
- `T` is inside the visible span: accepted window start
  (`anchor - WindowBeforeDays`) to plausibility end
  (`anchor + max(WindowAfterDays, 3 weekly / 6 otherwise)`).
- `T` is after the latest confirmation date.
- An Expense dated `T` would be assigned to S alone: S is the strictly nearest
  anchor among slots whose envelope contains `T`. Ties give no row.
- S has no assigned Expense and is not ambiguous.
- S is not covered by an early payment. `Detect` starts slots after the latest
  confirmation, so a payment made early across a period boundary (rent due the
  1st, paid Jan 30) leaves its slot looking open in `Detect`. The due rule
  excludes S when the latest confirmation is inside S's envelope and S is its
  nearest anchor, or tied. `Detect` keeps this quirk.
- No identity Expense dated after `T` sits inside S's envelope.

`isLate` is `T > anchor + WindowAfterDays`. At most one due slot per
commitment.

"Paid" is the existing slot assignment. Confirm records an ordinary Expense
with the commitment identity dated `prefillDate = T`; by the rule above it is
credited to S, so the next read drops the row. A late Confirm is a truthful
late observation and may feed timing review. When the span ends unpaid, the
row drops off and the existing missing review applies (2 misses weekly or
monthly, 1 yearly).

#### Linking an existing transaction

The owner can instead link an existing Expense as the payment for the due slot
(#368). A link is a recorded payment row tying the Expense to the commitment and
slot anchor; it creates and changes no money.

- Only an active commitment with a due slot can take a link, and only the
  current due slot (nearest-slot rule above) counts as paid once linked.
- Candidates are the owner's Expenses inside the slot's window that are not
  already confirmation evidence or a payment for any commitment. The amount may
  differ from the expected amount; `isAmountExpected` flags it and the client
  warns but allows the link.
- An Expense that could belong to two slots is assigned to the nearest anchor;
  a tie keeps the existing tie rule. A request naming a slot that is no longer
  due fails with `payment_slot_unavailable`.
- Linking the same Expense and slot again is idempotent (`alreadyLinked`).
- Unlink deletes only the link row; the Expense stays. Home offers it as Undo,
  and each recurring expense lists its linked payments with Unlink at any time
  (#377). Unlinking a missing link succeeds quietly. Confirmation evidence cannot
  be unlinked here (`payment_link_protected`).
- After unlinking, the usual rules apply to what remains:
  - Active: a current slot is due again unless a matching Expense fills it (the
    unlinked one can match again). A slot whose window has ended counts as
    missed, so the missing-payment review can appear.
  - Paused or ended: no due or review change.
  - The Expense can feed amount or timing reviews and new suggestions again, and
    a dismissed review can come back.
- Linking again is only possible for the current due slot of an active
  commitment.
- Commitment responses carry a read-only `payments` list: every recorded payment
  whose Expense the owner owns, newest transaction date first, with `slotAnchor`.
  It never includes confirmation evidence.
- A paid slot adds a `recorded-payments` block to the change-review fingerprint;
  unpaid slots leave existing fingerprints unchanged.
- Linking a payment changes that commitment's review fingerprints, so a stored
  dismissal can come back as a new proposal.

### Change-review persistence staging

The first change-review persistence slice adds only the additive
`CommitmentChangeDismissal` schema foundation. A row records the owner,
commitment, detector version, assessment dimension (`Amount`, `Timing`, or
`Missing`), exact 32-byte assessment fingerprint, and UTC dismissal time. The
database enforces owner and commitment cascade deletion, nonblank detector
version, allowed dimensions, exact fingerprint length, and uniqueness of one
decision per owner/commitment/version/dimension/fingerprint. A composite
commitment/owner foreign key also requires every dismissal owner to match the
referenced commitment owner; independent valid owner and commitment IDs are
not sufficient.

This schema slice does not query the new table from a runtime request path and
does not add change-review actions. The currently deployed read-only change
assessment behavior is therefore compatible both before and after the
additive migration. Before a later dismissal-aware backend is deployed, the
target database migration history must be verified at or beyond
`20260830053939_AddCommitmentChangeDismissals`. A frontend flag is not a
substitute for that backend/schema gate.

Production rollback is not automatic. Application rollback does not remove
the table, and removing an empty or inert table requires a separately reviewed
corrective migration. Once durable dismissal rows can exist, they must not be
deleted by deployment tooling or an unreviewed migration rollback.

### Authoritative change decisions

The backend change-review slice makes the read response dismissal-aware. Each
actionable amount, timing, or missing assessment reports `decisionState` as
`pending` or `kept`; non-actionable assessments report no decision state. A
row is current only when owner, commitment, detector version, dimension, and
fingerprint all match the recomputed assessment. Old rows remain inert and are
not pruned by reads.

Authenticated action requests contain only the exact assessment fingerprint.
The service captures one UTC time, opens a serializable relational transaction,
reloads the same owner-scoped commitments, links, Expenses, provenance, and
dismissals used by the read path, and invokes the detector once. It returns
`404 commitment_not_found` for a missing or foreign commitment and
`409 change_proposal_changed` for a missing, stale, ineligible, or concurrently
changed assessment. Invalid fingerprints or dimensions return `400`.

Amount and timing accepts require a current `proposed_change` and copy only the
detector-proposed fields for that dimension. Timing acceptance never changes
cadence. Mark-ended requires current `possibly_ended` missing evidence and
changes only lifecycle. These mutations update `UpdatedAt`; an exact retry is
stale. Keep is valid for amount/timing proposals and `not_seen_recently` or
`possibly_ended` missing assessments, persists only the exact dismissal tuple,
and is sequentially idempotent. Reconsider requires and deletes that same
current exact tuple. Accept and mark-ended never create dismissals.

This backend capability does not itself authorize deployment or UI exposure.
Its artifact must not be deployed until the target database is verified at or
beyond `20260830053939_AddCommitmentChangeDismissals`. The complete frontend
workflow remains a separately scoped, default-off implementation slice, and
production migration, deployment, and flag enablement require separate owner
authorization.
