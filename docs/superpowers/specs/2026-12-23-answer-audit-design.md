# Answer audit: simulate visitor questions, review the bot's answers, fix them through visible levers

Date: 2026-12-23
Status: for approval (builder check done 2026-12-23)

Markers:
- **(decided)**: the product owner (Alex) said this in conversation.
- **(my call)**: the designer's default, not yet seen by the owner. Easy to change.
- **(builder)**: left to whoever builds it.

## Why

A shop owner (Milian Jo) complained that the bot doesn't answer the way she would, and once answered very
wrongly: a visitor who had never coloured her hair was told she didn't need the whole product line. That
case was fixed in code (commit 983c37c: conversation-aware search plus a new sales rule), but only a
developer could find the cause and fix it, and nothing would notice if it came back.

**The goal (decided):** the client can find answers they don't like, see which settings shaped them, change
those settings to their preference, and confirm the fix holds — before going live and at any time after —
without every complaint becoming a code change.

## Goals

1. **Simulate (decided):** run a set of realistic visitor questions through the real bot.
2. **Audit (decided):** an AI reviewer reads each answer and gives plain-language feedback; problems first.
3. **Fix (decided):** the client can both edit the bot's settings directly and accept a suggested change.
4. **Keep (decided):** questions are saved with what a good answer must do; every run re-asks them, so
   regressions show up.
5. **See the levers (decided):** for every answer, the client sees which settings and passages shaped it.

## Non-goals

- **Mission mode** (a bot with one job, e.g. booking clinic appointments with name/email/phone and an email
  to the clinic per booking). Separate project, designed next **(decided)**.
- A separate store of per-question corrections injected into the prompt (approach C, rejected).
- Changing settings without the client's explicit OK.
- Grading real live conversations automatically (could come later; real questions are used only as a
  source of test questions here).

## Anti-goals (a failure even if it works)

- A fix that lives somewhere the client can't see in Settings or Knowledge.
- An audit that alarms over trivia. Product principle: quiet by default. The reviewer flags real problems
  only (wrong facts, talking visitors out of products, ignoring the shop's rules, missing the question,
  off-tone, pushy), not style nitpicks.
- A suggested fix that makes other saved questions worse without the client being told.

## Constraints

- Next.js 16.4 (read `node_modules/next/dist/docs/` first), React 19, Drizzle + Postgres, pg-boss worker
  (`src/worker`), Anthropic SDK. Admin look in `DESIGN.md` / `globals.css`; the visual design of the new
  screens goes through the impeccable skill. WCAG 2.1 AA.
- **Cost (decided):** audit AI spend does **not** count toward the customer's quota for now. It is not
  added to `ownerAiCostMicros` or `aiCostMicros`, and `ownerAiBlocked` does not stop an audit. It is still
  recorded in `usage_events` under a new kind `audit` so the platform owner can see what it costs **(my call)**.
  Every model call made from the audit page — runs, "Suggest questions", "Suggest a fix", "Preview" — is
  kind `audit` **(my call)**. `audit` is not in `OWNER_KINDS` and does not touch `monthly_usage`.
- Not counting toward the quota is not the same as working for blocked accounts **(my call)**: an account
  whose trial has expired or that was removed can't start audit calls (the plan/trial part of
  `ownerAiBlocked`, without the owner-budget part). If the live bot is currently blocked (`aiBlocked`), the
  results page says plainly that visitors are getting the fallback message, not these answers.
- Because the customer isn't capped, the platform needs its own caps **(my call)**: at most 50 saved
  questions per site, at most 10 full runs per site per day, at most 60 single-question re-runs/previews/
  suggestions per user per hour, counted separately from test chat's limit.

## Approaches considered

- **A. Browser-driven batch on the test page.** Cheapest; but the tab must stay open, nothing is saved, no
  regression checks. Rejected: misses goal 4.
- **B. Background audit runs with saved cases; fixes edit existing settings. (chosen, decided)** Runs on the
  worker, results stored per run, page polls. Fixes change Guardrails, knowledge, answer style, personality
  — the levers that already exist — so Settings stays the one place that controls behaviour.
- **C. B plus a hidden list of "when asked X, say Y" corrections.** Precise for one question, but adds a
  second, invisible control surface that piles up contradictions. Rejected.

Follow-up worth expecting: if Guardrails grows into a long free-text blob, turn it into a list of rules.

## Design

### Where it lives

A new **Audit** section in the site's navigation, beside Ask/Test **(my call)**. Three parts on one page:
the test set, the latest run's results, and a **Levers** panel.

### 1. The test set (saved questions)

Each saved question (`audit_cases`) has:
- **earlier messages (decided):** optionally a short conversation before the question (up to 6 turns,
  alternating visitor/bot, starting with the visitor) **(my call on the limit)**. Mistakes like the hair one
  only happen partway through a conversation: the conversation-aware search (`searchQuery`, `rewriteQuery`)
  only runs when there are earlier turns;
