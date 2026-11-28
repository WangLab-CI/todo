# Lab To-do

**https://wanglab-ci.github.io/todo/**

To-do lists for each lab member, recorded during group meetings and ticked off as they are done. It runs alongside the [lab paper portal](https://wanglab-ci.github.io/paper_database/) ([WangLab-CI/paper_database](https://github.com/WangLab-CI/paper_database)) and uses the same Supabase project, member allowlist and sign-in. Both sites are on `wanglab-ci.github.io`, so signing in to one signs you in to the other.

- **Hosting:** static site on GitHub Pages (this repository, no build step).
- **Data and sign-in:** the paper portal's Supabase project. All to-do data lives in Supabase, never in this repository.
- **Access:** enforced in the database by Postgres Row Level Security (`supabase/todo_schema.sql`), not by the web page.

## Pages

| Page | What it does |
|---|---|
| **Board** | One column per member, in that member's colour. Type a to-do into a member's column and press Enter. Items are recorded under the **meeting date** shown at the top (today by default; pick an earlier date to enter items from a past meeting). Members tick items off as they complete them; the database records who ticked it and when. Optional due dates; overdue items are shown in red. |
| **Member page** | One member's full list: open and completed items, details, and a filter by meeting. |
| **Meetings** | Every meeting date with the items recorded at it and how many are done. **Copy as text** gives a plain-text list for minutes or email. |
| **Colours & access** | Each member's colour (16-colour palette, every pair at least CIE76 ΔE 15 apart, or any custom colour). Identical or very similar colours (ΔE < 15) are flagged so a clash can be fixed. Shows who can edit which list; admins can grant extra edit access. |

## Who can do what

| | member | admin |
|---|---|---|
| Read every member's list | ✓ | ✓ |
| Add, edit, tick off items on **own** list | ✓ | ✓ |
| Add, edit, tick off items on **another** member's list | only if an admin granted it | ✓ |
| Delete an item | only items they added | all |
| Change colour | own | anyone's |
| Grant / remove edit access to a list | | ✓ |

Who can see the site at all, and who is an admin, is managed on the paper portal's **Admin** page (the shared allowlist).

Sign-ins, visits (first page load per browser tab) and sign-outs are recorded in the paper portal's admin-only **Access log**, together with the portal's own (site = `todo`). The sign-in page tells members this. The table is defined in the portal's `supabase/schema.sql`; until that has been re-run, nothing is logged and the site works as normal.

Other members' ticks appear without reloading when Supabase Realtime is available (the schema adds the tables to the `supabase_realtime` publication). Otherwise the page refreshes every minute and whenever the tab is reopened.

## One-time setup

1. **Database.** Supabase → **SQL Editor**: paste the whole of [`supabase/todo_schema.sql`](supabase/todo_schema.sql) and run it. It needs the paper portal's `supabase/schema.sql` to have been run first, and it is safe to re-run.
2. **Sign-in redirect.** Supabase → **Authentication → URL Configuration → Redirect URLs**: add `https://wanglab-ci.github.io/todo/`. Without it, signing in from this site returns you to the portal instead.
3. **Email template.** If members sign in by email from an institutional mailbox, set up the email template described in the paper portal's README (Configure sign-in → Email template). Otherwise mail scanners use up the sign-in links. With it, a link opens a **Finish signing in** button here.
4. **GitHub Pages.** This repository → **Settings → Pages → Source: GitHub Actions**. Every push to `main` runs the tests and deploys `site/`.

`site/js/config.js` holds the Supabase project URL and publishable key, the same values as the portal's. The publishable key is public by design; every request is checked by Row Level Security.

Members are given an unused palette colour the first time they, or an admin, open the site. Colours can be changed under **Colours & access**.

## Development

```
site/
  index.html
  css/style.css       base styles (shared look with the paper portal)
  css/todo.css        to-do styles; member colours via --mc / --mc-fg
  js/config.js        Supabase URL + publishable key
  js/db.js, util.js, ui.js, auth.js   client, helpers, dialogs, sign-in screens
  js/colors.js        palette, contrast, colour-difference checks (pure functions)
  js/todo.js          router and pages
supabase/todo_schema.sql   tables, triggers, RLS (idempotent; run after the portal's schema.sql)
tests/                     colour unit tests, RLS tests, browser smoke test
```

- On deploy, `scripts/version-assets.mjs` adds `?v=<commit>` to every local script, stylesheet and module import, so browsers load the new files after an update.
- Run locally: `npm run serve`, open `http://localhost:8001`, and add that address to Supabase's Redirect URLs.
- `npm test` runs the colour unit tests.
- RLS tests against Postgres 15+: `psql -f tests/mock_supabase_auth.sql -f <portal>/supabase/schema.sql -f supabase/todo_schema.sql -f tests/test_todo_rls.sql`. CI runs this on every push, fetching the portal's schema from its `main` branch.
- Browser smoke test: `node tests/e2e/todo-smoke.mjs` drives every page against an in-memory mock of Supabase, as admin, as member and at phone width (needs Playwright).
