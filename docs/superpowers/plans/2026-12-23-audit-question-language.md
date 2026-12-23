# Audit question language Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner picks English or Greek for "Suggest questions" on the Audit page.

**Architecture:** An optional `language` argument flows from a two-option control in `TestSet` through `suggestCasesAction` to `suggestCases`, which uses it in `suggestSystem` instead of the site's default.

**Tech Stack:** Next.js 16 server actions, React 19, vitest.

**Spec:** docs/superpowers/specs/2026-12-23-audit-question-language-design.md

## Global Constraints
- Languages are exactly `"en"` and `"el"`; any other value falls back to the site's default language, mapped with `site.defaultLanguage === "el" ? "el" : "en"`.
- Nothing new is stored; no migration.
- Labels: `English`, `Ελληνικά`.

## Review Focus
1. A tampered action argument (e.g. `"fr"`, `"<x>"`) must not reach the prompt: falls back to the default.
2. A site whose default language is neither `en` nor `el` starts the control on English.

---

### Task 1: Language choice for suggested questions

**Files:**
- Modify: `src/lib/audit/suggest.ts`
- Modify: `src/app/app/sites/[siteId]/audit/suggest-actions.ts`
- Modify: `src/app/app/sites/[siteId]/audit/test-set.tsx`, `page.tsx` (pass `defaultLanguage`)
- Test: `tests/integration/audit-suggest.test.ts`

**Interfaces:**
- Produces: `export type AuditLanguage = "en" | "el"`; `suggestCases(siteId, userId, opts: { now?; callModel?; language?: string })`; `suggestCasesAction(siteId: string, language: string)`.

- [ ] **Step 1: Failing tests** in `audit-suggest.test.ts`:
  - `"writes in the chosen language"`: site `defaultLanguage: "en"`, `language: "el"` → `callModel.mock.calls[0][0]` contains `code "el"`.
  - `"an unknown language falls back to the site default"`: site `defaultLanguage: "el"`, `language: "fr"` → contains `code "el"` and not `"fr"`.
  - `"no language uses the site default"`: site `defaultLanguage: "el"` → contains `code "el"`.
- [ ] **Step 2:** `npx vitest run tests/integration/audit-suggest.test.ts` → the first two fail.
- [ ] **Step 3:** Implement: resolve language in `suggestCases`; thread it through the action; in `TestSet` add a `defaultLanguage` prop and a radio-group (`fieldset` with legend "Question language", visually compact) beside the button, disabled while pending.
- [ ] **Step 4:** Tests pass; `npx tsc --noEmit` clean.
- [ ] **Step 5:** Commit.
