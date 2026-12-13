# DeclutrMail

> Gmail cleanup SaaS, live in production with paying plans. Chintan is the
> solo founder; AI agents do the building. **The goal now is users.** This
> file is short on purpose: a few hard rules, then get out of the way.
>
> Section numbers are stable. About 550 places in code, tests and agent
> files cite them, so keep the numbers when editing.

---

## 1. How to work

- **Default is ship.** If §2.0 does not name it, do it without asking.
- **Smallest change that solves the problem.** Match the code around it. No
  extra features, abstractions or clean-ups the task did not ask for.
- **Finish it.** Do everything you can yourself; ask only for what only the
  founder can do, and ask for the smallest step that unblocks you.

**What runs without asking**

- Anything that only reads: code, logs, dashboards, websites, analytics.
- Routine building: edits, tests, commits, branches, pull requests.
- Deleting branches and worktrees whose work is merged.

**What asks first**

- Any other delete or destructive step.
- Everything in Tier 1 (§2.0).
- Each time, even after an earlier yes: publishing a post or message in the
  founder's name, spending money, accepting terms.

**The founder's hands only:** passwords, payment cards, CAPTCHAs, sign-up
verification codes, a real Google OAuth connect or revoke.

**Talking to the founder**

- Start with a TLDR of one to three lines. Plain words, no jargon.
- Say what a change means for a user in one line.
- Keep apart: proven by a test · checked by hand · not checked. And: ready ·
  merged · deployed · verified in production.
- Questions come batched, numbered, after the research, each with options,
  one recommendation and a confidence percentage.

---

## 2. Rules

### 2.0 Two tiers

**Tier 1: stop and ask the founder.** Unsafe, costly to reverse, or legally
exposed:

- email body or attachment storage, and the header allowlist (§2.1)
- Gmail OAuth scopes and token encryption
- webhook authentication (§2.5)
- billing and payment state
- account deletion and undo windows
- a Gmail-changing action without a preview (§2.3)
- security headers, CORS, CSP
- production migrations
- category prediction (§2.4)
- a public claim you cannot source (Tier 1b)

**Tier 1b: truth.** Never publish a claim about the product or a third party
without a source a reader can open. Scope an observed fact to what was
checked and when. Prefer "unknown" to turning no evidence into "no".

**Tier 2: ship it.** Everything else: product UI, marketing, copy, pages,
routes, docs, tooling, CI, tests, refactors, MCP tools that follow §2.3.

### 2.1 Privacy: never fetch or store full email contents

No message bodies (HTML or text), attachments, inline images, raw MIME, or
headers outside the allowlist. This is a published promise and a condition
of Google's API Services User Data Policy for the `gmail.modify` scope.

- **Source of truth:** `packages/shared/src/contracts/gmail-data-inventory.ts`.
  Adding a Gmail field means updating it and its contract tests in the same
  change.
- **Header allowlist:** `From`, `Subject`, `To`, `Cc`, `List-Unsubscribe`,
  `List-Unsubscribe-Post`. `Message-ID` is never stored.
- **OAuth scopes:** `gmail.modify`, `openid`, `userinfo.email` only.
- **Trust copy** is exactly "We never fetch or store full email contents."
  plus the generated storage list. No counter-style claims.

### 2.2 Five verbs

Product UI uses the verb registry
(`packages/shared/src/actions/verb-registry.ts`): **Keep · Archive ·
Unsubscribe · Later · Delete**, shortcuts K/A/U/L/D. "Screen" is an internal
value, never shown; "Screener" is a feature name and is fine. The API says
`snoozed` where the UI says Later. Marketing pages are outside this rule.

### 2.3 Preview before any change to email

```
user intent → action sheet → action preview → mutation → undo
```

The preview is mandatory. It shows the count, where the email goes, and how
to undo, each once. The sheet may be skipped; the preview then shows inline.
An AI assistant confirms through the same preview
(`docs/spec/mcp-connector.md`).

### 2.4 No category prediction

Never predict email categories (newsletter, personal, …) to protect or route
mail. Categories are user-assigned or rule-matched.

### 2.5 Webhook authentication

- **Gmail Pub/Sub push:** OIDC JWT in `Authorization: Bearer`; check issuer,
  signature, `aud`, `email`, `exp`, `messageId` dedup, monotonic `historyId`.
  Never `x-goog-authenticated-user-email`.
- **Billing and Resend:** HMAC over the raw body before JSON parsing,
  `timingSafeEqual`, secret from env, fail closed, dedup on the event id.

Paddle details are in `AGENTS.md`.

### 2.6 Engineering invariants

Each one caused a production incident or protects a user's mail, data or
money. They live in
[`docs/engineering-invariants.md`](docs/engineering-invariants.md). Read it
before touching a worker, cron, queue, transaction, migration, shared
contract, billing or entitlements. The two that bite most often:

- **Never edit an applied migration.** Ship the next version instead.
- **No network call or queue publish inside an open transaction.**

### 2.7 Product choices

Protected is the only visible safety state, and Protected senders are left
out of bulk and automatic actions. The rest are in the same file.

---

## 3. What is true, in order

1. The Tier 1 rules above.
2. What runs: `packages/shared/src/entitlements/pricing.config.ts`,
   `gmail-data-inventory.ts`, and tests in CI.
3. ADRs in `docs/adr/`.
4. The conventions of the module you are in.
5. Your judgment.

