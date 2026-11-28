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
// ---------------------------------------------------------------------
const localDay = (d = new Date()) => d.toLocaleDateString('en-CA');   // YYYY-MM-DD in local time
const T = {
  loaded: false,
  items: [],
  saved: new Map(),     // user_id -> saved colour
  colors: new Map(),    // user_id -> colour shown (saved or default)
  editors: [],          // { page_user, editor }
  meetingDate: sessionGet('todo-meeting') || localDay(),
};
let current = null;     // { view, id, params }

function sessionGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function sessionSet(k, v) { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } }

const me = () => state.user.id;
const isAdmin = () => state.profile?.role === 'admin';
const people = () => [...state.profiles.values()]
  .filter((p) => p.role !== 'pending')
  .sort((a, b) => (a.role === 'admin' ? 0 : 1) - (b.role === 'admin' ? 0 : 1) || nameOf(a.id).localeCompare(nameOf(b.id)));
const nameOf = (id) => { const p = state.profiles.get(id); return p ? p.full_name || p.email.split('@')[0] : 'former member'; };
const firstName = (id) => nameOf(id).split(/\s+/)[0];

const canEdit = (owner) => isAdmin() || owner === me() || T.editors.some((e) => e.page_user === owner && e.editor === me());
const canDelete = (it) => isAdmin() || (canEdit(it.owner_id) && it.created_by === me());
const canColour = (uid) => isAdmin() || uid === me();

const colorOf = (id) => T.colors.get(id) || '#888888';
const mc = (id) => { const c = colorOf(id); return `--mc:${c};--mc-fg:${textOn(c)}`; };
const chip = (id) => `<span class="pchip" style="${mc(id)}">${esc(nameOf(id))}</span>`;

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
const doneSort = (a, b) => (b.done_at || '').localeCompare(a.done_at || '');
const DAY = 86400e3;

// ---------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------
async function loadData() {
  const [items, cols, eds] = await Promise.all([
    fetchAll('todo_items', '*', (q) => q.order('created_at')),
    sb.from('todo_members').select('user_id,color').then(check),
    sb.from('todo_editors').select('page_user,editor').then(check),
  ]);
  T.items = items;
  T.saved = new Map(cols.filter((c) => isHex(c.color)).map((c) => [c.user_id, c.color]));
  T.editors = eds;
  recomputeColors();
  T.loaded = true;
}

function recomputeColors() {
  const ids = people().map((p) => p.id);
  const defaults = assignDefaults(ids, T.saved);
  T.colors = new Map(ids.map((id) => [id, T.saved.get(id) || defaults.get(id)]));
  for (const [id, c] of T.saved) if (!T.colors.has(id)) T.colors.set(id, c);   // former members
}

// Save the default colour for me (and, for an admin, everyone) so colours stay put.
async function ensureColours() {
  const missing = people().map((p) => p.id).filter((id) => !T.saved.has(id) && (id === me() || isAdmin()));
  if (!missing.length) return;
  const rows = missing.map((id) => ({ user_id: id, color: T.colors.get(id) }));
  const { error } = await sb.from('todo_members').upsert(rows, { onConflict: 'user_id', ignoreDuplicates: true });
  if (error) return console.warn('Could not save default colours', error);
  rows.forEach((r) => T.saved.set(r.user_id, r.color));
}

async function saveColour(uid, color) {
  check(await sb.from('todo_members').upsert({ user_id: uid, color: color.toLowerCase() }, { onConflict: 'user_id' }));
  T.saved.set(uid, color.toLowerCase());
  recomputeColors();
  paintUser();
}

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

// ---------------------------------------------------------------------
// Shared pieces of UI
// ---------------------------------------------------------------------
function itemHtml(it, { full = false, showOwner = false } = {}) {
  const editable = canEdit(it.owner_id);
  const overdue = !it.done && it.due_date && it.due_date < localDay();
  const meta = [];
  if (showOwner) meta.push(chip(it.owner_id));
  if (it.due_date) meta.push(`<span class="due">due ${fmtDay(it.due_date)}</span>`);
  if (full || showOwner) meta.push(`meeting ${fmtDay(it.meeting_date)}`);
  else if (it.meeting_date !== T.meetingDate) meta.push(`from ${fmtDay(it.meeting_date)}`);
  if (it.created_by && it.created_by !== it.owner_id) meta.push(`added by ${esc(firstName(it.created_by))}`);
  if (it.done) meta.push(`✓ ${fmtWhen(it.done_at)}${it.done_by && it.done_by !== it.owner_id ? ` by ${esc(firstName(it.done_by))}` : ''}`);
  return `<li class="item${it.done ? ' done' : ''}${overdue ? ' overdue' : ''}" data-id="${it.id}" style="${mc(it.owner_id)}">
    <input type="checkbox" data-check="${it.id}" ${it.done ? 'checked' : ''} ${editable ? '' : 'disabled'}
      aria-label="Mark “${esc(it.title)}” as ${it.done ? 'not done' : 'done'}" title="${editable ? '' : 'Read only: not your list'}">
    <div class="ibody">
      <div class="ttl">${linkify(it.title)}</div>
      ${it.details ? `<div class="details${full ? '' : ' clamp2'}">${linkify(it.details)}</div>` : ''}
      ${meta.length ? `<div class="meta">${meta.join(' · ')}</div>` : ''}
    </div>
    ${editable ? `<button class="ghost small icon" data-edit="${it.id}" title="Edit" aria-label="Edit">✎</button>` : ''}
  </li>`;
}