- the question text, in the visitor's words;
- optionally the crawled page the visitor is pretended to be on (as test chat's `pageId`);
- **what a good answer must do**: a short plain-language expectation, e.g. "Recommends the care routine for
  healthy hair; never says she doesn't need products." Optional for generated questions, always set for
  questions saved from a fix;
- origin: `suggested`, `visitor` (from real conversations), `owner` (typed by the client), `fix`;
- active / archived.

**Getting questions (my call):** a "Suggest questions" action has the model propose ~20 questions from the
site's product catalogue (`productCatalogue`), crawled pages and knowledge, and — once live — real visitor
questions from the last 30 days (emails and phone numbers redacted, as Ask does). Some suggestions are short conversations (e.g. the bot asks a
clarifying question, the visitor answers, then asks what they need). Mix: product choice,
"do I need X", how-to/routine, ingredients/safety, shipping/returns, price, an off-topic one, and one that
the site can't answer. In the site's default language. The client ticks which to keep, edits, adds their own.
Nothing is saved until they confirm.

### 2. Running an audit

"Run audit" creates an `audit_runs` row and enqueues a job `audit-run { runId }`. For each active case the job:

1. **Answers** it exactly as a visitor would get it today: the shared core of `testChat` (page selection,
   `generateAnswer` with the site's current settings, sources), refactored out so the job can call it without
   test chat's rate limit and budget check, with the case's earlier messages passed as `history`. The
   earlier bot turns are taken as written in the case, not regenerated **(my call)**: that keeps the test
   fixed on the exact conversation that once went wrong.
2. **Reviews** it: one call to Claude Sonnet 5.5 **(my call)** with the earlier messages, the question, the answer, the PAGE text
   and KNOWLEDGE passages the bot was given, the product list, the shop's guardrails, personality and answer
   style, and the case's expectation. It returns structured output:
   - `verdict`: `good` | `problem`
   - `findings`: up to 3, each `{ kind, explanation }` where kind is one of `wrong_fact`, `unsupported_claim`,
     `talks_out_of_products`, `breaks_shop_rule`, `misses_expectation`, `misses_question`, `tone`, `pushy`,
     `other`. Each explanation is one or two plain sentences an owner understands, quoting the bad part.
   - `likely_cause`: `missing_knowledge` | `wrong_passages` (the right info exists but wasn't given to the bot)
     | `shop_rules` | `answer_style` | `personality` | `model` | `unclear`.
3. Saves an `audit_results` row: question, answer, follow-ups, images, sources (same shape as `TestSource`),
   page, settings snapshot used, verdict, findings, cause, cost.

A run snapshots the settings it used (style, personality, notes, guardrails, model, source weight) so a
result can say what shaped it even after settings change. Runs process cases sequentially or with small
concurrency **(builder)**; the page shows progress via `Poller` and lets the client leave and come back.
A case that errors is saved as `error`, not a problem; the run still finishes.

**Comparison (my call):** the results header compares with the previous finished run: "12 good, 3 problems
— 2 fixed since last run, 1 new problem". New problems are listed first.

### 3. Reading a result — seeing the levers

Each result shows: the earlier messages (collapsed), the question, the answer (rendered like the widget, with images and follow-ups), the
reviewer's findings, and a **"What shaped this answer"** block:
- answer style (with its plain description from `ANSWER_STYLE_OPTIONS`), personality + notes, the shop's
  rules (Guardrails), the model — each with an inline **Edit**;
- the page and passages the bot was given (reuse the test chat's source display), so missing or wrong
  passages are visible.

Results the reviewer marked good stay collapsed. The client can override a verdict ("This is fine" / "This
is wrong") **(my call)**; an override is kept on the result and counts in the comparison.

### 4. Fixing

**Edit directly (decided):** the Levers panel edits answer style, personality + notes, guardrails and model
in place, using the same validation and server actions as Settings (refactor the shared parts; one source of
truth). Knowledge changes link to Knowledge, plus an inline "Add a fact" that creates a `text` knowledge
source **(my call)**. After any edit the panel offers "Re-run the problem questions" or "Re-run all".

**Accept a suggestion (decided):** on a problem result, the client may write what the answer should have
said (optional), then "Suggest a fix". The model, given the result, the cause and the client's words,
proposes **one** concrete change, as a diff the client can edit before applying:
- add/edit a line in Guardrails;
- add a knowledge text ("fact") source with given title and text;
- switch answer style or personality, or edit personality notes;
- or, for `wrong_passages`, a knowledge fact that states the information plainly (and an honest note that
  the search missed the right page) **(my call)**.

"Preview" re-asks that question with the change applied for that reply only (extend `generateAnswer`
overrides with `guardrails`, `personality`, `personalityNotes`, and an `extraPassages` list for a not-yet-
ingested fact). "Apply" writes the change to the real setting/knowledge, saves the conversation that led to the answer
(earlier messages and question) to the test set as origin `fix` with an expectation (from the client's words, or proposed by the model and editable), and
offers a re-run of all saved questions so a fix that breaks another answer shows up.

Every applied change is logged (`audit_changes`: who, when, which lever, before/after) so it can be undone
from the audit page **(my call)**.

### Data (new tables)

- `audit_cases` (id, site_id, history jsonb [{role, content}], question, page_source_id nullable, expectation, origin, archived_at, timestamps)
- `audit_runs` (id, site_id, started_by, status queued|running|done|failed, settings jsonb, counts, cost_micros,
  created_at, finished_at)
- `audit_results` (id, run_id, case_id, history jsonb, question, answer, follow_ups, images, sources jsonb, page jsonb,
  verdict good|problem|error, findings jsonb, likely_cause, owner_verdict nullable, cost_micros)
- `audit_changes` (id, site_id, user_id, lever, before, after, result_id nullable, created_at)
- `usage_events.kind` gains `audit`. Retention: keep the last 20 runs per site **(my call)**.

All routes behind `requireUser` + `requireSiteAccess` like the rest of the site pages.

### Testing

Follow the repo's pattern (vitest unit + integration with a real DB, the model mocked as in existing
tests): reviewer output parsing and fallbacks, the job end to end with a mocked model, caps, cost recording
that skips owner budget, lever edits sharing Settings validation, preview overrides not touching the DB,
undo. One Playwright path: suggest → save → run → fix → re-run.

## Left to the builder

Job concurrency and timeouts; exact prompts for suggesting questions, reviewing and suggesting fixes (keep
the anti-goal about trivia in the reviewer prompt); how progress is polled; refactor boundaries between
`testChat`, the audit core and the Settings actions.
