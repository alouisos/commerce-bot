# Audit question language — short design

**Status:** approved by the owner in chat, 2026-12-23.

## Intent
Owners of bilingual sites (Milian Jo serves Greek and English visitors) want to test the bot in both languages. Today "Suggest questions" always writes in the site's default language.

## Goals
- A Greek / English choice next to "Suggest questions", starting on the site's default language.
- Suggested questions come back in the chosen language.

## Non-goals
- No new column: saved questions keep the language they were written in, and the bot answers in the language it is asked in.
- No more languages than the two the product supports (`en`, `el`).

## Approaches
1. **Picker sent with the suggest request (chosen).** Stateless, nothing stored, covers both languages in two clicks.
2. Store a per-site audit language. Rejected: one more setting to explain, no benefit over the picker.
3. Always suggest a mix of both. Rejected: owner loses control over how many of each.

## Design
- `suggestCases(siteId, userId, { language? })`: `language` is `"en" | "el"`; anything else, or nothing, falls back to the site's default language (itself mapped to `en`/`el`).
- `suggestCasesAction(siteId, language)` passes it through.
- `TestSet` gets `defaultLanguage`, shows a two-option segmented choice (English / Ελληνικά) beside the button. The choice lives in component state only.

## Left to the builder
Exact control styling, following the audit page's existing classes.
