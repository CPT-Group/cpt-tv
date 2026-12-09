# cpt-tv

The office TV dashboards for CPT Group, served by Netlify at https://cpt-tv.netlify.app.

| screen | route |
|---|---|
| NOVA Daily | `/tv/dev-corner-one` |
| Deploy lanes | `/tv/dev-corner-two` |
| Conference room | `/tv/conference-room` |
| Trevor | `/tv/trevor` |
| Jackie's office | `/tv/jackie` |
| Julie's office | `/tv/julie` |
| Finance office | `/tv/finance` |

Next.js 16, React 19 and PrimeReact. The server routes under `src/app/api/` read Jira and GitHub
for the dashboard analytics.

## Run it

```bash
npm ci
npm run dev        # http://localhost:3333
npm run build && npm run lint && npm run typecheck
```

Local settings go in `.env.local` (git-ignored). Production settings live only in the Netlify site
environment. Never commit a secret.

The team roster and office-screen assignees (Jira account IDs and names) are config, not code:
`DASHBOARD_ROSTER` (JSON, shape in `src/config/dashboardRoster.ts`; `officeCards` holds the menu label and name card of an office screen that has no name in code). It is server-only: the browser
gets it from the session-checked `/api/roster`, and `scripts/check-static-bundle.mjs` fails CI if a
roster value or a Jira account ID lands in `.next/static`. Without it the Jira widgets show nobody,
and a production Netlify build refuses to run.

## cpt-tv authenticator (TV sign-in)

The data routes run on server-side tokens (Jira, GitHub), so only a paired TV, or an admin phone
signed in at `/pair`, may call them or open a dashboard. Anyone else gets 401 (503 when the settings
below are missing), no upstream call is made, and a dashboard page shows the pairing screen instead.

| open to everyone | gated |
|---|---|
| `/api/time`, `/api/tv-auth/*`, `/pair`, `/tv-pair`, static assets | `/`, `/tv`, `/tv/*`, every other `/api/*` route |

Pairing a TV, nothing typed on the TV:

1. Open the TV's dashboard, e.g. `/tv/conference-room`. An unpaired TV shows a 6-character code such
   as `K7P-4QX` instead of the dashboard. Codes last 10 minutes and renew themselves.
2. On a phone, open `/pair`. The first time, paste the admin key (it stays signed in for 90 days).
3. Type the code, give the TV a name (e.g. `dev-corner-one`), tap **Approve**. The TV opens its
   dashboard within seconds and stays paired for a year.

`/pair` also lists every paired TV with its name, when it was last seen, and a **Revoke** button. A
revoked TV goes back to showing a code within 5 minutes. A phone signed in at `/pair` can open any
dashboard itself without pairing.

| Netlify setting (secret) | what it does | rotating it |
|---|---|---|
| `TV_SESSION_SECRET` | signs the TV and admin cookies | unpairs every TV and signs out every phone |
| `TV_ADMIN_KEY` | what an admin pastes at `/pair` | signs out every phone; TVs stay paired |

Both must be at least 32 characters. Pending codes, paired TVs and rate limits live in the Netlify
Blobs store `tv-auth`.

Known limits, by design:

- Anyone can make a TV show a code, so **only approve a code you can see on a TV in front of you**.
  A code read out by someone else (chat, phone, email) is how a stranger's browser would get paired.
- Admin sign-in is capped at 5 attempts per network per 15 minutes and 50 per hour overall. A
  few networks guessing keys can use up the overall cap and block new phone sign-ins for up to an
  hour. Phones already signed in, and paired TVs, are not affected. Code: `src/lib/tvAccess.ts`, `src/lib/tvPairing.ts`; tests:
`npm run test:tv-auth`.

## Branches and deploys

| branch | role | deploys |
|---|---|---|
| `development` (default) | feature PRs land here | none (or a Netlify branch deploy) |
| `production` | promotion PR `development` -> `production` | Netlify production, https://cpt-tv.netlify.app |

Both branches are protected: changes arrive by pull request only, with one approving review and these
required checks: `typecheck`, `lint`, `build`, `data-guard`, `pii-guard`. No force-push, no deletion.

## Netlify

The site is hosted on Netlify at https://cpt-tv.netlify.app.

- **Runtime:** Netlify's Next.js runtime (`@netlify/plugin-nextjs` 5, Node 24), detected from the framework, so the repo
  has no `netlify.toml`. The API routes and server pages run in one Netlify Function (the Next.js server handler), and
  `src/middleware.ts` runs as an edge function.
- **Deploys:** production deploys from the `production` branch (see the table above).
- **Blobs:** one Netlify Blobs store, `tv-auth`, with strong consistency. It holds pending pairing codes, paired TVs and
  rate limits (`src/lib/tvAuthStore.ts`).
- **Environment variables** are set in the Netlify site settings and never in git. They are listed here by name only;
  never print or paste their values.

| variable | used for |
|---|---|
| `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY` | GitHub App installation token for the deploy-status lanes |
| `JIRA_BASE_URL`, `JIRA_SERVICE_EMAIL`, `JIRA_SERVICE_TOKEN` | Jira reads (falls back to `KYLE_EMAIL` / `KYLE_JIRA_TOKEN` until a Jira service account exists) |
| `TV_SESSION_SECRET`, `TV_ADMIN_KEY` | TV and admin sign-in (see the authenticator section) |
| `DASHBOARD_ROSTER` | team roster JSON. Server-only, read at runtime and served to paired screens by `/api/roster`. It replaces `NEXT_PUBLIC_DASHBOARD_ROSTER`, which is no longer read and can be deleted from Netlify |

Netlify sets `NETLIFY` and `CONTEXT` itself.

Documentation:

- Netlify docs: https://docs.netlify.com/
- Netlify CLI: https://docs.netlify.com/api-and-cli-guides/cli-guides/get-started-with-cli/

### Netlify CLI for AI agents (allowed)

Kyle, 12/9/2026: *"netlify cli commands for agents are allowed and nothing is blocked including token rotations
and is encouraged when asked as this is to be more secure"*.

- Agents run Netlify steps themselves (`npx -y netlify-cli ...`, or the Netlify connector) instead of handing
  them to a person: `env:list`, `env:set`, `env:unset`, `link`, deploys.
- Token rotation is encouraged when asked. Read values from local env files; never print, commit or paste a
  secret value.
- After an env change, trigger a **new build**. Republishing an older deploy keeps the env it was built with.
- Jira credentials: the code reads `JIRA_SERVICE_TOKEN` / `JIRA_SERVICE_EMAIL` **before** `KYLE_JIRA_TOKEN` /
  `KYLE_EMAIL` (`src/lib/jiraCredentials.ts`), so rotate whichever is set, and set values without quote marks.

## Data never goes in this repo

This repository is **public**. It holds code only.

- Data exports, CSVs, SQL, audit files and analysis notes go in a `local_dev_private` folder **outside**
  this repo. `.gitignore` blocks the common types.
- Two CI checks guard every pull request and push to `development` and `production`:
  - `data-guard` (`scripts/check-data-guard.mjs`): data and key file types, env files, JSON outside the
    config allowlist, secret-shaped strings and private-range IP addresses.
  - `pii-guard` (`scripts/check-no-pii.mjs`): files holding 10 or more outside e-mail addresses or any
    SSN-shaped value.
- Run both locally with `npm run check:data` and `npm run check:pii`.

If a data file is ever committed, removing it in a later commit is not enough: the history is public.
