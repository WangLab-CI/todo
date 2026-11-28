// Sign-in screens (same as the lab paper portal's).
// The portal (wanglab-ci.github.io/paper_database/) and this site share the
// origin wanglab-ci.github.io and one Supabase project, so signing in to one
// signs you in to the other.
import { sb, state } from './db.js';
import { esc, fail } from './util.js';

const cfg = window.PORTAL_CONFIG || {};
const set = (v) => v && !String(v).startsWith('__');

export const labName = set(cfg.LAB_NAME) ? cfg.LAB_NAME : 'Lab';
export const providers = (set(cfg.AUTH_PROVIDERS) ? String(cfg.AUTH_PROVIDERS) : 'github,email')
  .split(',').map((s) => s.trim()).filter(Boolean);

// Errors Supabase appends to the redirect URL (e.g. expired email link).
export function authReturnError() {
  const p = new URLSearchParams(window.__AUTH_RETURN || '');
  const code = p.get('error_code') || p.get('error');
  if (!code) {
    // Tokens came back but no session was created
    if (/access_token=|[?&]code=/.test(window.__AUTH_RETURN || '')) {
      window.__AUTH_RETURN = '';
      return 'Sign-in details were returned but no session could be created. Check Supabase → Authentication → URL Configuration, then try again.';
    }
    return '';
  }
  window.__AUTH_RETURN = '';
  history.replaceState(null, '', location.pathname);
  if (code === 'otp_expired')
    return 'That sign-in link had already been used or expired. Institutional mail scanners often open links before you do — ' +
      'request a new email and type the 6-digit code instead of clicking the link.';
  let desc = (p.get('error_description') || code).replace(/\+/g, ' ');
  try { desc = decodeURIComponent(desc); } catch { /* keep as is */ }
  if (/exchange external code/i.test(desc))
    desc += ' — the OAuth Client ID/Secret saved in Supabase do not match the GitHub OAuth app. Regenerate the secret and re-save it in Supabase.';
  if (/rate limit/i.test(desc)) desc += ' — wait an hour, or set up custom SMTP in Supabase.';
  return `Sign-in failed: ${desc}`;
}

export const ACCESS_NOTICE = 'For security, sign-ins and visits are logged (time, IP address, approximate location, browser) ' +
  'and visible to lab admins. Entries are kept for 12 months.';

export function loginScreen(app, { title = labName, icon = '📚', tagline = '', msg = '' } = {}) {
  document.getElementById('topbar').hidden = true;
  const redirect = location.origin + location.pathname;
  msg = msg || authReturnError();
  app.className = 'view-login';
  app.innerHTML = `
    <div class="login card">
      <h1>${icon} ${esc(title)}</h1>
      <p class="muted">${esc(tagline)}</p>
      <p class="muted small access-notice">${esc(ACCESS_NOTICE)}</p>
      ${msg ? `<p class="notice error">${esc(msg)}</p>` : ''}
      ${providers.includes('github') ? '<button class="primary wide" data-p="github">Sign in with GitHub</button>' : ''}
      ${providers.includes('google') ? '<button class="primary wide" data-p="google">Sign in with Google</button>' : ''}
      ${providers.includes('email') ? `
        <div class="sep"><span>or by email</span></div>
        <form id="magic">
          <input type="email" name="email" required placeholder="you@institute.ac.uk" autocomplete="email">
          <button class="wide">Email me a sign-in link</button>
        </form>
        <form id="otp" hidden>
          <p class="small">Check the email sent to <b id="otp-email"></b> and click its link.
            If the email shows a 6-digit code, you can enter it here instead.</p>
          <input name="token" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,10}" required placeholder="123456">
          <button class="primary wide">Verify code</button>
          <button type="button" class="ghost small" id="otp-back">Use a different email</button>
        </form>` : ''}
    </div>`;
  app.querySelectorAll('[data-p]').forEach((b) => (b.onclick = async () => {
    const { error } = await sb.auth.signInWithOAuth({ provider: b.dataset.p, options: { redirectTo: redirect } });
    if (error) fail(error, 'Sign-in');
  }));
  const f = app.querySelector('#magic');
  const o = app.querySelector('#otp');
  if (!f) return;
  let email = '';
  f.onsubmit = async (e) => {
    e.preventDefault();
    email = f.email.value.trim().toLowerCase();
    const btn = f.querySelector('button');
    btn.disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirect } });
    btn.disabled = false;
    if (error) return fail(error, 'Email sign-in');
    f.hidden = true;
    o.hidden = false;
    o.querySelector('#otp-email').textContent = email;
    o.token.focus();
  };
  o.onsubmit = async (e) => {
    e.preventDefault();
    const btn = o.querySelector('button.primary');
    btn.disabled = true;
    const { error } = await sb.auth.verifyOtp({ email, token: o.token.value.trim(), type: 'email' });
    btn.disabled = false;
    if (error) return fail(error, 'Code');
    // onAuthStateChange(SIGNED_IN) takes over from here
  };
  o.querySelector('#otp-back').onclick = () => { o.hidden = true; f.hidden = false; };
}

export function pendingScreen(app) {
  document.getElementById('topbar').hidden = true;
  app.className = 'view-login';
  app.innerHTML = `
    <div class="login card">
      <h2>Awaiting access</h2>
      <p>You are signed in as <b>${esc(state.user.email)}</b>, but this address is not on the lab's member list yet.</p>
      <p class="muted">Ask an admin to add this email on the paper portal's Admin page, then reload. If you signed in with GitHub,
      the email used is your GitHub <i>primary</i> email.</p>
      <div class="row"><button id="reload">Reload</button><button class="ghost" id="out">Sign out</button></div>
    </div>`;
  app.querySelector('#reload').onclick = () => location.reload();
  app.querySelector('#out').onclick = () => sb.auth.signOut();
}
