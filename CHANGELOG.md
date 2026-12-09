# Changelog

## Unreleased

- NOVA-7415 hardening: preview and branch deploys keep their own pairing store.
- Docs: AI agents may run Netlify CLI steps themselves, including token rotation on request (Kyle, 12/9/2026); env changes need a new build; Jira reads JIRA_SERVICE_* before KYLE_*.
- NOVA-7415 hardening: security response headers on every path; the admin sign-in limit is per caller.
- cpt-tv authenticator (NOVA-7415): every Jira route needs a paired TV. TVs pair by showing a short code that an admin approves at `/pair`; paired TVs can be listed and revoked there.

## 1.0.0 - 2026-12-08

- Initial import of the TV dashboard code (NOVA-7415). Code only: earlier history stays in the private archive.