function addFormHtml(owner, { full = false } = {}) {
  if (!canEdit(owner)) return '';
  const who = owner === me() ? 'yourself' : firstName(owner);
  return `<form class="add${full ? ' full' : ''}" data-add="${owner}">
    <input name="title" required maxlength="500" autocomplete="off" data-keep="add-${owner}" placeholder="Add a to-do for ${esc(who)}…">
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
    if (b) editDialog(b.dataset.edit);
  };
  root.querySelectorAll('form[data-add]').forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault();
    const title = f.elements.title.value.trim();
    if (!title) return;
    const btn = f.querySelector('button');
    btn.disabled = true;
    try {
      await addItem({ owner_id: f.dataset.add, title, details: f.details?.value.trim() || '', due_date: f.due.value || null, meeting_date: T.meetingDate });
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
    const mine = T.items.filter((i) => i.owner_id === p.id);
    const open = mine.filter((i) => !i.done).sort(openSort);
    const done = mine.filter((i) => i.done).sort(doneSort);
    const shownDone = show === 'all' ? done : show === 'recent' ? done.filter((i) => new Date(i.done_at).getTime() >= cutoff) : [];
    const ro = !canEdit(p.id);
    return `<section class="mcol" style="${mc(p.id)}">
      <header>
        <a class="mname" href="#/m/${p.id}">${esc(nameOf(p.id))}</a>
        ${p.id === me() ? '<span class="you">you</span>' : ''}
        <span class="count">${open.length} open${done.length ? ` · ${done.length} done` : ''}</span>
        ${ro ? '<span class="ro" title="You can read but not edit this list">read only</span>' : ''}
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
    <div class="cols">${people().map(col).join('')}</div>`;
  root.querySelector('#show').onchange = (e) => { location.hash = `#/?show=${e.target.value}`; };
  bindMeetingDate(root);
  bindItems(root);
}

// ---------------------------------------------------------------------
// One member's page
// ---------------------------------------------------------------------
function memberView(root, { id, params }) {
  const p = state.profiles.get(id);
  if (!p) { root.innerHTML = '<div class="card"><h3>Member not found</h3><a href="#/">Back to the board</a></div>'; return; }
  const mine = T.items.filter((i) => i.owner_id === id);
  const meetings = [...new Set(mine.map((i) => i.meeting_date))].sort().reverse();
  const m = meetings.includes(params.meeting) ? params.meeting : '';
  const list = m ? mine.filter((i) => i.meeting_date === m) : mine;
  const open = list.filter((i) => !i.done).sort(openSort);
  const done = list.filter((i) => i.done).sort(doneSort);
  const delegates = T.editors.filter((e) => e.page_user === id).map((e) => e.editor);
  root.innerHTML = `
    <div class="crumbs"><a href="#/">← Board</a></div>
    <section class="member-head" style="${mc(id)}">
      <div>
        <h1>${esc(nameOf(id))}${id === me() ? ' <span class="you">you</span>' : ''}</h1>
        <div class="small">Can edit this list: ${esc(firstName(id))}, admins${delegates.length ? `, ${delegates.map((d) => esc(nameOf(d))).join(', ')}` : ''}.
          Everyone in the lab can read it.</div>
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
        <h2>Done (${done.length})</h2>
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
  const owners = people().map((p) => p.id).filter((id) => items.some((i) => i.owner_id === id));
  for (const i of items) if (!owners.includes(i.owner_id)) owners.push(i.owner_id);   // former members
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
          const list = items.filter((i) => i.owner_id === o).sort((a, b) => Number(a.done) - Number(b.done) || openSort(a, b));
          return `<div class="meet-member" style="${mc(o)}"><h3>${chip(o)}</h3>
            <ul class="items roomy">${list.map((i) => itemHtml(i, { full: true })).join('')}</ul></div>`;
        }).join('')}
      </section>
    </div>`;
  root.querySelector('#copy').onclick = async () => {
    const text = [`To-dos from the meeting of ${fmtDay(d)}`, ''].concat(owners.flatMap((o) => [
      `${nameOf(o)}:`,
      ...items.filter((i) => i.owner_id === o).map((i) => `  [${i.done ? 'x' : ' '}] ${i.title}${i.due_date ? ` (due ${fmtDay(i.due_date)})` : ''}`),
      '',
    ])).join('\n');
    try { await navigator.clipboard.writeText(text); toast('Copied', 'ok'); }
    catch { modal('Copy the text', `<textarea rows="14" readonly>${esc(text)}</textarea>`); }
  };
  bindItems(root);
}

