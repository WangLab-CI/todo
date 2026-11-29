// Lab To-do (wanglab-ci.github.io/todo/): per-member to-do lists recorded
// during group meetings. Same Supabase project and sign-in as the paper portal
// (wanglab-ci.github.io/paper_database/). Who may write where is enforced by
// Row Level Security (supabase/todo_schema.sql); the checks in this file only
// decide which buttons to show.
import { sb, configured, state, loadProfiles, check, fetchAll, logAccess } from './db.js';
import { esc, fail, toast, debounce } from './util.js';
import { modal, confirmDialog } from './ui.js';
import { labName, loginScreen, pendingScreen } from './auth.js';
import { PALETTE, isHex, textOn, deltaE, SIMILAR, assignDefaults, clashes } from './colors.js';

const app = document.getElementById('app');

// Access log (admins read it on the paper portal): one entry per sign-in,
// per browser-tab visit and per sign-out.
const returnedFromAuth = /access_token=|[?&]code=/.test(window.__AUTH_RETURN || '');
let loginShown = false;
function logEntry() {
  let seen = null;
  try { seen = sessionStorage.getItem('todo-access-logged'); } catch { /* storage blocked */ }
  const event = loginShown || returnedFromAuth ? 'sign_in' : seen ? null : 'visit';
  loginShown = false;
  if (!event) return;
  try { sessionStorage.setItem('todo-access-logged', '1'); } catch { /* storage blocked */ }
  logAccess(event);
}
const title = `${labName.replace(/ ?(paper )?portal$/i, '') || 'Lab'} To-do`;
document.title = title;
document.getElementById('lab-name').textContent = title;

// ---------------------------------------------------------------------
// State
// Lists belong to PEOPLE on the roster (todo_people, keyed by person id
// "pid"), who may not have signed in yet. Who added or ticked an item is a
// user account id ("uid", profiles.id).
// ---------------------------------------------------------------------
const localDay = (d = new Date()) => d.toLocaleDateString('en-CA');   // YYYY-MM-DD in local time
const T = {
  loaded: false,
  items: [],
  people: [],           // todo_people rows
  byId: new Map(),      // pid -> person
  colors: new Map(),    // pid -> colour shown (saved or default)
  editors: [],          // { page_person, editor }
  allow: new Map(),     // email -> role (admins only)
  meetingDate: sessionGet('todo-meeting') || localDay(),
};
let current = null;     // { view, id, params }

function sessionGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function sessionSet(k, v) { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } }

const me = () => state.user.id;
const isAdmin = () => state.profile?.role === 'admin';
const person = (pid) => T.byId.get(pid);
const profileOf = (p) => (p?.user_id ? state.profiles.get(p.user_id) : null);
const myPid = () => T.people.find((p) => p.user_id === me())?.id;
const SHARED_NAMES = { pi: 'PI list', lab: 'Lab list' };
// Message shown at the top of a shared list. Admins can change it (Edit on People & access);
// these are used until they do.
const DEFAULT_MESSAGES = {
  pi: 'Let me know what you need from me, by which time, and I will get it done. -Guiping',
  lab: 'Spotted something the lab needs? Add it here. Got five minutes? Tick one off. '
    + 'Every small job you take on makes the lab a better place to do great science. Thank you for looking after each other! 🧪',
};
const listMessage = (p) => (p.description && p.description.trim()) || DEFAULT_MESSAGES[p.kind] || '';
const LIST_RULES = {
  pi: 'Everyone can add · only people an admin designated can tick · whoever added an item can abandon it',
  lab: 'Everyone can add and tick; names are recorded',
};
const personName = (pid) => {
  const p = person(pid);
  if (!p) return 'removed person';
  if (p.kind && p.kind !== 'person') return p.name || SHARED_NAMES[p.kind];
  return p.name || profileOf(p)?.full_name || (p.email || '').split('@')[0];
};
const userName = (uid) => {
  const p = T.people.find((x) => x.user_id === uid);
  if (p) return personName(p.id);
  const pr = state.profiles.get(uid);
  return pr ? pr.full_name || pr.email.split('@')[0] : 'former member';
};
const first = (name) => name.split(/\s+/)[0];
const joined = (p) => !!p.user_id;
const left = (p) => joined(p) && profileOf(p)?.role === 'pending';   // removed from the allowlist
const isMine = (pid) => !!pid && person(pid)?.user_id === me();
const rank = (p) => (profileOf(p)?.role === 'admin' ? 0 : 1);
// people shown as columns: active, and not people who have since lost access
const kindOf = (pid) => person(pid)?.kind || 'person';
const isShared = (pid) => kindOf(pid) !== 'person';
const people = () => T.people.filter((p) => (p.kind || 'person') === 'person' && p.active && !left(p))
  .sort((a, b) => rank(a) - rank(b) || personName(a.id).localeCompare(personName(b.id)));
// the shared PI list and Lab list (PI list first)
const sharedLists = () => T.people.filter((p) => p.kind && p.kind !== 'person' && p.active)
  .sort((a, b) => (a.kind === 'pi' ? 0 : 1) - (b.kind === 'pi' ? 0 : 1));
const allLists = () => [...sharedLists(), ...people()];

const designated = (pid) => T.editors.some((e) => e.page_person === pid && e.editor === me());
// can add to the list (shared lists: every member)
const canEdit = (pid) => isAdmin() || isMine(pid) || designated(pid) || (isShared(pid) && !person(pid)?.private);
// can tick the item complete (PI list: admins and people an admin designated)
const canComplete = (it) => !it.abandoned
  && (kindOf(it.person_id) === 'pi' ? isAdmin() || designated(it.person_id) : canEdit(it.person_id));
// can change the item's text, due date, meeting or list (shared lists: whoever added it)
const canChange = (it) => (isShared(it.person_id) ? isAdmin() || it.created_by === me() : canEdit(it.person_id));
const canAbandon = (it) => kindOf(it.person_id) === 'pi' && (isAdmin() || it.created_by === me());
const canDelete = (it) => isAdmin() || (canEdit(it.person_id) && it.created_by === me() && kindOf(it.person_id) !== 'pi');
const canColour = (pid) => isAdmin() || isMine(pid);

