## Summary

<!-- What changed and why (1–3 bullets). Link the issue if there is one. -->

-

## Type of change

- [ ] Bug fix / security hardening
- [ ] New feature
- [ ] UI / redesign / i18n
- [ ] Docs / CI / tooling
- [ ] Refactor (no behavior change)

## Tests & verification

- [ ] `npm run typecheck` passes
- [ ] `npm test` passes (unit / worker / acceptance)
- [ ] `npm run audit:prod` passes (production dependencies clean)
- [ ] `npm run build` passes
- [ ] `npm run e2e` passes locally (or CI e2e is green)
- [ ] New/updated regression tests cover the change (or N/A)

## Browser verification

- [ ] Verified in a real browser (Chrome) locally or via CI e2e
- [ ] Desktop layout checked (1440px) — centered modals, tables, filters, command menu (⌘K / Ctrl+K), G-shortcuts, N, system theme (light + dark via `prefers-color-scheme`)
- [ ] Mobile layout checked (390×844) — bottom nav, stacked card table, no horizontal overflow, fullscreen dialogs, touch targets & safe areas
- [ ] No new console errors / unhandled promise rejections

## Screenshots (UI changes)

<!-- Drag screenshots or short recordings here. Before/after is helpful. -->

## Internationalization (EN / 中文)

- [ ] All new UI strings live in `src/client/i18n/messages/*` (no hardcoded user-facing text)
- [ ] `zh` dictionary covers every new `en` key (TypeScript enforces this)
- [ ] Switched EN → 中文 → EN and checked the touched screens for leftover English (technical terms/proper nouns excepted)
- [ ] Dates, numbers, currency, categories and status labels are localized

## Documentation

- [ ] README / docs updated for behavior, API, env vars, scripts or deployment changes
- [ ] `CHANGELOG.md` `[Unreleased]` updated; `ROADMAP.md` checked off / adjusted when a roadmap item ships
- [ ] Test counts in docs/development and lessons updated if the baseline changed; README badges/links checked
- [ ] No stale claims in docs (verified against the code)

## Independent AI review

<!-- For key features, complex refactors, security-sensitive changes, and final delivery. AGY is read-only; do not include secrets. Write N/A and the reason for tiny changes. -->

- [ ] Local `agy` review completed; the prompt included the original requirement, scope and constraints, not the author's conclusions
- [ ] Findings triaged; confirmed issues fixed with regression tests, rejected findings justified
- [ ] Re-review completed after key fixes (1–3 rounds total); call count and residual risks recorded

## Security checklist

- [ ] No secrets, tokens, cookies, `.dev.vars`, real account ids or personal data committed
- [ ] Auth/session/CSRF/SSRF/validation changes have regression tests
- [ ] User-controlled values are escaped when rendered; no `dangerouslySetInnerHTML` with user data
- [ ] Error responses do not leak SQL/stack/internal details
- [ ] New endpoints/channels documented in `docs/api.md`
- [ ] CSP / security headers / body caps / rate limits / error codes updated in docs when changed
- [ ] No `pull_request_target`, no secrets echoed in CI, workflow permissions stay `contents: read`, Actions pinned to commit SHAs
- [ ] Dev-only dependency advisories assessed; production audit stays clean

## Notes for reviewers

<!-- Anything risky, intentionally deferred, or needing a manual follow-up (e.g. D1 migration, deploy step). -->