// ---------------------------------------------------------------------
// Colours & access
// ---------------------------------------------------------------------
function settingsView(root) {
  const ps = people();
  const clash = clashes(new Map(ps.map((p) => [p.id, colorOf(p.id)])));
  const clashWith = (id) => clash.filter((c) => c[0] === id || c[1] === id).map((c) => (c[0] === id ? c[1] : c[0]));
  root.innerHTML = `
    <h1>Colours &amp; access</h1>
    ${clash.length ? `<div class="card notice-card"><b>Colours that are hard to tell apart:</b>
      <ul>${clash.map(([a, b, dE]) => `<li>${chip(a)} and ${chip(b)} ${dE < 1 ? '(identical)' : '(very similar)'}</li>`).join('')}</ul>
      <span class="small muted">${isAdmin() ? 'As an admin you can change anyone’s colour below.' : 'Change yours below, or ask an admin.'}</span></div>` : ''}
    <div class="grid-2">
      <section class="card">
        <h2>Colours</h2>
        <p class="muted small">Each member’s list, check boxes and name tags use their colour. Members can change their own; admins can change anyone’s.</p>
        <table class="tbl colours"><tbody>${ps.map((p) => {
          const w = clashWith(p.id);
          return `<tr style="${mc(p.id)}"><td><span class="swatch"></span></td>
            <td>${esc(nameOf(p.id))}${p.id === me() ? ' <span class="you">you</span>' : ''}
              ${w.length ? `<div class="small error">similar to ${w.map((x) => esc(firstName(x))).join(', ')}</div>` : ''}</td>
            <td><code>${colorOf(p.id)}</code>${T.saved.has(p.id) ? '' : ' <span class="muted small">(default)</span>'}</td>
            <td>${canColour(p.id) ? `<button class="small" data-colour="${p.id}">Change</button>` : ''}</td></tr>`;
        }).join('')}</tbody></table>
      </section>
      <section class="card">
        <h2>Who can edit which list</h2>
        <p class="muted small">Everyone in the lab can read every list. Each member can edit their own list; admins can edit all lists.
          ${isAdmin() ? 'You can also let a member edit someone else’s list (for example, a postdoc helping a student).' : 'Only admins can grant extra edit access.'}
          Lab membership itself is managed on the paper portal’s <a href="/paper_database/#/admin">Admin</a> page.</p>
        <table class="tbl"><thead><tr><th>List</th><th>Can edit</th></tr></thead><tbody>
          ${ps.map((p) => {
            const eds = T.editors.filter((e) => e.page_user === p.id).map((e) => e.editor);
            const avail = ps.filter((x) => x.id !== p.id && x.role !== 'admin' && !eds.includes(x.id));
            return `<tr><td>${chip(p.id)}</td><td>
              <span class="small">${esc(firstName(p.id))}, admins</span>
              ${eds.map((e) => `<span class="tag">${esc(nameOf(e))}${isAdmin() ? ` <button class="ghost small x" data-revoke="${p.id}|${e}" title="Remove edit access" aria-label="Remove edit access">×</button>` : ''}</span>`).join(' ')}
              ${isAdmin() && avail.length ? `<form class="grant row" data-page="${p.id}">
                <select name="editor" aria-label="Member to grant edit access"><option value="">+ let someone edit…</option>
                  ${avail.map((x) => `<option value="${x.id}">${esc(nameOf(x.id))}</option>`).join('')}</select>
                <button class="small">Grant</button></form>` : ''}
            </td></tr>`;
          }).join('')}
        </tbody></table>
      </section>
    </div>`;
  root.querySelectorAll('[data-colour]').forEach((b) => (b.onclick = () => colourDialog(b.dataset.colour)));
  root.querySelectorAll('form.grant').forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault();
    if (!f.editor.value) return;
    try {
      check(await sb.from('todo_editors').insert({ page_user: f.dataset.page, editor: f.editor.value }));
      T.editors.push({ page_user: f.dataset.page, editor: f.editor.value });
      toast(`${nameOf(f.editor.value)} can now edit ${firstName(f.dataset.page)}’s list`, 'ok');
      rerender();
    } catch (err) { fail(err, 'Not granted'); }
  }));
  root.querySelectorAll('[data-revoke]').forEach((b) => (b.onclick = async () => {
    const [page, editor] = b.dataset.revoke.split('|');
    try {
      check(await sb.from('todo_editors').delete().eq('page_user', page).eq('editor', editor));
      T.editors = T.editors.filter((x) => !(x.page_user === page && x.editor === editor));
      rerender();
    } catch (err) { fail(err, 'Not removed'); }
  }));
}