const colorOf = (pid) => T.colors.get(pid) || '#888888';
const mc = (pid) => { const c = colorOf(pid); return `--mc:${c};--mc-fg:${textOn(c)}`; };
const chip = (pid) => `<span class="pchip" style="${mc(pid)}">${person(pid)?.private ? '🔒 ' : ''}${esc(personName(pid))}</span>`;
const LOCK_TITLE = 'Private list: only this person, admins and members given edit access can see it';
const lockBadge = (pid) => (person(pid)?.private ? `<span class="ro lock" title="${LOCK_TITLE}">🔒 private</span>` : '');
const viewersText = (pid) => {
  const eds = T.editors.filter((e) => e.page_person === pid).map((e) => userName(e.editor));
  const who = person(pid)?.user_id ? first(personName(pid)) : null;
  return ['admins', who, ...eds].filter(Boolean).join(', ');
};

// ---------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------
function fmtDay(d) {
  if (!d) return '';
  const dt = new Date(`${String(d).slice(0, 10)}T00:00:00`);
  const sameYear = dt.getFullYear() === new Date().getFullYear();
  return dt.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}
const fmtWhen = (ts) => (ts ? fmtDay(localDay(new Date(ts))) : '');
const linkify = (s) => esc(s).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
const openSort = (a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999') || a.created_at.localeCompare(b.created_at);
const closedAt = (i) => i.done_at || i.abandoned_at || '';
const doneSort = (a, b) => closedAt(b).localeCompare(closedAt(a));
const isOpen = (i) => !i.done && !i.abandoned;
const DAY = 86400e3;

// ---------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------
async function loadData() {
  const [items, ppl, eds, allow] = await Promise.all([
    fetchAll('todo_items', '*', (q) => q.order('created_at')),
    sb.from('todo_people').select('*').then(check),
    sb.from('todo_editors').select('page_person,editor').then(check),
    isAdmin() ? sb.from('allowlist').select('email,role').then(check) : Promise.resolve([]),
  ]);
  T.items = items;
  T.people = ppl;
  T.byId = new Map(ppl.map((p) => [p.id, p]));
  T.editors = eds;
  T.allow = new Map(allow.map((a) => [a.email, a.role]));
  recomputeColors();
  T.loaded = true;
}

function recomputeColors() {
  const saved = new Map(T.people.filter((p) => isHex(p.color)).map((p) => [p.id, p.color]));
  const defaults = assignDefaults(allLists().map((p) => p.id), saved);
  T.colors = new Map(T.people.map((p) => [p.id, saved.get(p.id) || defaults.get(p.id) || '#888888']));
}

// Save the default colour for me (and, for an admin, everyone shown) so colours stay put.
async function ensureColours() {
  const missing = allLists().filter((p) => !p.color && (isMine(p.id) || isAdmin()));
  for (const p of missing) {
    const { error } = await sb.from('todo_people').update({ color: T.colors.get(p.id) }).eq('id', p.id);
    if (error) { console.warn('Could not save default colour', error); return; }
    p.color = T.colors.get(p.id);
  }
}

async function updatePerson(pid, patch) {
  const row = check(await sb.from('todo_people').update(patch).eq('id', pid).select().single());
  Object.assign(person(pid), row);
  recomputeColors();
  paintUser();
  return row;
}
const saveColour = (pid, color) => updatePerson(pid, { color: color.toLowerCase() });

async function addItem(row) {
  const saved = check(await sb.from('todo_items').insert(row).select().single());
  T.items.push(saved);
  return saved;
}

async function updateItem(id, patch) {
  const it = T.items.find((x) => x.id === id);
  const row = check(await sb.from('todo_items').update(patch).eq('id', id).select().single());
  Object.assign(it, row);
  return it;
}

async function toggle(id, done) {
  const it = T.items.find((x) => x.id === id);
  if (!it) return;
  const prev = { ...it };
  Object.assign(it, { done, done_at: done ? new Date().toISOString() : null, done_by: done ? me() : null });
  rerender();
  try { await updateItem(id, { done }); }
  catch (e) {
    Object.assign(it, prev);
    fail(/expected 1 row|0 rows|PGRST116/i.test(e.message) ? 'You do not have write access to this list' : e, 'Not saved');
  }
  rerender();
}

async function setAbandoned(id, abandoned) {
  const it = T.items.find((x) => x.id === id);
  if (!it) return;
  if (abandoned && !(await confirmDialog(`Abandon “${it.title}”? It stays on the PI list, marked as abandoned by you. You can restore it later.`))) return;
  try { await updateItem(id, { abandoned }); toast(abandoned ? 'Abandoned' : 'Restored', 'ok'); }
  catch (e) { fail(e, 'Not saved'); }
  rerender();
}

// ---------------------------------------------------------------------
// Shared pieces of UI
// ---------------------------------------------------------------------
function itemHtml(it, { full = false, showOwner = false } = {}) {
  const tickable = canComplete(it);
  const shared = isShared(it.person_id);
  const nm = (uid) => esc(shared ? userName(uid) : first(userName(uid)));   // full names on shared lists
  const overdue = isOpen(it) && it.due_date && it.due_date < localDay();
  const why = it.abandoned ? 'Abandoned items cannot be ticked'
    : kindOf(it.person_id) === 'pi' ? 'Only people an admin designated can tick items on the PI list' : 'Read only: not your list';
  const meta = [];
  if (showOwner) meta.push(chip(it.person_id));
  if (it.due_date) meta.push(`<span class="due">due ${fmtDay(it.due_date)}</span>`);
  if (full || showOwner) meta.push(`meeting ${fmtDay(it.meeting_date)}`);
  else if (it.meeting_date !== T.meetingDate) meta.push(`from ${fmtDay(it.meeting_date)}`);
  const ownerUid = person(it.person_id)?.user_id;
  if (it.created_by && it.created_by !== ownerUid) meta.push(`added by ${nm(it.created_by)}`);
  if (it.done) meta.push(`✓ ${fmtWhen(it.done_at)}${it.done_by && it.done_by !== ownerUid ? ` by ${nm(it.done_by)}` : ''}`);
  if (it.abandoned) meta.push(`<span class="abandoned-tag">abandoned ${fmtWhen(it.abandoned_at)}${it.abandoned_by ? ` by ${nm(it.abandoned_by)}` : ''}</span>`);
  const actions = [
    canAbandon(it) && !it.done && !it.abandoned ? `<button class="ghost small icon" data-abandon="${it.id}" title="Abandon: keep it on the list, marked as abandoned">Abandon</button>` : '',
    canAbandon(it) && it.abandoned ? `<button class="ghost small icon" data-unabandon="${it.id}" title="Put it back on the open list">Restore</button>` : '',
    canChange(it) ? `<button class="ghost small icon" data-edit="${it.id}" title="Edit" aria-label="Edit">✎</button>` : '',
  ].join('');
  return `<li class="item${it.done ? ' done' : ''}${it.abandoned ? ' abandoned' : ''}${overdue ? ' overdue' : ''}" data-id="${it.id}" style="${mc(it.person_id)}">
    <input type="checkbox" data-check="${it.id}" ${it.done ? 'checked' : ''} ${tickable ? '' : 'disabled'}
      aria-label="Mark “${esc(it.title)}” as ${it.done ? 'not done' : 'done'}" title="${tickable ? '' : why}">
    <div class="ibody">
      <div class="ttl">${linkify(it.title)}</div>
      ${it.details ? `<div class="details${full ? '' : ' clamp2'}">${linkify(it.details)}</div>` : ''}
      ${meta.length ? `<div class="meta">${meta.join(' · ')}</div>` : ''}
    </div>
    ${actions}
  </li>`;
}

function addFormHtml(owner, { full = false } = {}) {
  if (!canEdit(owner)) return '';
  const ph = isShared(owner) ? `Add to the ${personName(owner)}…` : `Add a to-do for ${isMine(owner) ? 'yourself' : first(personName(owner))}…`;
  return `<form class="add${full ? ' full' : ''}" data-add="${owner}">
    <input name="title" required maxlength="500" autocomplete="off" data-keep="add-${owner}" placeholder="${esc(ph)}">
    ${full ? `<textarea name="details" rows="2" data-keep="details-${owner}" placeholder="Details (optional)"></textarea>` : ''}
    <div class="row">
      <label class="due-in" title="Due date (optional)">due <input type="date" name="due" data-keep="due-${owner}"></label>
      <button class="primary small">Add</button>
    </div>
  </form>`;
}

// One delegated handler per render for check boxes, edit buttons and add forms.
function bindItems(root) {
  root.onchange = (e) => {
    const cb = e.target.closest('[data-check]');
    if (cb) toggle(cb.dataset.check, cb.checked);
  };
  root.onclick = (e) => {
    const b = e.target.closest('[data-edit]');
    if (b) return editDialog(b.dataset.edit);
    const a = e.target.closest('[data-abandon]');
    if (a) return setAbandoned(a.dataset.abandon, true);
    const r = e.target.closest('[data-unabandon]');
    if (r) setAbandoned(r.dataset.unabandon, false);
  };
  root.querySelectorAll('form[data-add]').forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault();
    const title = f.elements.title.value.trim();
    if (!title) return;
    const btn = f.querySelector('button');
    btn.disabled = true;
    try {
      await addItem({ person_id: f.dataset.add, title, details: f.details?.value.trim() || '', due_date: f.due.value || null, meeting_date: T.meetingDate });
      f.reset();
      rerender({ focus: `add-${f.dataset.add}` });
    } catch (err) { fail(err, 'Not added'); }
    btn.disabled = false;
  }));
}

