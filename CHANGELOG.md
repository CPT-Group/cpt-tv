# Changelog

## Unreleased

- NOVA-6801 AC4 review follow-ups: a deploy lane with no Deployment record yet is looked up again every 2 minutes instead of on every board refresh, and tests now cover a zero flag or lane count and Jira returning no usable count.
- NOVA-6801 AC4 fields 8 and 9: a second line on each lane chip shows how many feature flags the running UI build declares (`64 flags declared in build`; declared, not enabled) and the team-wide Jira count for the status that lane feeds per JIRA LANES (`21 in QA team-wide`: tst Dev Review, stg QA, prod UAT; the whole NOVA project, so it is the same on every card). Counts are read on a 5 minute clock; a failed read keeps the last good count for up to 30 minutes.
- NOVA-6801 AC4 follow-up ([K2] review of #22): the lane smoke is kept per Deploy Version run, and is final only once that run has completed, so a smoke job created after the Deployment record cannot read as passed. The Deployment at the artifact is looked up again every 5 minutes, so a re-deploy of the same artifact shows its own smoke. Screen readers get the chip's words as visually hidden text instead of an `aria-label` on a span.
- NOVA-6801 AC4: each tst/stg/prod lane chip also names the ATLAS release it runs (`v1.0.58`, when a recent `manifests/atlas-releases` file names that component at the running artifact; releases are minted at prd, so lower lanes usually show none) and the smoke result of the Deploy Version run that deployed it (`smoke ✓` / `✗` / `…`, from the run's smoke and health-check jobs, found through the GitHub Deployment at the artifact SHA; EF runs have none). The chip's tooltip and aria-label say the same in words, including both halves of a built lane. The full artifact SHA used for these lookups stays on the server.
- NOVA-6801 AC4: each tst/stg/prod lane on a deploy card names the artifact commit that environment runs, read from the cpt-artifacts manifest (never a run's head SHA); "built" marks a build-only record. When the newest tst record is build-only, the lane also names the newest deployed artifact (`<old> deployed · <new> built`), since the build record lands before Deploy Version runs. A failed read keeps a lane's last good evidence, per lane, for up to 30 minutes, then the lane shows nothing. Its own 5 min cache and read-only cpt-artifacts token; if it cannot be read, the lane shows nothing extra.
- NOVA-7415 hardening: preview and branch deploys keep their own pairing store.
- Docs: AI agents may run Netlify CLI steps themselves, including token rotation on request (Kyle, 12/9/2026); env changes need a new build; Jira reads JIRA_SERVICE_* before KYLE_*.
- NOVA-7415 hardening: security response headers on every path; the admin sign-in limit is per caller.
- Finance office screen at `/tv/finance` with its own rotating backgrounds. Its menu label and name card come from `DASHBOARD_ROSTER.officeCards.finance`; without it both read "Finance Office" (NOVA-7415).
- Home page: the office screens are one "Executive Offices" split button (the face opens the default screen, the arrow lists all three), and dropdown menus follow the active theme.
- cpt-tv authenticator (NOVA-7415): every Jira route needs a paired TV. TVs pair by showing a short code that an admin approves at `/pair`; paired TVs can be listed and revoked there.
- Miami Vice Light theme in the theme cycle, next to Miami Vice (NOVA-3699).

## 1.0.0 - 2026-12-08

- Initial import of the TV dashboard code (NOVA-7415). Code only: earlier history stays in the private archive.