function colourDialog(uid) {
  const cur = colorOf(uid);
  const others = people().filter((p) => p.id !== uid);
  const takenBy = (c) => others.filter((p) => colorOf(p.id) === c);
  const m = modal(`Colour for ${nameOf(uid)}`, `
    <div class="palette">${PALETTE.map((c) => {
      const t = takenBy(c);
      return `<button type="button" class="sw${c === cur ? ' sel' : ''}" data-c="${c}" style="--mc:${c};--mc-fg:${textOn(c)}"
        title="${c}${t.length ? ` — used by ${esc(t.map((p) => nameOf(p.id)).join(', '))}` : ''}" aria-label="${c}">${t.length ? esc(t.map((p) => nameOf(p.id)[0]).join('')) : ''}</button>`;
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
    m.el.querySelector('#preview').innerHTML = `<span class="pchip" style="--mc:${pick};--mc-fg:${textOn(pick)}">${esc(nameOf(uid))}</span>
      <input type="checkbox" checked style="accent-color:${pick}" aria-hidden="true" tabindex="-1">`;
    const near = others.map((p) => [p, deltaE(pick, colorOf(p.id))]).filter(([, d]) => d < SIMILAR).sort((a, b) => a[1] - b[1]);
    m.el.querySelector('#warn').innerHTML = near.length
      ? `<span class="error">${near[0][1] < 1 ? 'Same colour as' : 'Very similar to'} ${near.map(([p]) => esc(nameOf(p.id))).join(', ')}.</span> You can still save it.`
      : '';
  };
  m.el.querySelectorAll('.sw').forEach((s) => (s.onclick = () => { pick = s.dataset.c; show(); }));
  m.el.querySelector('#custom').oninput = (e) => { pick = e.target.value.toLowerCase(); show(); };
  m.el.querySelector('[data-a=cancel]').onclick = m.close;
  m.el.querySelector('[data-a=save]').onclick = async () => {
    if (!isHex(pick)) return;
    try { await saveColour(uid, pick); m.close(); toast('Colour saved', 'ok'); rerender(); }
    catch (err) { fail(err, 'Not saved'); }
  };
  show();
}

function editDialog(id) {
  const it = T.items.find((x) => x.id === id);
  if (!it) return;
  const owners = people().filter((p) => canEdit(p.id));
  const m = modal('Edit to-do', `
    <form id="edit">
      <label>To-do<input name="title" required maxlength="500" value="${esc(it.title)}"></label>
      <label>Details<textarea name="details" rows="3">${esc(it.details || '')}</textarea></label>
      <div class="grid-3">
        <label>Due<input type="date" name="due_date" value="${it.due_date || ''}"></label>
        <label>Meeting<input type="date" name="meeting_date" required value="${it.meeting_date}"></label>
        <label>List<select name="owner_id" ${owners.length > 1 ? '' : 'disabled'}>
          ${(owners.some((p) => p.id === it.owner_id) ? owners : [state.profiles.get(it.owner_id) || { id: it.owner_id }, ...owners])
            .map((p) => `<option value="${p.id}" ${p.id === it.owner_id ? 'selected' : ''}>${esc(nameOf(p.id))}</option>`).join('')}
        </select></label>
      </div>
      <label class="row"><input type="checkbox" name="done" ${it.done ? 'checked' : ''}> Done</label>
      <p class="muted small">Recorded ${fmtWhen(it.created_at)}${it.created_by ? ` by ${esc(nameOf(it.created_by))}` : ''}${it.done ? ` · done ${fmtWhen(it.done_at)}${it.done_by ? ` by ${esc(nameOf(it.done_by))}` : ''}` : ''}</p>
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
      meeting_date: f.meeting_date.value, done: f.done.checked };
    if (!f.owner_id.disabled) patch.owner_id = f.owner_id.value;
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
      ? `<div class="card error-card"><h3>The to-do tables are not set up yet</h3>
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
        .on('postgres_changes', { event: '*', schema: 'public', table: 'todo_members' }, liveRefresh)
        .subscribe();
    } catch (e) { console.warn('Live updates unavailable', e); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) liveRefresh(); });
  setInterval(refresh, 60e3);   // fallback if Realtime is not enabled
}

function paintUser() {
  const id = me();
  document.getElementById('user-name').innerHTML = `<a href="#/m/${id}" class="pchip" style="${mc(id)}">${esc(nameOf(id))}</a>`;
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
