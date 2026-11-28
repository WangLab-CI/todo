// Small UI building blocks: modal dialogs.
import { esc } from './util.js';

export function modal(title, bodyHtml, { wide = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `
    <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <div class="modal-head"><h3>${esc(title)}</h3><button class="ghost close" aria-label="Close">✕</button></div>
      <div class="modal-body">${bodyHtml}</div>
    </div>`;
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  wrap.querySelector('.close').onclick = close;
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(wrap);
  wrap.querySelector('input,textarea,select')?.focus();
  return { el: wrap.querySelector('.modal-body'), close };
}

export function confirmDialog(message) {
  return new Promise((resolve) => {
    const m = modal('Please confirm', `<p>${esc(message)}</p>
      <div class="row end"><button class="ghost" data-a="no">Cancel</button><button class="danger" data-a="yes">Confirm</button></div>`);
    m.el.querySelector('[data-a=no]').onclick = () => { m.close(); resolve(false); };
    m.el.querySelector('[data-a=yes]').onclick = () => { m.close(); resolve(true); };
  });
}
