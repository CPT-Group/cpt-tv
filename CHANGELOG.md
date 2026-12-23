# Changelog

## Unreleased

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