When prose and code disagree, the code wins; fix the prose. D-numbers are
retired: never add or cite one. `docs/execution/Implementation-Plan.md`,
`IMPLEMENTATION-LOG.md`, `MISTAKES.md`, `LEARNINGS.md` and
`FOUNDER-FOLLOWUPS.md` are frozen history, not rules.

---

## 4. Repo map

pnpm workspace · Node ≥ 22 · pnpm ≥ 10. **The repo is public:** never commit
secrets, personal details, customer data or private links.

| Path               | What                                              |
| ------------------ | ------------------------------------------------- |
| `apps/web`         | Next.js app and marketing site                    |
| `apps/api`         | NestJS API, MCP connector, worker entrypoint      |
| `packages/db`      | Drizzle schema and Atlas migrations               |
| `packages/shared`  | Contracts, verb registry, components, copy, plans |
| `packages/events`  | Typed outbox events                               |
| `packages/workers` | Worker base class and policies                    |
| `packages/e2e`     | Playwright                                        |

```bash
pnpm install
pnpm typecheck && pnpm lint && pnpm format:check
pnpm --filter <pkg> exec vitest run     # per package; root `pnpm test` can hang
node --test scripts/*.test.mjs          # script tests CI runs
node scripts/run-guard-hooks.mjs --base origin/main   # CI's guards on your diff
pnpm build && pnpm check:bundle         # web bundle budget
scripts/wt-new.sh <branch>              # worktree at ../wt-<branch> from main

./scripts/dev-up.sh                     # redis + api (:4000) + worker; --stop
pnpm --filter @declutrmail/web dev      # web (:3000)
./scripts/dev-auth.sh                   # destructive: drops the dev DB
```

---

## 5. Branches and pull requests

- One worktree per session, cut from fresh `origin/main`.
- Merge through the merge queue, never an admin bypass. Do not rebase just
  because main moved; the queue re-tests.
- When a feature changes what a person is told elsewhere (landing page, FAQ,
  `/connect`, `llms.txt`, MCP tool contract), update those in the same PR.

---

## 6. Names

| Thing             | Pattern                      | Example                         |
| ----------------- | ---------------------------- | ------------------------------- |
| Branch            | `<type>/<kebab>`             | `feat/sender-detail-undo`       |
| Worktree          | `../wt-<branch>`             | `../wt-feat-sender-detail-undo` |
| Commit / PR title | `<type>(<scope>): <subject>` | `fix(triage): keep the preview` |

Types: `feat fix chore docs refactor test perf security`. Tool-assigned
branches (`claude/…`, `codex/…`, `cursor/…`) are fine. Never `--no-verify`.

---

## 7. Review agents and guards

- **Agents** in `.claude/agents/` review a diff by path; run them with
  `/ct-gates`. They read code and never run the app, so a clean result is
  not proof that it works (§8).
- **Guards** in `.claude/hooks/` run in CI through
  `scripts/run-guard-hooks.mjs`. If one fires, fix the cause.
- Commands and skills for this repo are `ct-<word>`; see `.claude/README.md`.

---

## 8. Done means you saw it work

### 8.2 Definition of done

Typecheck, lint and the affected tests pass, and you opened the changed
thing once and saw it work. Docs-only changes need green CI and nothing
more. Say plainly what you did not check.

### 8.3 A green test is not proof

For a bug fix, watch the new test fail without the fix. Then say what the
user sees before and after.

### 8.4 A guard that cannot fail is not a guard

A check that sees nothing must fail loudly, not print green. A watchdog that
is red every day is not read: fix it or delete it.

### 8.5 A claim is only as true as what backs it

Before a sentence names a cause, count or guarantee, name what proves it. If
nothing does: delete it, prove it, or mark it unverified, in that order.
Never add a qualifying clause to make it pass.

**Copy budgets:** button ≤ 3 words · toast one sentence · error is cause plus
next step, ≤ 2 sentences · empty state is a title plus one sentence or one
action.

### 8.6 Fix the class, not the instance

When you find one defect, search for its siblings before calling it fixed.

### 8.7 Trying it

Signed-in flows use the dev test login: set `DEV_AUTH_ENABLED=true` and
`DEV_AUTH_EMAIL_PREFIX` in `.env.local`, then open
`http://localhost:4000/api/auth/dev/login?email=<the dev address>`. Screens with
connect, sync or mailbox-switch states, and the traps where a tool lies
about the product, are covered in `docs/engineering-invariants.md`.

---

## 9. When unsure

Ask which tier it is (§2.0). Tier 2: pick what serves the user and ship.
Tier 1: stop and ask. Nothing else is a stop condition.

---

## 10. Never

- Bypass hooks or force-push `main`.
- Run `atlas migrate apply` against production from a laptop.
- Store bodies, attachments or headers outside the allowlist (§2.1).
- Predict categories (§2.4) or skip the preview (§2.3).
- Replay a failed destructive job without a fresh preview.
- Commit secrets or personal details.
- Ship a stub as done: mocked Gmail calls, fake progress, fake billing
  state, placeholder signature checks, empty catch blocks, `// TODO`.

---

## 11. Notes

Write a note only when it would help a later session: a bug that reached
production goes in `docs/log/mistakes/`, a thing only the founder can do in
`docs/log/founder-followups/`, a rule that constrains code in `docs/adr/`.
One file per entry, named `YYYY-MM-DD-<slug>.md`.