function meetingDateHtml() {
  const isToday = T.meetingDate === localDay();
  return `<label class="mdate${isToday ? '' : ' past'}" title="New items are recorded under this meeting date">
      Meeting <input type="date" id="mdate" value="${T.meetingDate}" max="${localDay()}">
      ${isToday ? '' : '<button type="button" class="ghost small" id="mdate-today">today</button>'}
    </label>`;
}
function bindMeetingDate(root) {
  const inp = root.querySelector('#mdate');
  if (!inp) return;
  inp.onchange = () => { T.meetingDate = inp.value || localDay(); sessionSet('todo-meeting', T.meetingDate); rerender(); };
  const t = root.querySelector('#mdate-today');
  if (t) t.onclick = () => { T.meetingDate = localDay(); sessionSet('todo-meeting', T.meetingDate); rerender(); };
}

// ---------------------------------------------------------------------
// Board: every member side by side (the view used during meetings)
// ---------------------------------------------------------------------
function boardView(root, { params }) {
  const show = ['open', 'recent', 'all'].includes(params.show) ? params.show : 'recent';
  const cutoff = Date.now() - 7 * DAY;
  const col = (p) => {
    const mine = T.items.filter((i) => i.person_id === p.id);
    const open = mine.filter(isOpen).sort(openSort);
    const done = mine.filter((i) => !isOpen(i)).sort(doneSort);
    const nAband = done.filter((i) => i.abandoned).length;
    const shownDone = show === 'all' ? done : show === 'recent' ? done.filter((i) => new Date(closedAt(i)).getTime() >= cutoff) : [];
    const ro = !canEdit(p.id);
    const rule = LIST_RULES[p.kind] || '';
    return `<section class="mcol${rule ? ' shared' : ''}" style="${mc(p.id)}">
      <header>
        <a class="mname" href="#/m/${p.id}">${esc(personName(p.id))}</a>
        ${isMine(p.id) ? '<span class="you">you</span>' : ''}
        ${joined(p) || rule ? '' : '<span class="ro" title="Added by an admin; the list becomes theirs when they first sign in with this email">not signed in yet</span>'}
        ${lockBadge(p.id)}
        <span class="count">${open.length} open${done.length - nAband ? ` · ${done.length - nAband} done` : ''}${nAband ? ` · ${nAband} abandoned` : ''}</span>
        ${ro ? '<span class="ro" title="You can read but not edit this list">read only</span>' : ''}
        ${rule ? `<span class="info" title="${esc(rule)}" aria-label="${esc(rule)}">ⓘ</span>
          <div class="rule small">${esc(listMessage(p))}</div>` : ''}
      </header>
      ${addFormHtml(p.id)}
      <ul class="items">${open.map((i) => itemHtml(i)).join('') || '<li class="empty muted small">Nothing open.</li>'}</ul>
      ${shownDone.length ? `<ul class="items done-list">${shownDone.map((i) => itemHtml(i)).join('')}</ul>` : ''}
    </section>`;
  };
  root.innerHTML = `
    <div class="page-head">
      <h1>To-do board</h1>
      <div class="row wrap">
        ${meetingDateHtml()}
        <select id="show" aria-label="Completed items">
          <option value="open" ${show === 'open' ? 'selected' : ''}>Open items only</option>
          <option value="recent" ${show === 'recent' ? 'selected' : ''}>+ done in the last 7 days</option>
          <option value="all" ${show === 'all' ? 'selected' : ''}>+ all done items</option>
        </select>
      </div>
    </div>
    ${T.meetingDate !== localDay() ? `<p class="notice small">New items will be recorded under the meeting of <b>${fmtDay(T.meetingDate)}</b>, not today.</p>` : ''}
    ${sharedLists().some((p) => !(isAdmin() && p.private)) ? `<h2 class="board-sub">Shared lists</h2>
      <div class="cols">${sharedLists().filter((p) => !(isAdmin() && p.private)).map(col).join('')}</div>
      <h2 class="board-sub">People</h2>` : ''}
    <div class="cols">${(isAdmin() ? people().filter((p) => !p.private) : people()).map(col).join('')}</div>
    ${isAdmin() && allLists().some((p) => p.private) ? `<section class="private-section">
      <h2>🔒 Private lists</h2>
      <p class="muted small">Hidden from other members. Only the person, admins and members given edit access can see these lists.
        Change this on <a href="#/settings">People &amp; access</a>.</p>
      <div class="cols">${allLists().filter((p) => p.private).map(col).join('')}</div>
    </section>` : ''}
    ${isAdmin() ? '<p class="muted small"><a href="#/settings">+ Add a person</a> (for example, someone joining the lab who has not signed in yet).</p>' : ''}`;
  root.querySelector('#show').onchange = (e) => { location.hash = `#/?show=${e.target.value}`; };
  bindMeetingDate(root);
  bindItems(root);
}

