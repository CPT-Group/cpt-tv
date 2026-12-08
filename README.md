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
`NEXT_PUBLIC_DASHBOARD_ROSTER` (JSON, shape in `src/config/dashboardRoster.ts`). Without it the Jira
widgets show nobody, and a production Netlify build refuses to run.

## Branches and deploys

| branch | role | deploys |
|---|---|---|
| `development` (default) | feature PRs land here | none (or a Netlify branch deploy) |
| `production` | promotion PR `development` -> `production` | Netlify production, https://cpt-tv.netlify.app |

Both branches are protected: changes arrive by pull request only, with one approving review and these
required checks: `typecheck`, `lint`, `build`, `data-guard`, `pii-guard`. No force-push, no deletion.

## Data never goes in this repo

This repository is **public**. It holds code only.

- Data exports, CSVs, SQL, audit files and analysis notes go in a `local_dev_private` folder **outside**
  this repo (for example `C:\local_dev\local_dev_private\cpt-tv\`). `.gitignore` blocks the common types.
- `data/cursor-analytics/csv/` is intentionally empty in git. Drop Cursor exports there locally to see
  them in `npm run dev`; they are ignored and never committed.
- Two CI checks guard every pull request and push to `development` and `production`:
  - `data-guard` (`scripts/check-data-guard.mjs`): data and key file types, env files, JSON outside the
    config allowlist, secret-shaped strings and private-range IP addresses.
  - `pii-guard` (`scripts/check-no-pii.mjs`): files holding 10 or more outside e-mail addresses or any
    SSN-shaped value.
- Run both locally with `npm run check:data` and `npm run check:pii`.

If a data file is ever committed, removing it in a later commit is not enough: the history is public.
