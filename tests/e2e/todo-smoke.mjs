// Browser smoke test for the to-do site against the in-memory
// mock Supabase client. No CDN access needed.
//   node tests/e2e/todo-smoke.mjs        (screenshots go to $SHOT_DIR or /tmp)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = process.env.SITE_DIR || path.resolve(here, '../../site');   // SITE_DIR: test a processed copy
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(SITE, p);
  if (!f.startsWith(SITE) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  let body = fs.readFileSync(f);
  if (p === '/js/config.js') body = Buffer.from(String(body).replace(/SUPABASE_URL: "[^"]*"/, 'SUPABASE_URL: "https://mock.supabase.co"').replace(/LAB_NAME: "[^"]*"/, 'LAB_NAME: "Test Lab"'));
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  res.end(body);
}).listen(0);
const BASE = `http://127.0.0.1:${server.address().port}/`;
const PI = '00000000-0000-0000-0000-00000000000a';
const STU = '00000000-0000-0000-0000-00000000000b';

const browser = await chromium.launch();
const errors = [];
async function newPage(opts = {}) {
  const page = await browser.newPage({ viewport: { width: 1300, height: 860 }, locale: 'en-GB', ...opts });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.route('https://cdn.jsdelivr.net/npm/**', (route) => {
    if (route.request().url().includes('@supabase/supabase-js'))
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(path.join(here, 'mock-supabase.js')) });
    route.abort();
  });
  return page;
}
let step = 0;
const ok = (msg) => console.log(`  ✓ ${++step}. ${msg}`);
const shot = (page, n) => page.screenshot({ path: path.join(process.env.SHOT_DIR || '/tmp', `todo-${n}.png`) });
const db = (page, expr) => page.evaluate(`(() => { const DB = window.__MOCK_DB__; return ${expr}; })()`);
const col = (id) => `.mcol:has(a.mname[href="#/m/${id}"])`;
const pidOf = (page, email) => db(page, `DB.todo_people.find((p) => p.email === '${email}').id`);
const listOf = (page, kind) => db(page, `DB.todo_people.find((p) => p.kind === '${kind}').id`);
let P, S;   // roster ids of the PI and the student (new on every page load)