// ---------------------------------------------------------------------
// One member's page
// ---------------------------------------------------------------------
function memberView(root, { id, params }) {
  const p = person(id);
  if (!p) { root.innerHTML = '<div class="card"><h3>Person not found</h3><a href="#/">Back to the board</a></div>'; return; }
  const mine = T.items.filter((i) => i.person_id === id);
  const meetings = [...new Set(mine.map((i) => i.meeting_date))].sort().reverse();
  const m = meetings.includes(params.meeting) ? params.meeting : '';
  const list = m ? mine.filter((i) => i.meeting_date === m) : mine;
  const open = list.filter(isOpen).sort(openSort);
  const done = list.filter((i) => !isOpen(i)).sort(doneSort);
  const nAband = done.filter((i) => i.abandoned).length;
  const delegates = T.editors.filter((e) => e.page_person === id).map((e) => e.editor);
  const delegatesText = delegates.length ? delegates.map((d) => esc(userName(d))).join(', ') : '';
  const rules = p.kind === 'pi'
    ? `Everyone can add items. Ticking complete: admins${delegatesText ? `, ${delegatesText}` : ''}. Whoever added an item can abandon it; only admins can delete.`
    : p.kind === 'lab' ? 'Everyone can add items and tick them complete; the names of who added and who ticked are recorded.'
    : `${joined(p) ? `Can edit this list: ${esc(first(personName(id)))}, admins` : 'Not signed in yet. Until then, admins can edit this list'}${delegatesText ? `, ${delegatesText}` : ''}.`;
  root.innerHTML = `
    <div class="crumbs"><a href="#/">← Board</a></div>
    <section class="member-head" style="${mc(id)}">
      <div>
        <h1>${esc(personName(id))}${isMine(id) ? ' <span class="you">you</span>' : ''}</h1>
        ${isShared(id) ? `<p class="list-message">${esc(listMessage(p))}</p>` : ''}
        <div class="small">${rules}
          ${p.private ? `<b>🔒 Private:</b> only ${esc(viewersText(id))} can see it.` : 'Everyone in the lab can read it.'}${p.active ? '' : ' <b>Archived (not on the board).</b>'}</div>
      </div>
      ${canColour(id) ? '<button class="small" id="colour">Change colour</button>' : ''}
    </section>
    <div class="grid-member">
      <div>
        ${canEdit(id) ? `<div class="card">${meetingDateHtml()}${addFormHtml(id, { full: true })}</div>` : ''}
        <div class="card">
          <div class="row between"><h2>Open (${open.length})</h2>
            <select id="meeting" aria-label="Filter by meeting">
              <option value="">All meetings</option>
              ${meetings.map((d) => `<option value="${d}" ${d === m ? 'selected' : ''}>Meeting ${fmtDay(d)}</option>`).join('')}
            </select></div>
          <ul class="items roomy">${open.map((i) => itemHtml(i, { full: true })).join('') || '<li class="empty muted">Nothing open.</li>'}</ul>
        </div>
      </div>
      <div class="card">
        <h2>Done (${done.length - nAband})${nAband ? ` · abandoned (${nAband})` : ''}</h2>
        <ul class="items roomy done-list">${done.map((i) => itemHtml(i, { full: true })).join('') || '<li class="empty muted">Nothing completed yet.</li>'}</ul>
      </div>
    </div>`;
  root.querySelector('#meeting').onchange = (e) => { location.hash = `#/m/${id}${e.target.value ? `?meeting=${e.target.value}` : ''}`; };
  const cb = root.querySelector('#colour');
  if (cb) cb.onclick = () => colourDialog(id);
  bindMeetingDate(root);
  bindItems(root);
}

// ---------------------------------------------------------------------
// Meetings: what was recorded at each meeting, and how much is done
// ---------------------------------------------------------------------
function meetingsView(root, { params }) {
  const byDate = new Map();
  for (const i of T.items) (byDate.get(i.meeting_date) || byDate.set(i.meeting_date, []).get(i.meeting_date)).push(i);
  const dates = [...byDate.keys()].sort().reverse();
  if (!dates.length) {
    root.innerHTML = '<div class="card"><h1>Meetings</h1><p class="muted">No to-dos recorded yet. Add them on the <a href="#/">board</a> during a meeting.</p></div>';
    return;
  }
  const d = byDate.has(params.d) ? params.d : dates[0];
  const items = byDate.get(d);
  const owners = allLists().map((p) => p.id).filter((id) => items.some((i) => i.person_id === id));
  for (const i of items) if (!owners.includes(i.person_id)) owners.push(i.person_id);   // hidden / former members
  const nDone = items.filter((i) => i.done).length;
  root.innerHTML = `
    <h1>Meetings</h1>
    <div class="grid-meet">
      <nav class="card meet-list">
        <ul class="list">${dates.map((x) => {
          const it = byDate.get(x); const k = it.filter((i) => i.done).length;
          return `<li class="${x === d ? 'active' : ''}"><a href="#/meetings?d=${x}">${fmtDay(x)}</a>
            <span class="muted small">${k}/${it.length} done</span>
            <progress max="${it.length}" value="${k}"></progress></li>`;
        }).join('')}</ul>
      </nav>
      <section class="card">
        <div class="row between wrap">
          <h2>Meeting of ${fmtDay(d)} <span class="muted small">· ${nDone} of ${items.length} done</span></h2>
          <button class="small" id="copy">Copy as text</button>
        </div>
        ${owners.map((o) => {
          const list = items.filter((i) => i.person_id === o).sort((a, b) => Number(a.done) - Number(b.done) || openSort(a, b));
          return `<div class="meet-member" style="${mc(o)}"><h3>${chip(o)}</h3>
            <ul class="items roomy">${list.map((i) => itemHtml(i, { full: true })).join('')}</ul></div>`;
        }).join('')}
      </section>
    </div>`;
  root.querySelector('#copy').onclick = async () => {
    const text = [`To-dos from the meeting of ${fmtDay(d)}`, ''].concat(owners.flatMap((o) => [
      `${personName(o)}${person(o)?.private ? ' (private)' : ''}:`,
      ...items.filter((i) => i.person_id === o).map((i) => `  [${i.done ? 'x' : i.abandoned ? '-' : ' '}] ${i.title}${i.due_date ? ` (due ${fmtDay(i.due_date)})` : ''}${isShared(o) && i.created_by ? ` (added by ${userName(i.created_by)}${i.done && i.done_by ? `; done by ${userName(i.done_by)}` : ''}${i.abandoned ? '; abandoned' : ''})` : ''}`),
      '',
    ])).join('\n');
    try { await navigator.clipboard.writeText(text); toast('Copied', 'ok'); }
    catch { modal('Copy the text', `<textarea rows="14" readonly>${esc(text)}</textarea>`); }
  };
  bindItems(root);
}

