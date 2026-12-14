# Engineering invariants

Rules that each cost a production incident or protect a user's mail, data or
money. `CLAUDE.md` §2.6 points here. Read the part that matches what you are
touching; you do not need the rest.

| Touching…                                    | Read                                            |
| -------------------------------------------- | ----------------------------------------------- |
| a worker, cron, queue or transaction         | [Invariants](#invariants)                       |
| a migration or shared contract               | [Invariants](#invariants)                       |
| billing or entitlements                      | [Invariants](#invariants)                       |
| Protected, Autopilot, unsubscribe behaviour  | [Product choices](#product-choices)             |
| a screen with connect / sync / switch states | [Flows and screens](#flows-and-screens)         |
| a local smoke that gives a strange result    | [Tool traps](#tool-traps)                       |
| a speed claim                                | [Measuring performance](#measuring-performance) |

## Invariants

- **Failed destructive jobs are never auto-replayed** — a retry of a
  mutation the user previewed earlier needs a fresh preview (§2.3).
- **Account deletion respects undo windows**:
  `max(now + 7d, latest_undo_expires_at)`.
- **Mailto unsubscribe is manual** — never auto-sent. Sent from our address
  it may not unsubscribe the user at all, so "Unsubscribed" would be an
  unbacked claim (§8.5).
- **No compatibility code for users who do not exist.** Remove superseded
  routes, columns, contracts, fixtures and docs directly unless a current
  technical invariant needs them. **Migrations:** Atlas tracks them by
  version, not content — once any long-lived DB applied vN, never edit vN;
  ship vN+1 (2026-07-15, a ~15 h prod sync rollback).
- **Quiet governs Autopilot**, so no tier may grant `autopilot` without
  `quiet` (pinned in `packages/shared/src/entitlements/entitlements.test.ts`).
- **A capability guard is a request guard; a cron has no request.** Any
  scheduled producer of gated data needs its own tier filter derived via
  `hasCapability`, never a literal tier list. (The Brief cron once sent
  Free/Plus subjects and snippets to Anthropic daily for a Pro feature.)
- **No network call, queue publish, or session-scoped Postgres primitive
  inside an open transaction.** Session state (`SET`, `LISTEN`, advisory
  locks) goes to the session pooler, never a transaction-mode connection
  (2026-06-05, an 8-minute prod hang).
- **A required key added to a shared contract is defaulted at every
  consumer** unless runtime-validated. One card's data must never decide
  whether a page renders (2026-08-25: a web deploy ahead of its API
  white-screened Settings).
- **A cron looping over `mailbox_accounts` ships with bounded concurrency**:
  `createLimiter(n)` (`packages/workers/src/reasoning.ts`), default 8,
  env-clamped `[1, 32]`, try/catch per mailbox.
- **Provider event timestamps are not a total order.** Protect
  money-critical transitions with a domain invariant (terminal states stay
  terminal), not a timestamp tiebreak (an 11-day lockout after a settled
  refund). Entitlement-affecting concurrency changes get an independent
  adversarial review before merge (#364 had 11 defects green CI missed).
- **Never interpolate a JS `Date`/`BigInt` into a raw `sql` template.**
  PGlite (tests) coerces silently; postgres.js (prod) throws or corrupts.
  Use a typed column or `.toISOString()` + `::timestamptz`. Enforced in CI by
  `check-raw-date-in-sql.sh`.
- **Worker jobs carry an idempotency key.** BullMQ delivers at least once, so
  a duplicate job is a duplicate Gmail change. Enforced in CI by
  `require-idempotency.sh`.

## Product choices

Nothing outside requires these; keep them until the founder changes one.

- **A mailto unsubscribe is not sent as the user.** It opens a pre-filled
  Gmail draft the user sends.
- **Protected is the only visible safety state.** Protected senders are
  excluded from bulk and automatic mail-changing actions. VIP is retired —
  never reintroduce it as a ranking or safety alias; a manual ranking control
  would be a separate **Pin in Brief**. Auto-protect only on explainable
  strong signals (≥3 replies, a star in the past year, or ≥3 Gmail-important
  messages in the past year), never on read/open rate. Show the exact
  reason; manual Unprotect is a sticky override.
- **Autopilot runs only the built-in presets**, not custom rules, until
  custom rules have their own preview and safety design.
- **Mail tables are not partitioned** until a measured need (guidance: about
  25M rows, 2M per mailbox, or slow queries with `EXPLAIN` evidence).

## Flows and screens

Any feature with a lifecycle (connect · disconnect · switch · reconnect ·
sync `queued → syncing → ready | failed | needs_reconnect` · active
mailbox = null) is done only when every state and transition has UI, cache
and test handling. Write the table first:
`| state / transition | UI shows | cache effect | tested? |`.

- **Scope change ⇒ reset scoped cache** (`resetMailboxScopedCache`), not just
  invalidate `me` — query keys are not partitioned by mailbox.
- **A read guard's 4xx is a designed state, never a retry.**
  `CurrentMailboxGuard` reads can 409 (`SELECT_MAILBOX` / `NO_ACTIVE_MAILBOX`);
  render a picker or reconnect gate.
- **A shared fact changed on one surface ships green while its sibling
  drifts.** Find "every surface" by grepping the code for the old markup,
  selector or table — never from a design doc's list.
- **A screen** is stressed before it is built: 0 items (first visit), 1,
  and 200; very long text; keyboard only; 375 px and 1280 px; a failed save
  or load. A first visit is never an empty screen with nothing to do.
- **Prefer Undo to a question.** If an action can be undone, do it and offer
  Undo; ask first only when it cannot be undone.

## Tool traps

Where the tool, not the product, lies:

- Browser-pane tabs report `visibilityState === 'hidden'`: TanStack polling,
  `IntersectionObserver` and posthog's bot filter stay dormant. Check served
  HTML or DB state before calling a stuck skeleton a bug.
- Confirm the running server's PID and cwd match your checkout — stale
  workers from other worktrees have served old code at least three times.
- A dependency major bump can make a config key silently inert; grep the
  first lines of output for "ignored" / "deprecated".
- Escape any content string you build a matcher from.

## Measuring performance

Measure at the layer you suspect, in a loop, medians **and** maxima. `next
dev` timings, a single `EXPLAIN`, or a benchmark whose result is never
consumed are not evidence. Pin the client floor at 0 ms API latency, or split
a HAR by dependency, before profiling a query — a flat per-request pool
penalty on Cloud Run was invisible to every query benchmark (2026-08-15).
Put the numbers in the PR.