let page;
try {
  // ---------------- PI (admin) ----------------
  page = await newPage();
  await page.goto(BASE + '#/');
  await page.waitForSelector('.mcol');
  P = await pidOf(page, 'pi@lab.org'); S = await pidOf(page, 'stu@lab.org');
  if ((await page.locator('.mcol:not(.shared)').count()) !== 2) throw new Error('expected 2 member columns (pending user hidden)');
  if ((await page.locator('.mcol.shared').count()) !== 2) throw new Error('expected the PI list and the Lab list');
  const cols = await db(page, 'DB.todo_people.map((r) => r.color)');
  if (cols.some((c) => !c) || new Set(cols).size !== cols.length) throw new Error('admin should save distinct default colours for every list');
  ok('board shows the two shared lists and one coloured column per member; distinct colours saved');
  const logged = await db(page, 'DB.access_log.map((r) => r.site + ":" + r.event).join()');
  if (logged !== 'todo:visit') throw new Error(`expected one to-do visit in the access log, got "${logged}"`);
  ok('visit recorded in the access log');

  await page.fill(`form[data-add="${S}"] [name=title]`, 'Run qPCR on batch 3');
  await page.press(`form[data-add="${S}"] [name=title]`, 'Enter');
  await page.waitForSelector(`${col(S)} .item:has-text("Run qPCR on batch 3")`);
  await page.waitForSelector(`${col(S)} .item:has-text("added by Test")`);
  if ((await page.inputValue(`form[data-add="${S}"] [name=title]`)) !== '') throw new Error('add box should clear');
  ok('admin adds an item to a student’s list');

  await page.fill(`form[data-add="${P}"] [name=title]`, 'Review report <img src=x onerror=alert(1)> https://example.org/x');
  await page.fill(`form[data-add="${P}"] [name=due]`, '2020-01-01');
  await page.click(`form[data-add="${P}"] button`);
  await page.waitForSelector(`${col(P)} .item.overdue`);
  if (await page.locator('.item img').count()) throw new Error('HTML in a title was rendered');
  await page.waitForSelector(`${col(P)} .item a[href="https://example.org/x"]`);
  ok('own item with due date: overdue flagged; HTML escaped; links clickable');

  await page.check(`${col(S)} [data-check]`);
  await page.waitForSelector(`${col(S)} .item.done`);
  if (!(await db(page, `DB.todo_items.find((i) => i.title.startsWith('Run qPCR')).done`))) throw new Error('done not saved');
  ok('check off an item');

  await page.fill('#mdate', '2026-11-21');
  await page.dispatchEvent('#mdate', 'change');
  await page.waitForSelector('text=recorded under the meeting of');
  await page.fill(`form[data-add="${S}"] [name=title]`, 'Order antibodies');
  await page.press(`form[data-add="${S}"] [name=title]`, 'Enter');
  await page.waitForSelector(`${col(S)} .item:has-text("Order antibodies")`);
  if ((await db(page, `DB.todo_items.find((i) => i.title === 'Order antibodies').meeting_date`)) !== '2026-11-21') throw new Error('meeting date not used');
  await page.click('#mdate-today');
  ok('items recorded under a chosen meeting date');

  await page.hover(`${col(S)} .item:has-text("Order antibodies")`);
  await page.click(`${col(S)} .item:has-text("Order antibodies") [data-edit]`);
  await page.fill('#edit [name=title]', 'Order CD8 antibodies');
  await page.fill('#edit [name=details]', 'Two clones; check stock first');
  await page.click('#edit button.primary');
  await page.waitForSelector(`${col(S)} .item:has-text("Order CD8 antibodies")`);
  ok('edit an item');
  await shot(page, 'board');

  await page.click(`${col(S)} a.mname`);
  await page.waitForSelector('.member-head');
  await page.waitForSelector('text=Open (1)');
  await page.waitForSelector('text=Done (1)');
  await page.waitForSelector('.item:has-text("Two clones")');
  ok('member page: open and done lists with details');

  await page.goto(BASE + '#/meetings');
  await page.waitForSelector('.meet-list li');
  if ((await page.locator('.meet-list li').count()) !== 2) throw new Error('expected 2 meetings');
  await page.click('.meet-list li:has-text("21 Nov") a');
  await page.waitForSelector('h2:has-text("Meeting of 21 Nov")');
  ok('meetings page groups items by meeting date');
  await shot(page, 'meetings');

  await page.goto(BASE + '#/settings');
  await page.waitForSelector('.tbl.colours');
  const piColour = await db(page, `DB.todo_people.find((r) => r.id === '${P}').color`);
  await page.click(`[data-colour="${S}"]`);
  await page.click(`.palette .sw[data-c="${piColour}"]`);
  await page.waitForSelector('#warn:has-text("Same colour as")');
  await page.click('[data-a=save]');
  await page.waitForSelector('text=hard to tell apart');
  ok('identical colours are flagged');
  await page.click(`[data-colour="${S}"]`);
  await page.fill('#custom', '#5e2b97');
  await page.dispatchEvent('#custom', 'input');
  await page.click('[data-a=save]');
  await page.waitForFunction(() => !document.body.innerText.includes('hard to tell apart'));
  if ((await db(page, `DB.todo_people.find((r) => r.id === '${S}').color`)) !== '#5e2b97') throw new Error('colour not saved');
  ok('admin changes a member’s colour');

  await page.selectOption(`form.grant[data-page="${P}"] select`, STU);
  await page.click(`form.grant[data-page="${P}"] button`);
  await page.waitForSelector(`[data-revoke="${P}|${STU}"]`);
  if ((await db(page, 'DB.todo_editors.length')) !== 1) throw new Error('grant not saved');
  await page.click(`[data-revoke="${P}|${STU}"]`);
  await page.waitForFunction(() => !document.querySelector('[data-revoke]'));
  ok('admin grants and revokes edit access to another list');
  await shot(page, 'settings');

  // add a person who has not joined yet; record an item for them; hide and show
  await page.fill('#add-person [name=name]', 'Jane Newstart');
  await page.fill('#add-person [name=email]', 'Jane.Newstart@Lab.org');
  await page.click('#add-person button');
  await page.waitForSelector('text=Jane Newstart added');
  const J = await pidOf(page, 'jane.newstart@lab.org');
  if (!(await db(page, `DB.allowlist.some((a) => a.email === 'jane.newstart@lab.org' && a.role === 'member')`))) throw new Error('allowlist not updated');
  await page.waitForSelector(`.tbl.colours tr:has-text("Jane Newstart") :text("not signed in yet · can sign in")`);
  await page.goto(BASE + '#/');
  await page.waitForSelector(`${col(J)} .ro:has-text("not signed in yet")`);
  await page.fill(`form[data-add="${J}"] [name=title]`, 'Complete safety training');
  await page.press(`form[data-add="${J}"] [name=title]`, 'Enter');
  await page.waitForSelector(`${col(J)} .item:has-text("Complete safety training")`);
  ok('admin adds a person before they join (and to the allowlist) and records their to-dos');
  await shot(page, 'board-new-person');
  await page.goto(BASE + '#/settings');
  await page.click(`[data-archive="${J}"]`);
  await page.waitForSelector('details.hidden-people summary:has-text("Archived (1)")');
  await page.goto(BASE + '#/');
  await page.waitForSelector('.mcol');
  if (await page.locator(col(J)).count()) throw new Error('archived person should not have a column');
  await page.goto(BASE + '#/settings');
  await page.click('details.hidden-people summary');
  await page.click(`[data-restore="${J}"]`);
  await page.waitForFunction(() => !document.querySelector('details.hidden-people'));
  await page.click(`[data-edit-person="${J}"]`);
  await page.fill('#person [name=name]', 'Jane N.');
  await page.click('#person button.primary');
  await page.waitForSelector('.tbl.colours td:has-text("Jane N.")');
  await page.click(`[data-remove-person="${J}"]`);
  await page.click('.modal [data-a=yes]');
  await page.waitForFunction(() => !document.body.innerText.includes('Jane N.'));
  if (await db(page, `DB.todo_items.some((i) => i.title === 'Complete safety training')`)) throw new Error('removing a person should remove their items');
  ok('admin archives, restores, renames and removes a person');

  // shared lists: admin designates the student to tick PI-list items
  const PIL = await listOf(page, 'pi'), LAB = await listOf(page, 'lab');
  await page.goto(BASE + '#/');
  await page.waitForSelector('.mcol.shared');
  await page.fill(`form[data-add="${PIL}"] [name=title]`, 'Sign off the ethics amendment');
  await page.press(`form[data-add="${PIL}"] [name=title]`, 'Enter');
  await page.waitForSelector(`${col(PIL)} .item:has-text("Sign off the ethics amendment")`);
  await page.waitForSelector(`${col(PIL)} .rule:has-text("Let me know what you need from me, by which time, and I will get it done. -Guiping")`);
  await page.waitForSelector(`${col(PIL)} .info[title*="only people an admin designated can tick"]`);
  await page.waitForSelector(`${col(LAB)} .rule:has-text("Thank you for looking after each other")`);
  await page.goto(BASE + '#/settings');
  await page.selectOption(`form.grant[data-page="${PIL}"] select`, STU);
  await page.click(`form.grant[data-page="${PIL}"] button`);
  await page.waitForSelector(`[data-revoke="${PIL}|${STU}"]`);
  if (await page.locator(`form.grant[data-page="${LAB}"]`).count()) throw new Error('Lab list needs no designations');
  if (await page.locator(`[data-remove-person="${PIL}"]`).count()) throw new Error('shared lists cannot be removed');
  await page.click(`[data-edit-person="${LAB}"]`);
  await page.fill('#person [name=description]', 'Lab first, coffee second.');
  await page.click('#person button.primary');
  await page.goto(BASE + '#/');
  await page.waitForSelector(`${col(LAB)} .rule:has-text("Lab first, coffee second.")`);
  await page.goto(BASE + '#/m/' + PIL);
  await page.waitForSelector('.list-message:has-text("I will get it done. -Guiping")');
  await page.waitForSelector('.member-head :text("Ticking complete: admins")');
  ok('admin adds to the PI list, designates who can tick, and edits a list message; rules shown on the list page');

  // private list: shown to the admin in a separate section
  await page.goto(BASE + '#/settings');
  await page.click(`[data-private="${S}"]`);
  await page.click('.modal [data-a=yes]');
  await page.waitForSelector('text=List is now private');
  if (!(await db(page, `DB.todo_people.find((p) => p.id === '${S}').private`))) throw new Error('private not saved');
  await page.goto(BASE + '#/');
  await page.waitForSelector(`.private-section ${col(S)}`);
  if ((await page.locator(`.page-head ~ .cols ${col(S)}`).count())) throw new Error('private list must not be in the main board');
  await page.waitForSelector(`${col(S)} .lock`);
  ok('admin makes a list private; it moves to a separate "Private lists" section');
  await shot(page, 'board-private');
  await page.goto(BASE + '#/settings');
  await page.click(`[data-public="${S}"]`);
  await page.waitForSelector('text=List is visible to all members');
  await page.close();

  // ---------------- student (member) ----------------
  page = await newPage();
  await page.goto(BASE + '?as=b#/');
  await page.waitForSelector('.mcol');
  P = await pidOf(page, 'pi@lab.org'); S = await pidOf(page, 'stu@lab.org');
  if ((await db(page, 'DB.todo_people.filter((p) => p.color).map((p) => p.email).join()')) !== 'stu@lab.org') throw new Error('member should save only their own colour');
  if (await page.locator(`form[data-add="${P}"]`).count()) throw new Error('member must not get an add box on the PI list');
  await page.waitForSelector(`${col(P)} .ro`);
  await page.fill(`form[data-add="${S}"] [name=title]`, 'Write methods section');
  await page.press(`form[data-add="${S}"] [name=title]`, 'Enter');
  await page.waitForSelector('.item:has-text("Write methods section")');
  await page.evaluate(([piPerson, stuPerson, piUser]) => {
    const t = new Date().toISOString();
    window.__MOCK_DB__.todo_items.push(
      { id: crypto.randomUUID(), person_id: piPerson, title: 'PI task', details: '', meeting_date: '2026-11-28', due_date: null, done: false, created_by: piUser, created_at: t, updated_at: t },
      { id: crypto.randomUUID(), person_id: stuPerson, title: 'Assigned by PI', details: '', meeting_date: '2026-11-28', due_date: null, done: false, created_by: piUser, created_at: t, updated_at: t });
    document.dispatchEvent(new Event('visibilitychange'));
  }, [P, S, PI]);
  await page.waitForSelector('.item:has-text("PI task")');
  if (!(await page.isDisabled(`.item:has-text("PI task") [data-check]`))) throw new Error('PI item checkbox should be read-only');
  if (await page.locator('.item:has-text("PI task") [data-edit]').count()) throw new Error('no edit on others’ items');
  await page.check('.item:has-text("Assigned by PI") [data-check]');
  await page.waitForSelector('.item.done:has-text("Assigned by PI")');
  await page.click('.item:has-text("Assigned by PI") [data-edit]');
  await page.waitForSelector('text=Only the person who added it, or an admin, can delete it.');
  await page.click('[data-a=cancel]');
  ok('member: own list editable, others read-only; cannot delete items the PI added');
  await page.evaluate(([piPerson, stuPerson]) => {
    for (const p of window.__MOCK_DB__.todo_people) if (p.id === piPerson || p.id === stuPerson) p.private = true;
    document.dispatchEvent(new Event('visibilitychange'));
  }, [P, S]);
  await page.waitForFunction((sel) => !document.querySelector(sel), col(P));
  if (await page.locator('.item:has-text("PI task")').count()) throw new Error('private list items must be hidden from other members');
  await page.waitForSelector(`${col(S)} .lock`);
  if (await page.locator('.private-section').count()) throw new Error('members do not get the admin private section');
  await page.waitForSelector(`form[data-add="${S}"]`);
  ok('member: another person’s private list is invisible; own private list visible with a lock and still editable');
  await page.evaluate(() => { for (const p of window.__MOCK_DB__.todo_people) p.private = false; document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForSelector(col(P));
  await shot(page, 'member-view');

  // shared lists as a member (not designated): add to both; tick Lab item; cannot tick PI item; abandon own PI item
  const PIL2 = await listOf(page, 'pi'), LAB2 = await listOf(page, 'lab');
  await page.fill(`form[data-add="${PIL2}"] [name=title]`, 'Sign my fellowship form');
  await page.press(`form[data-add="${PIL2}"] [name=title]`, 'Enter');
  await page.fill(`form[data-add="${LAB2}"] [name=title]`, 'Order pipette tips');
  await page.press(`form[data-add="${LAB2}"] [name=title]`, 'Enter');
  await page.waitForSelector(`${col(LAB2)} .item:has-text("Order pipette tips")`);
  await page.check(`${col(LAB2)} .item:has-text("Order pipette tips") [data-check]`);
  await page.waitForSelector(`${col(LAB2)} .item.done:has-text("by Student B")`);
  if (!(await page.isDisabled(`${col(PIL2)} .item:has-text("Sign my fellowship form") [data-check]`))) throw new Error('undesignated member must not tick PI items');
  await page.evaluate(([pil, piUser]) => {
    const t = new Date().toISOString();
    window.__MOCK_DB__.todo_items.push({ id: crypto.randomUUID(), person_id: pil, title: 'Someone elses PI request', details: '', meeting_date: '2026-11-28', due_date: null,
      done: false, abandoned: false, created_by: piUser, created_at: t, updated_at: t });
    document.dispatchEvent(new Event('visibilitychange'));
  }, [PIL2, PI]);
  await page.waitForSelector(`${col(PIL2)} .item:has-text("Someone elses PI request")`);
  if (await page.locator(`${col(PIL2)} .item:has-text("Someone elses PI request") [data-abandon], ${col(PIL2)} .item:has-text("Someone elses PI request") [data-edit]`).count())
    throw new Error('cannot abandon or edit someone else’s PI item');
  await page.hover(`${col(PIL2)} .item:has-text("Sign my fellowship form")`);
  await page.click(`${col(PIL2)} .item:has-text("Sign my fellowship form") [data-abandon]`);
  await page.click('.modal [data-a=yes]');
  await page.waitForSelector(`${col(PIL2)} .item.abandoned:has-text("abandoned")`);
  if (!(await db(page, `DB.todo_items.find((i) => i.title === 'Sign my fellowship form').abandoned`))) throw new Error('abandon not saved');
  await page.hover(`${col(PIL2)} .item:has-text("Sign my fellowship form")`);
  await page.click(`${col(PIL2)} .item:has-text("Sign my fellowship form") [data-unabandon]`);
  await page.waitForFunction(() => !window.__MOCK_DB__.todo_items.find((i) => i.title === 'Sign my fellowship form').abandoned);
  await page.hover(`${col(PIL2)} .item:has-text("Sign my fellowship form")`);
  await page.click(`${col(PIL2)} .item:has-text("Sign my fellowship form") [data-edit]`);
  if (await page.locator('.modal [data-a=delete]').count()) throw new Error('members cannot delete PI-list items');
  await page.click('.modal [data-a=cancel]');
  ok('member: adds to both shared lists; ticks Lab item (name shown); cannot tick PI items; abandons and restores own PI item');
  await page.evaluate(([pil, stu]) => {
    window.__MOCK_DB__.todo_editors.push({ page_person: pil, editor: stu });
    document.dispatchEvent(new Event('visibilitychange'));
  }, [PIL2, STU]);
  await page.waitForSelector(`${col(PIL2)} .item:has-text("Someone elses PI request") [data-check]:not([disabled])`);
  await page.check(`${col(PIL2)} .item:has-text("Someone elses PI request") [data-check]`);
  await page.waitForSelector(`${col(PIL2)} .item.done:has-text("by Student B")`);
  ok('member designated by the admin ticks PI-list items');
  await shot(page, 'shared-lists');

  await page.goto(BASE + '?as=b#/settings');
  await page.waitForSelector('.tbl.colours');
  if (await page.locator(`[data-colour="${P}"]`).count()) throw new Error('member must not change PI colour');
  if (await page.locator('form.grant').count()) throw new Error('member must not grant access');
  if (await page.locator('#add-person').count()) throw new Error('member must not add people');
  if (await page.locator('[data-archive]').count()) throw new Error('member must not archive people');
  if (await page.locator('[data-private]').count()) throw new Error('member must not make lists private');
  await page.click(`[data-colour="${S}"]`);
  await page.click('.palette .sw >> nth=5');
  await page.click('[data-a=save]');
  await page.waitForSelector('text=Colour saved');
  ok('member changes only their own colour; cannot grant access');
  await page.close();

  // ---------------- signed-out visitor: notice, then sign-in is logged ----------------
  page = await newPage();
  await page.goto(BASE + '#error=access_denied&error_code=otp_expired');
  await page.waitForSelector('.access-notice:has-text("sign-ins and visits are logged")');
  await page.fill('#magic [name=email]', 'pi@lab.org');
  await page.click('#magic button');
  await page.fill('#otp [name=token]', '123456');
  await page.click('#otp button.primary');
  await page.waitForSelector('.mcol');
  if ((await db(page, 'DB.access_log.map((r) => r.event).join()')) !== 'sign_in') throw new Error('sign-in not logged');
  await page.click('#btn-signout');
  await page.waitForFunction(() => window.__MOCK_DB__.access_log.some((r) => r.event === 'sign_out'));
  ok('sign-in page shows the logging notice; sign-in and sign-out logged');
  await page.close();

  // ---------------- email link needs a click ----------------
  page = await newPage();
  await page.goto(BASE + '?token_hash=good-hash&type=email');
  await page.waitForSelector('#finish');
  if (await db(page, 'DB.access_log.length')) throw new Error('opening the link must not sign in');
  await page.click('#finish');
  await page.waitForSelector('.mcol');
  if (new URL(page.url()).search) throw new Error('token_hash should be removed from the address');
  ok('email link: signs in only after "Finish signing in" is clicked');
  await page.close();

  // ---------------- phone width ----------------
  page = await newPage({ viewport: { width: 390, height: 800 } });
  await page.goto(BASE + '#/');
  await page.waitForSelector('.mcol');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  if (overflow) throw new Error('horizontal scroll at phone width');
  ok('phone width: no horizontal scrolling');
  await shot(page, 'phone');

  if (errors.length) throw new Error('Browser errors:\n' + errors.join('\n'));
  console.log(`\nALL ${step} TO-DO SMOKE STEPS PASSED`);
} catch (e) {
  console.error('\nFAILED at step', step + 1, '\n', e.message, '\n', errors.join('\n'));
  if (page && !page.isClosed()) await shot(page, 'failure');
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