// ---------------------------------------------------------------------
// People & access: roster, colours, who can edit which list
// ---------------------------------------------------------------------
function statusHtml(p) {
  if (p.kind && p.kind !== 'person') return '<span class="muted small">shared list</span>';
  if (joined(p)) return left(p) ? '<span class="muted small">no longer has access</span>' : '<span class="muted small">signed in</span>';
  if (!isAdmin()) return '<span class="muted small">not signed in yet</span>';
  const role = T.allow.get(p.email);
  return role ? '<span class="muted small">not signed in yet · can sign in</span>'
    : '<span class="small error" title="Not on the allowlist: they cannot sign in until added">not signed in yet · no access</span>';
}

function settingsView(root) {
  const ps = allLists();
  const hidden = T.people.filter((p) => !ps.includes(p)).sort((a, b) => personName(a.id).localeCompare(personName(b.id)));
  const clash = clashes(new Map(ps.map((p) => [p.id, colorOf(p.id)])));
  const clashWith = (id) => clash.filter((c) => c[0] === id || c[1] === id).map((c) => (c[0] === id ? c[1] : c[0]));
  const row = (p) => {
    const w = clashWith(p.id);
    return `<tr style="${mc(p.id)}" class="${ps.includes(p) ? '' : 'muted'}"><td><span class="swatch"></span></td>
      <td>${esc(personName(p.id))}${isMine(p.id) ? ' <span class="you">you</span>' : ''}
        <div class="muted small">${p.email ? esc(p.email) : p.kind === 'pi' ? 'everyone adds · designated people tick' : 'everyone adds and ticks'}</div>
        ${w.length ? `<div class="small error">colour similar to ${w.map((x) => esc(first(personName(x)))).join(', ')}</div>` : ''}</td>
      <td>${statusHtml(p)}${p.private ? `<div class="small" title="${LOCK_TITLE}">🔒 private</div>` : ''}</td>
      <td class="nowrap">
        ${canColour(p.id) ? `<button class="small" data-colour="${p.id}">Colour</button> <button class="small" data-edit-person="${p.id}">Edit</button>` : ''}
        ${isAdmin() ? (p.private ? `<button class="small ghost" data-public="${p.id}" title="Let all lab members see this list again">Make visible to all</button>`
          : `<button class="small ghost" data-private="${p.id}" title="${LOCK_TITLE}">Make private</button>`) : ''}
        ${isAdmin() ? (p.active ? `<button class="small ghost" data-archive="${p.id}" title="Take this column off the board for everyone (e.g. alumni); items are kept">Archive</button>`
          : `<button class="small ghost" data-restore="${p.id}">Restore</button>`) : ''}
        ${isAdmin() && !isMine(p.id) && !isShared(p.id) ? `<button class="small ghost danger" data-remove-person="${p.id}">Remove</button>` : ''}
      </td></tr>`;
  };
  root.innerHTML = `
    <h1>People &amp; access</h1>
    ${clash.length ? `<div class="card notice-card"><b>Colours that are hard to tell apart:</b>
      <ul>${clash.map(([a, b, dE]) => `<li>${chip(a)} and ${chip(b)} ${dE < 1 ? '(identical)' : '(very similar)'}</li>`).join('')}</ul>
      <span class="small muted">${isAdmin() ? 'As an admin you can change anyone’s colour below.' : 'Change yours below, or ask an admin.'}</span></div>` : ''}
    ${isAdmin() ? `<section class="card">
      <h2>Add a person</h2>
      <p class="muted small">Add someone before they join, for example a new student, so you can record their to-dos now.
        When they first sign in with this email, the list becomes theirs.</p>
      <form id="add-person" class="grid-add">
        <label>Name<input name="name" required maxlength="100" placeholder="Jane Smith"></label>
        <label>Email they will sign in with<input name="email" type="email" required placeholder="jane.smith@cruk.cam.ac.uk"></label>
        <label class="row chk"><input type="checkbox" name="allow" checked> Give them access to the portal and to-do site now (adds the email to the member allowlist)</label>
        <div class="row end"><button class="primary">Add person</button></div>
      </form>
      <p class="muted small">For GitHub sign-in, use the email set as primary on their GitHub account.</p>
    </section>` : ''}
    <div class="grid-2">
      <section class="card">
        <h2>People and colours</h2>
        <p class="muted small">Each person’s list, check boxes and name tags use their colour. Members can change their own colour and name; admins can change anyone’s.</p>
        <div class="tbl-wrap"><table class="tbl colours"><tbody>${ps.map(row).join('')}</tbody></table></div>
        ${hidden.length ? `<details class="hidden-people"><summary>Archived (${hidden.length})</summary>
          <div class="tbl-wrap"><table class="tbl colours"><tbody>${hidden.map(row).join('')}</tbody></table></div></details>` : ''}
      </section>
      <section class="card">
        <h2>Who can edit which list</h2>
        <p class="muted small">Everyone in the lab can read every list, except 🔒 private lists, which only the person, admins and members given edit access can see.
          Each member can edit their own list; admins can edit all lists. On the shared PI list, only admins and the people designated below can tick items complete.
          ${isAdmin() ? 'You can also let a member edit someone else’s list (for example, a postdoc helping a student).' : 'Only admins can grant extra edit access.'}
          Membership and admin roles are managed on the paper portal’s <a href="/paper_database/#/admin">Admin</a> page.</p>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>List</th><th>Can edit</th></tr></thead><tbody>
          ${ps.map((p) => {
            const eds = T.editors.filter((e) => e.page_person === p.id).map((e) => e.editor);
            const avail = people().filter((x) => joined(x) && x.user_id !== p.user_id && profileOf(x)?.role === 'member' && !eds.includes(x.user_id));
            if (p.kind === 'lab') return `<tr><td>${chip(p.id)}</td><td><span class="small">everyone (add and tick)</span></td></tr>`;
            return `<tr><td>${chip(p.id)}</td><td>
              <span class="small">${p.kind === 'pi' ? 'Tick complete: admins' : joined(p) ? `${esc(first(personName(p.id)))}, admins` : 'admins'}</span>
              ${eds.map((e) => `<span class="tag">${esc(userName(e))}${isAdmin() ? ` <button class="ghost small x" data-revoke="${p.id}|${e}" title="Remove edit access" aria-label="Remove edit access">×</button>` : ''}</span>`).join(' ')}
              ${isAdmin() && avail.length ? `<form class="grant row" data-page="${p.id}">
                <select name="editor" aria-label="Member to grant access"><option value="">${p.kind === 'pi' ? '+ let someone tick items…' : '+ let someone edit…'}</option>
                  ${avail.map((x) => `<option value="${x.user_id}">${esc(personName(x.id))}</option>`).join('')}</select>
                <button class="small">Grant</button></form>` : ''}
            </td></tr>`;
          }).join('')}
        </tbody></table></div>
      </section>
    </div>`;

  root.querySelectorAll('[data-colour]').forEach((b) => (b.onclick = () => colourDialog(b.dataset.colour)));
  root.querySelectorAll('[data-edit-person]').forEach((b) => (b.onclick = () => personDialog(b.dataset.editPerson)));
  root.querySelectorAll('[data-archive],[data-restore]').forEach((b) => (b.onclick = async () => {
    const pid = b.dataset.archive || b.dataset.restore;
    try { await updatePerson(pid, { active: !!b.dataset.restore }); rerender(); }
    catch (err) { fail(err, 'Not changed'); }
  }));
  root.querySelectorAll('[data-private],[data-public]').forEach((b) => (b.onclick = async () => {
    const pid = b.dataset.private || b.dataset.public;
    const makePrivate = !!b.dataset.private;
    if (makePrivate && !(await confirmDialog(`Make ${personName(pid)}’s list private? Other members will no longer see it or its items `
      + `(also not on the Meetings page). ${personName(pid)}, admins and members given edit access to it still can.`))) return;
    try { await updatePerson(pid, { private: makePrivate }); toast(makePrivate ? 'List is now private' : 'List is visible to all members', 'ok'); rerender(); }
    catch (err) { fail(err, 'Not changed'); }
  }));
  root.querySelectorAll('[data-remove-person]').forEach((b) => (b.onclick = async () => {
    const pid = b.dataset.removePerson;
    const n = T.items.filter((i) => i.person_id === pid).length;
    if (!(await confirmDialog(`Remove ${personName(pid)} from the to-do site${n ? ` and delete their ${n} to-do item${n > 1 ? 's' : ''}` : ''}? `
      + 'This cannot be undone. To keep their items, use Archive instead. Their portal access is not changed.'))) return;
    try {
      check(await sb.from('todo_people').delete().eq('id', pid));
      T.people = T.people.filter((p) => p.id !== pid);
      T.byId.delete(pid);
      T.items = T.items.filter((i) => i.person_id !== pid);
      recomputeColors(); rerender();
    } catch (err) { fail(err, 'Not removed'); }
  }));
  const addForm = root.querySelector('#add-person');
  if (addForm) addForm.onsubmit = async (e) => {
    e.preventDefault();
    const name = addForm.elements.name.value.trim();
    const email = addForm.elements.email.value.trim().toLowerCase();
    if (T.people.some((p) => p.email === email)) return fail(`${email} is already on the list${person(T.people.find((p) => p.email === email).id).active ? '' : ' (hidden)'}`, 'Not added');
    const btn = addForm.querySelector('button');
    btn.disabled = true;
    try {
      const color = PALETTE.find((c) => ![...T.colors.values()].includes(c)) || null;
      const row = check(await sb.from('todo_people').insert({ name, email, color }).select().single());
      if (addForm.elements.allow.checked && !T.allow.has(email)) {
        const { error } = await sb.from('allowlist').upsert({ email, role: 'member', added_by: me() });
        if (error) fail(error, 'Added to the to-do site, but not to the allowlist');
        else T.allow.set(email, 'member');
      }
      await loadData();   // picks up an account that already existed for this email
      toast(`${name} added${person(row.id)?.user_id ? ' and linked to their account' : ''}`, 'ok');
      addForm.reset();
      rerender();
    } catch (err) { fail(/duplicate|unique/i.test(err.message) ? `${email} is already on the list` : err, 'Not added'); }
    btn.disabled = false;
  };
  root.querySelectorAll('form.grant').forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault();
    if (!f.editor.value) return;
    try {
      check(await sb.from('todo_editors').insert({ page_person: f.dataset.page, editor: f.editor.value }));
      T.editors.push({ page_person: f.dataset.page, editor: f.editor.value });
      toast(`${userName(f.editor.value)} can now edit ${first(personName(f.dataset.page))}’s list`, 'ok');
      rerender();
    } catch (err) { fail(err, 'Not granted'); }
  }));
  root.querySelectorAll('[data-revoke]').forEach((b) => (b.onclick = async () => {
    const [page, editor] = b.dataset.revoke.split('|');
    try {
      check(await sb.from('todo_editors').delete().eq('page_person', page).eq('editor', editor));
      T.editors = T.editors.filter((x) => !(x.page_person === page && x.editor === editor));
      rerender();
    } catch (err) { fail(err, 'Not removed'); }
  }));
}

