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
| **People & access** | The roster. **Admins can add a person by name and email before they join** (for example, a new student), optionally adding the email to the member allowlist at the same time, and record to-dos for them straight away. When that person first signs in with that email, the list becomes theirs. Admins can also rename, archive (off the board for everyone, items kept; e.g. alumni) or remove people, and **make a person's list private**: hidden from other members, shown to admins in a separate **Private lists** section on the board. Each person's colour (16-colour palette, every pair at least CIE76 ΔE 15 apart, or any custom colour); identical or very similar colours (ΔE < 15) are flagged. Shows who can edit which list; admins can grant extra edit access. |

## Who can do what

| | member | admin |
|---|---|---|
| Read every member's list | all except 🔒 private lists (their own private list, and ones they can edit, are visible) | ✓ |
| Add, edit, tick off items on **own** list | ✓ | ✓ |
| Add, edit, tick off items on **another** member's list | only if an admin granted it | ✓ |
| Add, rename, archive or remove people; make a list private | | ✓ |
| Add to the PI list / Lab list | ✓ | ✓ |
| Tick PI-list items | if designated by an admin | ✓ |
| Tick Lab-list items | ✓ | ✓ |
| Abandon a PI-list item | ones they added | all |
| Delete an item | only items they added | all |
| Change colour and display name | own | anyone's |
| Grant / remove edit access to a list | | ✓ |

Who can see the site at all, and who is an admin, is managed on the paper portal's **Admin** page (the shared allowlist), or with the checkbox when adding a person here. Members who sign in are added to the roster automatically.

Sign-ins, visits (first page load per browser tab) and sign-outs are recorded in the paper portal's admin-only **Access log**, together with the portal's own (site = `todo`). The sign-in page tells members this. The table is defined in the portal's `supabase/schema.sql`; until that has been re-run, nothing is logged and the site works as normal.

Other members' ticks appear without reloading when Supabase Realtime is available (the schema adds the tables to the `supabase_realtime` publication). Otherwise the page refreshes every minute and whenever the tab is reopened.

## One-time setup

1. **Database.** Supabase → **SQL Editor**: paste the whole of [`supabase/todo_schema.sql`](supabase/todo_schema.sql) and run it. It needs the paper portal's `supabase/schema.sql` to have been run first, and it is safe to re-run.
2. **Sign-in redirect.** Supabase → **Authentication → URL Configuration → Redirect URLs**: add `https://wanglab-ci.github.io/todo/`. Without it, signing in from this site returns you to the portal instead.
3. **Email template.** If members sign in by email from an institutional mailbox, set up the email template described in the paper portal's README (Configure sign-in → Email template). Otherwise mail scanners use up the sign-in links. With it, a link opens a **Finish signing in** button here.
4. **GitHub Pages.** This repository → **Settings → Pages → Source: GitHub Actions**. Every push to `main` runs the tests and deploys `site/`.

`site/js/config.js` holds the Supabase project URL and publishable key, the same values as the portal's. The publishable key is public by design; every request is checked by Row Level Security.

Members are given an unused palette colour the first time they, or an admin, open the site. Colours can be changed under **Colours & access**.

## Shared lists

Two lists at the top of the board belong to no one in particular:

| | **PI list** | **Lab list** |
|---|---|---|
| Add items | every member | every member |
| Tick complete | admins and members an admin designates (People & access → Who can edit which list → PI list) | every member |
| Change an item's text | whoever added it, or an admin | whoever added it, or an admin |
| Abandon an item | whoever added it, or an admin (it stays on the list, marked abandoned, and can be restored) | — |
| Delete an item | admins only (abandon keeps a record) | whoever added it, or an admin |

Each shared list shows a message at the top (defaults in `DEFAULT_MESSAGES` in `site/js/todo.js`); admins can change it under People & access → Edit (stored in `todo_people.description`). The rules above appear in the ⓘ next to the list name and on the list's own page. The full names of who added, ticked or abandoned each item, and when, are shown on both lists. The rules are enforced in the database (`todo_item_rules()` trigger and the delete policy), not only in the page. Admins can rename either list, change its colour, archive it or make it private.

## Private lists

A private list (and its items) can be read only by that person, admins, and members an admin has given edit access to that list. This is enforced in the database (`todo_can_view()` in the read policies), so other members cannot see it on the board, the Meetings page, or by querying the API. The person sees their own list as usual, marked 🔒 private.

## Updating from the first version

The first version kept lists per signed-in account. The current `supabase/todo_schema.sql` keeps them per person on a roster (`todo_people`), so people can be added before they join. Re-running the file upgrades the database in place: every existing item, colour and edit permission is carried over (checked by `tests/test_todo_migration.sql`). Run it in the SQL Editor **before** the site update goes live; until then the site shows "The to-do tables need setting up or updating".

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
supabase/todo_schema.sql   tables, triggers, RLS (idempotent; run after the portal's schema.sql; upgrades v1)
tests/                     colour unit tests, RLS tests, upgrade tests (fixtures/todo_schema_v1.sql, v2), browser smoke test
```

- On deploy, `scripts/version-assets.mjs` adds `?v=<commit>` to every local script, stylesheet and module import, so browsers load the new files after an update.
- Run locally: `npm run serve`, open `http://localhost:8001`, and add that address to Supabase's Redirect URLs.
- `npm test` runs the colour unit tests.
- RLS tests against Postgres 15+: `psql -f tests/mock_supabase_auth.sql -f <portal>/supabase/schema.sql -f supabase/todo_schema.sql -f tests/test_todo_rls.sql`. CI runs this on every push, fetching the portal's schema from its `main` branch.
- Browser smoke test: `node tests/e2e/todo-smoke.mjs` drives every page against an in-memory mock of Supabase, as admin, as member and at phone width (needs Playwright).