function personDialog(pid) {
  const p = person(pid);
  const emailEditable = isAdmin() && !joined(p) && !isShared(pid);
  const m = modal(`Edit ${personName(pid)}`, `
    <form id="person">
      <label>Display name<input name="name" maxlength="100" value="${esc(p.name || '')}" placeholder="${esc(profileOf(p)?.full_name || '')}"></label>
      ${isShared(pid) ? `<label>Message shown on the list<textarea name="description" rows="3" maxlength="500"
        placeholder="${esc(DEFAULT_MESSAGES[p.kind] || '')}">${esc(p.description || '')}</textarea></label>
        <p class="muted small">Leave empty to use the default shown in grey.</p>` : `<label>Email<input name="email" type="email" value="${esc(p.email || '')}" ${emailEditable ? 'required' : 'disabled'}></label>
      ${emailEditable ? '' : `<p class="muted small">${joined(p) ? 'Linked to their account, so the email cannot be changed here.' : 'Only admins can change the email.'}</p>`}`}
      <div class="row end"><button type="button" class="ghost" data-a="cancel">Cancel</button><button class="primary">Save</button></div>
    </form>`);
  const f = m.el.querySelector('#person');
  m.el.querySelector('[data-a=cancel]').onclick = m.close;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const patch = { name: f.elements.name.value.trim() || null };
    if (isShared(pid)) patch.description = f.elements.description.value.trim() || null;
    if (emailEditable) patch.email = f.elements.email.value.trim().toLowerCase();
    try { await updatePerson(pid, patch); m.close(); rerender(); }
    catch (err) {
      fail(/duplicate|unique/i.test(err.message) ? 'Another person already has that email'
        : /description/i.test(err.message) ? 'To change the message, first re-run supabase/todo_schema.sql in Supabase (adds the message column)' : err, 'Not saved');
    }
  };
}

function colourDialog(pid) {
  const cur = colorOf(pid);
  const others = people().filter((p) => p.id !== pid);
  const takenBy = (c) => others.filter((p) => colorOf(p.id) === c);
  const m = modal(`Colour for ${personName(pid)}`, `
    <div class="palette">${PALETTE.map((c) => {
      const t = takenBy(c);
      return `<button type="button" class="sw${c === cur ? ' sel' : ''}" data-c="${c}" style="--mc:${c};--mc-fg:${textOn(c)}"
        title="${c}${t.length ? ` — used by ${esc(t.map((p) => personName(p.id)).join(', '))}` : ''}" aria-label="${c}">${t.length ? esc(t.map((p) => personName(p.id)[0]).join('')) : ''}</button>`;
    }).join('')}</div>
    <label class="row">Custom colour <input type="color" id="custom" value="${cur}"> <code id="hex">${cur}</code></label>
    <div class="preview" id="preview"></div>
    <p class="small" id="warn"></p>
    <div class="row end"><button class="ghost" data-a="cancel">Cancel</button><button class="primary" data-a="save">Save</button></div>`);
  let pick = cur;
  const show = () => {
    m.el.querySelectorAll('.sw').forEach((s) => s.classList.toggle('sel', s.dataset.c === pick));
    m.el.querySelector('#custom').value = pick;
    m.el.querySelector('#hex').textContent = pick;
    m.el.querySelector('#preview').innerHTML = `<span class="pchip" style="--mc:${pick};--mc-fg:${textOn(pick)}">${esc(personName(pid))}</span>
      <input type="checkbox" checked style="accent-color:${pick}" aria-hidden="true" tabindex="-1">`;
    const near = others.map((p) => [p, deltaE(pick, colorOf(p.id))]).filter(([, d]) => d < SIMILAR).sort((a, b) => a[1] - b[1]);
    m.el.querySelector('#warn').innerHTML = near.length
      ? `<span class="error">${near[0][1] < 1 ? 'Same colour as' : 'Very similar to'} ${near.map(([p]) => esc(personName(p.id))).join(', ')}.</span> You can still save it.`
      : '';
  };
  m.el.querySelectorAll('.sw').forEach((s) => (s.onclick = () => { pick = s.dataset.c; show(); }));
  m.el.querySelector('#custom').oninput = (e) => { pick = e.target.value.toLowerCase(); show(); };
  m.el.querySelector('[data-a=cancel]').onclick = m.close;
  m.el.querySelector('[data-a=save]').onclick = async () => {
    if (!isHex(pick)) return;
    try { await saveColour(pid, pick); m.close(); toast('Colour saved', 'ok'); rerender(); }
    catch (err) { fail(err, 'Not saved'); }
  };
  show();
}

function editDialog(id) {
  const it = T.items.find((x) => x.id === id);
  if (!it) return;
  const lists = allLists().filter((p) => canEdit(p.id));
  if (!lists.some((p) => p.id === it.person_id) && person(it.person_id)) lists.unshift(person(it.person_id));
  const m = modal('Edit to-do', `
    <form id="edit">
      <label>To-do<input name="title" required maxlength="500" value="${esc(it.title)}"></label>
      <label>Details<textarea name="details" rows="3">${esc(it.details || '')}</textarea></label>
      <div class="grid-3">
        <label>Due<input type="date" name="due_date" value="${it.due_date || ''}"></label>
        <label>Meeting<input type="date" name="meeting_date" required value="${it.meeting_date}"></label>
        <label>List<select name="person_id" ${lists.length > 1 ? '' : 'disabled'}>
          ${lists.map((p) => `<option value="${p.id}" ${p.id === it.person_id ? 'selected' : ''}>${esc(personName(p.id))}</option>`).join('')}
        </select></label>
      </div>
      <label class="row"><input type="checkbox" name="done" ${it.done ? 'checked' : ''} ${canComplete(it) ? '' : 'disabled'}> Done</label>
      <p class="muted small">Recorded ${fmtWhen(it.created_at)}${it.created_by ? ` by ${esc(userName(it.created_by))}` : ''}${it.done ? ` · done ${fmtWhen(it.done_at)}${it.done_by ? ` by ${esc(userName(it.done_by))}` : ''}` : ''}</p>
      <div class="row between">
        ${canDelete(it) ? '<button type="button" class="ghost danger" data-a="delete">Delete</button>' : '<span class="muted small">Only the person who added it, or an admin, can delete it.</span>'}
        <div class="row"><button type="button" class="ghost" data-a="cancel">Cancel</button><button class="primary">Save</button></div>
      </div>
    </form>`);
  const f = m.el.querySelector('#edit');
  m.el.querySelector('[data-a=cancel]').onclick = m.close;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const patch = { title: f.elements.title.value.trim(), details: f.details.value.trim(), due_date: f.due_date.value || null,
      meeting_date: f.meeting_date.value };
    if (!f.done.disabled) patch.done = f.done.checked;
    if (!f.person_id.disabled) patch.person_id = f.person_id.value;
    try { await updateItem(id, patch); m.close(); rerender(); }
    catch (err) { fail(/expected 1 row|PGRST116/i.test(err.message) ? 'You do not have write access to that list' : err, 'Not saved'); }
  };
  const del = m.el.querySelector('[data-a=delete]');
  if (del) del.onclick = async () => {
    if (!(await confirmDialog(`Delete “${it.title}”? This cannot be undone. To keep a record, tick it as done instead.`))) return;
    try {
      check(await sb.from('todo_items').delete().eq('id', id));
      T.items = T.items.filter((x) => x.id !== id);
      m.close(); rerender();
    } catch (err) { fail(err, 'Not deleted'); }
  };
}

// ---------------------------------------------------------------------
// Router, refresh and sign-in
// ---------------------------------------------------------------------
const routes = [
  [/^\/?$/, boardView, 'board'],
  [/^\/m\/([\w-]+)$/, memberView, 'board'],
  [/^\/meetings$/, meetingsView, 'meetings'],
  [/^\/settings$/, settingsView, 'settings'],
];

function render(keep = {}) {
  if (!current) return;
  const { view, nav, id, params } = current;
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav));
  app.className = `view-todo view-${nav}`;
  view(app, { id, params });
  // restore what was being typed (a live refresh must not wipe a half-written item)
  for (const [k, v] of Object.entries(keep.values || {})) {
    const el = app.querySelector(`[data-keep="${k}"]`);
    if (el) el.value = v;
  }
  if (keep.focus) {
    const el = app.querySelector(`[data-keep="${keep.focus}"]`);
    if (el) { el.focus(); try { el.setSelectionRange?.(keep.selStart ?? el.value.length, keep.selEnd ?? el.value.length); } catch { /* date inputs */ } }
  }
}

function rerender({ focus } = {}) {
  const values = {};
  app.querySelectorAll('[data-keep]').forEach((el) => { if (el.value) values[el.dataset.keep] = el.value; });
  const a = document.activeElement;
  const keepFocus = focus || (a && app.contains(a) ? a.dataset?.keep : null);
  if (focus) delete values[focus];
  const y = window.scrollY;
  render({ values, focus: keepFocus, selStart: focus ? undefined : a?.selectionStart, selEnd: focus ? undefined : a?.selectionEnd });
  window.scrollTo(0, y);
}

async function route() {
  if (!state.profile || state.profile.role === 'pending') return;
  const hash = location.hash.replace(/^#/, '') || '/';
  const [path, query = ''] = hash.split('?');
  const params = Object.fromEntries(new URLSearchParams(query));
  const hit = routes.map(([re, view, nav]) => [path.match(re), view, nav]).find(([m]) => m);
  if (!hit) { app.innerHTML = '<div class="card"><h3>Not found</h3><a href="#/">Go to the board</a></div>'; return; }
  const [m, view, nav] = hit;
  const sameView = current && current.view === view && current.id === m[1];
  current = { view, nav, id: m[1], params };
  try {
    if (!T.loaded) {
      app.innerHTML = '<div class="loading">Loading…</div>';
      await loadData();
      await ensureColours();
      paintUser();
    }
    render();
    if (!sameView) window.scrollTo(0, 0);
  } catch (e) {
    fail(e, 'Page failed to load');
    const msg = String(e?.message || e);
    const outdated = /todo_\w+|(relation|table|column) [\w."]+ does not exist|schema cache/i.test(msg);
    app.innerHTML = outdated
      ? `<div class="card error-card"><h3>The to-do tables need setting up or updating</h3>
          <ol><li>Copy <a target="_blank" rel="noopener" href="https://github.com/WangLab-CI/todo/blob/main/supabase/todo_schema.sql">supabase/todo_schema.sql</a>.</li>
            <li>Paste it into the Supabase SQL Editor and click <b>Run query</b> (safe to re-run).</li>
            <li>Reload this page.</li></ol>
          <p class="muted small">Ask a portal admin if you don't have access to Supabase. Details: <code>${esc(msg)}</code></p></div>`
      : `<div class="card error-card"><h3>Something went wrong</h3><pre>${esc(msg)}</pre></div>`;
  }
}

let refreshing = false;
async function refresh() {
  if (!T.loaded || refreshing || document.hidden) return;
  refreshing = true;
  try { await loadData(); rerender(); } catch (e) { console.warn('refresh failed', e); }
  refreshing = false;
}
const liveRefresh = debounce(refresh, 400);

let live = false;
function subscribeLive() {
  if (live) return;
  live = true;
  if (typeof sb.channel === 'function') {
    try {
      sb.channel('todo-live')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'todo_items' }, liveRefresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'todo_people' }, liveRefresh)
        .subscribe();
    } catch (e) { console.warn('Live updates unavailable', e); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) liveRefresh(); });
  setInterval(refresh, 60e3);   // fallback if Realtime is not enabled
}

function paintUser() {
  const pid = myPid();
  document.getElementById('user-name').innerHTML = pid
    ? `<a href="#/m/${pid}" class="pchip" style="${mc(pid)}">${esc(personName(pid))}</a>`
    : `<span class="muted">${esc(state.profile.full_name || state.profile.email)}</span>`;
}

async function onSession(session) {
  if (!session) {
    state.user = state.profile = null;
    T.loaded = false;
    loginShown = true;
    return loginScreen(app, { title, icon: '✅', tagline: 'Group to-do lists from our meetings. Members only.' });
  }
  if (state.user?.id === session.user.id && state.profile) return;
  state.user = session.user;
  const { data, error } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
  if (error) return fail(error, 'Profile');
  if (!data) return loginScreen(app, { title, icon: '✅', msg: 'Your profile was not created. Has supabase/schema.sql been run?' });
  state.profile = data;
  logEntry();
  if (data.role === 'pending') return pendingScreen(app);
  await loadProfiles();
  document.getElementById('topbar').hidden = false;
  if (/access_token|code=|token_hash=/.test(location.href)) history.replaceState(null, '', location.pathname + '#/');
  subscribeLive();
  route();
}

if (!configured) {
  app.innerHTML = `<div class="login card"><h2>Not configured</h2>
    <p>Set <code>SUPABASE_URL</code> and <code>SUPABASE_ANON_KEY</code> in <code>site/js/config.js</code> (same values as the paper portal). See README.</p></div>`;
} else {
  document.getElementById('btn-signout').onclick = async () => {
    await logAccess('sign_out');
    try { sessionStorage.removeItem('todo-access-logged'); } catch { /* storage blocked */ }
    await sb.auth.signOut();
    toast('Signed out');
  };
  sb.auth.onAuthStateChange((_evt, session) => { setTimeout(() => onSession(session), 0); });
  window.addEventListener('hashchange', route);
}
