// Grab page: paste links, watch them download, browse and view the results.
const $ = s => document.querySelector(s);
const jobs = new Map();
let filter = 'all', query = '', kind = 'auto';

const api = (p, opts = {}) => fetch(p, { headers: { 'content-type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined }).then(r => r.json());
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ago = t => { const s = (Date.now() - t) / 1000; if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`; return new Date(t).toLocaleDateString(); };
const size = b => b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`;
// Copy that works inside Dispatch's frame too: the Clipboard API, then the old copy command, then Grab itself.
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  try {
    const t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;opacity:0;left:-9999px';
    document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); if (ok) return true;
  } catch {}
  const r = await api('/api/clipboard', { method: 'POST', body: { text } }).catch(() => null);
  return !!r?.ok;
}
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; t.style.animation = 'none'; void t.offsetWidth; t.style.animation = ''; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2600); }

const ICON = {
  folder: '<svg viewBox="0 0 16 16"><path fill="currentColor" d="M1.5 3.5A1.5 1.5 0 0 1 3 2h3.2l1.5 1.5H13A1.5 1.5 0 0 1 14.5 5v7A1.5 1.5 0 0 1 13 13.5H3A1.5 1.5 0 0 1 1.5 12z"/></svg>',
  copy: '<svg viewBox="0 0 16 16"><path fill="currentColor" d="M5 2.5A1.5 1.5 0 0 1 6.5 1h6A1.5 1.5 0 0 1 14 2.5v8a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 5 10.5zM2 5.5A1.5 1.5 0 0 1 3.5 4H4v6.5A2.5 2.5 0 0 0 6.5 13H11v.5A1.5 1.5 0 0 1 9.5 15h-6A1.5 1.5 0 0 1 2 13.5z"/></svg>',
  retry: '<svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 2.5a5.5 5.5 0 1 0 5.2 7.3.75.75 0 1 1 1.4.5A7 7 0 1 1 12.9 3V1.75a.75.75 0 0 1 1.5 0v3.5a.75.75 0 0 1-.75.75h-3.5a.75.75 0 0 1 0-1.5h1.7A5.5 5.5 0 0 0 8 2.5z"/></svg>',
  stop: '<svg viewBox="0 0 16 16"><rect fill="currentColor" x="4" y="4" width="8" height="8" rx="1.5"/></svg>',
  trash: '<svg viewBox="0 0 16 16"><path fill="currentColor" d="M6.5 1.5h3A1.5 1.5 0 0 1 11 3h3a.75.75 0 0 1 0 1.5h-.6l-.7 8.6A2 2 0 0 1 10.7 15H5.3a2 2 0 0 1-2-1.9l-.7-8.6H2A.75.75 0 0 1 2 3h3a1.5 1.5 0 0 1 1.5-1.5z"/></svg>',
};

function typesOf(j) { const t = new Set(j.files.map(f => f.type)); return t; }
function matches(j) {
  if (filter === 'active' && !['queued', 'running'].includes(j.status)) return false;
  if (filter === 'error' && j.status !== 'error' && j.status !== 'canceled') return false;
  if (['video', 'image', 'audio'].includes(filter) && !typesOf(j).has(filter)) return false;
  if (query) { const hay = `${j.title} ${j.site} ${j.author} ${j.url} ${j.note}`.toLowerCase(); if (!query.split(/\s+/).every(w => hay.includes(w))) return false; }
  return true;
}

function countLabel(j) {
  const c = { video: 0, image: 0, audio: 0 };
  for (const f of j.files) c[f.type] = (c[f.type] || 0) + 1;
  const parts = [];
  if (c.video) parts.push(c.video === 1 ? 'Video' : `${c.video} videos`);
  if (c.image) parts.push(c.image === 1 ? 'Image' : `${c.image} images`);
  if (c.audio) parts.push(c.audio === 1 ? 'Audio' : `${c.audio} audio`);
  const total = j.files.reduce((s, f) => s + (f.size || 0), 0);
  return parts.join(' · ') + (total ? ` · ${size(total)}` : '');
}

// A failed download in plain words: a short head and one calm line, never the raw tool output in red.
function failure(j) {
  const e = String(j.error || '');
  if (j.status === 'canceled') return { head: 'Stopped', body: 'Download it again when you want it.', action: 'retry', label: 'Download again' };
  if (j.hint) return { head: 'Needs your login', body: `${j.site} only shows this post to a signed-in account.`, action: 'settings', label: 'Choose browser' };
  if (/not[ _]found|404|deleted|does not exist|wrong/i.test(e)) return { head: 'Post not found', body: 'It was deleted, made private, or the link is wrong.', action: 'retry', label: 'Try again' };
  if (/no (video|media|photos)|nothing to download|no photos or videos/i.test(e)) return { head: 'Nothing to save', body: 'This post has no video or pictures.', action: 'retry', label: 'Try again' };
  if (/unsupported url/i.test(e)) return { head: 'Site not supported', body: 'Grab cannot read this site yet.', action: '', label: '' };
  return { head: 'Could not download', body: e.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 140) || 'Something went wrong.', action: 'retry', label: 'Try again' };
}

function shotHtml(j) {
  if (j.status === 'done' && j.files.length) {
    const i = Math.max(0, j.files.findIndex(f => f.poster || f.type === 'image'));
    const f = j.files[i];
    const img = f && (f.poster || f.type === 'image') ? `<img src="/media/${j.id}/${i}/poster" alt="" loading="lazy" decoding="async">` : `<span class="noimg">${f?.type === 'audio' ? '♪' : esc(j.site)}</span>`;
    return `${img}<span class="scrim"></span><span class="count">${esc(countLabel(j))}</span>`;
  }
  if (j.status === 'queued') return `<span class="pct">Waiting</span><span class="bar"><i></i></span>`;
  if (j.status === 'running') return `<span class="pct">${j.progress ? Math.floor(j.progress) + '%' : ''}</span><span class="bar"><i style="--p:${j.progress}%"></i></span>`;
  const f = failure(j);
  return `<span class="fail"><b>${esc(f.head)}</b><span>${esc(f.body)}</span>${f.action ? `<button type="button" class="fail-act" data-act="${f.action}">${esc(f.label)}</button>` : ''}</span>`;
}

function cardHtml(j) {
  const working = j.status === 'running' || j.status === 'queued';
  const meta = working && j.status === 'running'
    ? [j.speed && `<b>${esc(j.speed)}</b>`, j.eta && `${esc(j.eta)} left`, esc(j.tool)].filter(Boolean).join(' · ') || `<b>${esc(j.site)}</b> · starting`
    : [`<b>${esc(j.site)}</b>`, j.author && esc(j.author), ago(j.finishedAt || j.createdAt)].filter(Boolean).join(' · ');
  const title = j.title || j.url.replace(/^https?:\/\/(www\.)?/, '');
  const acts = [
    j.files.length && `<button type="button" data-act="open" aria-label="Show in folder" title="Show in folder">${ICON.folder}</button>`,
    j.files.length && `<button type="button" data-act="copy" aria-label="Copy file path" title="Copy file path">${ICON.copy}</button>`,
    (j.status === 'error' || j.status === 'canceled' || j.status === 'done') && `<button type="button" data-act="retry" aria-label="Download again" title="Download again">${ICON.retry}</button>`,
    working && `<button type="button" data-act="cancel" aria-label="Stop" title="Stop">${ICON.stop}</button>`,
    !working && `<button type="button" class="danger" data-act="delete" aria-label="Remove" title="Remove (Shift: also delete the files)">${ICON.trash}</button>`,
  ].filter(Boolean).join('');
  return `<div class="shot${j.files.every(f => f.type === 'audio') && j.files.length ? ' audio' : ''}" ${j.files.length ? `data-act="view" role="button" tabindex="0" aria-label="Open ${esc(title)}"` : ''}>${shotHtml(j)}</div>
    <div class="acts">${acts}</div>
    <div class="info"><p class="title" title="${esc(title)}">${esc(title)}</p><div class="meta">${meta}</div></div>`;
}

const cards = new Map();
function render() {
  const grid = $('#grid');
  const list = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  const shown = list.filter(matches);
  const keep = new Set(shown.map(j => j.id));
  for (const [id, el] of cards) if (!keep.has(id)) { el.remove(); cards.delete(id); }
  let prev = null;
  for (const j of shown) {
    let el = cards.get(j.id);
    const sig = `${j.hint ? 1 : 0}|${j.status}|${Math.floor(j.progress)}|${j.speed}|${j.eta}|${j.title}|${j.author}|${j.files.length}|${j.error}|${j.hint}|${Math.floor((Date.now() - (j.finishedAt || j.createdAt)) / 60000)}`;
    if (!el) { el = document.createElement('article'); el.dataset.id = j.id; cards.set(j.id, el); }
    if (el.dataset.sig !== sig) {
      const running = j.status === 'running' && el.dataset.status === 'running' && el.querySelector('.bar i');
      if (running) {
        // keep the node so the bar glides instead of jumping
        el.querySelector('.bar i').style.setProperty('--p', j.progress + '%');
        el.querySelector('.pct').textContent = j.progress ? Math.floor(j.progress) + '%' : '';
        el.querySelector('.meta').innerHTML = cardHtml(j).match(/<div class="meta">([\s\S]*?)<\/div>/)[1];
        el.querySelector('.title').textContent = j.title || j.url.replace(/^https?:\/\/(www\.)?/, '');
      } else el.innerHTML = cardHtml(j);
      el.className = `card ${j.status}${j.status === 'running' && !j.progress ? ' indeterminate' : ''}`;
      el.dataset.sig = sig; el.dataset.status = j.status;
    }
    const want = prev ? prev.nextSibling : grid.firstChild;
    if (want !== el) grid.insertBefore(el, want);
    prev = el;
  }
  $('#empty').hidden = list.length > 0;
  const n = f => list.filter(j => { const keep = filter; filter = f; const q = query; query = ''; const ok = matches(j); filter = keep; query = q; return ok; }).length;
  for (const b of document.querySelectorAll('#tabs button')) { const c = n(b.dataset.f); b.querySelector('span').textContent = c || ''; }
}

// paste bar
const box = $('#links');
const grow = () => { box.style.height = '34px'; box.style.height = Math.min(120, box.scrollHeight) + 'px'; box.style.overflow = box.scrollHeight > 120 ? 'auto' : 'hidden'; };
box.addEventListener('input', grow);
box.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#paste').requestSubmit(); } });
for (const b of document.querySelectorAll('.kind button')) b.addEventListener('click', () => { kind = b.dataset.kind; for (const x of document.querySelectorAll('.kind button')) x.setAttribute('aria-checked', String(x === b)); });
async function grab(text) {
  const r = await api('/api/grab', { method: 'POST', body: { text, kind } }).catch(() => null);
  if (!r?.ok) { toast(r?.error || 'Grab is not answering.'); return false; }
  for (const j of r.jobs) jobs.set(j.id, j);
  if (filter === 'error') setFilter('all');
  render();
  toast(r.jobs.length === 1 ? 'Downloading' : `Downloading ${r.jobs.length} links`);
  return true;
}
$('#paste').addEventListener('submit', async e => { e.preventDefault(); const t = box.value.trim(); if (!t) { box.focus(); return; } if (await grab(t)) { box.value = ''; grow(); } });
// Ctrl V anywhere outside a field starts the download right away
document.addEventListener('paste', e => {
  if (e.target.closest('input, textarea, select, dialog')) return;
  const t = e.clipboardData?.getData('text') || '';
  if (/https?:\/\/|\w\.(com|be|net)\//.test(t)) { e.preventDefault(); void grab(t); }
});
// links dropped from a browser
document.addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('text/uri-list') || e.dataTransfer?.types.includes('text/plain')) e.preventDefault(); });
document.addEventListener('drop', e => { const t = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain'); if (t) { e.preventDefault(); void grab(t); } });

// filters
function setFilter(f) { filter = f; for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-selected', String(b.dataset.f === f)); render(); }
for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => setFilter(b.dataset.f));
$('#search').addEventListener('input', e => { query = e.target.value.trim().toLowerCase(); render(); });

// card actions
$('#grid').addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const id = b.closest('.card').dataset.id, j = jobs.get(id);
  const act = b.dataset.act;
  if (act === 'view') { if (j.files.length) openViewer(j, Math.max(0, j.files.findIndex(f => f.type !== 'audio'))); }
  if (act === 'open') void api(`/api/jobs/${id}/open`, { method: 'POST' });
  if (act === 'copy') { const ok = await copyText(j.files.length === 1 ? j.files[0].path : j.files.map(f => f.path).join('\n')); toast(!ok ? 'Could not copy' : j.files.length === 1 ? 'Path copied' : `${j.files.length} paths copied`); }
  if (act === 'retry') { const r = await api(`/api/jobs/${id}/retry`, { method: 'POST' }); if (r.job) { jobs.set(id, r.job); render(); } }
  if (act === 'cancel') void api(`/api/jobs/${id}/cancel`, { method: 'POST' });
  if (act === 'delete') { await api(`/api/jobs/${id}${e.shiftKey ? '?files=1' : ''}`, { method: 'DELETE' }); jobs.delete(id); render(); toast(e.shiftKey ? 'Removed with its files' : 'Removed from the list (files kept)'); }
  if (act === 'settings') openSettings();
});
$('#grid').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.shot[data-act]')) { e.preventDefault(); e.target.click(); } });
// hovering a video card plays it, muted
$('#grid').addEventListener('pointerover', e => {
  const shot = e.target.closest('.shot'); if (!shot || shot.querySelector('video')) return;
  const j = jobs.get(shot.closest('.card').dataset.id); const i = j?.files.findIndex(f => f.type === 'video');
  if (!j || j.status !== 'done' || i < 0) return;
  const v = document.createElement('video'); v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'auto'; v.src = `/media/${j.id}/${i}`;
  v.addEventListener('playing', () => v.classList.add('on'), { once: true });
  shot.appendChild(v); void v.play().catch(() => {});
  shot.addEventListener('pointerleave', () => { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); }, { once: true });
});

// viewer
let vj = null, vi = 0;
function openViewer(j, i) { vj = j; $('#viewer').hidden = false; document.body.style.overflow = 'hidden'; show(i); $('#v-close').focus(); }
function closeViewer() { $('#viewer').hidden = true; $('#v-stage').innerHTML = ''; document.body.style.overflow = ''; const c = vj && cards.get(vj.id); vj = null; c?.querySelector('.shot')?.focus(); }
function show(i) {
  const n = vj.files.length; vi = (i + n) % n; const f = vj.files[vi];
  const src = `/media/${vj.id}/${vi}`;
  $('#v-stage').innerHTML = f.type === 'video' ? `<video src="${src}" controls autoplay playsinline ${f.poster ? `poster="${src}/poster"` : ''}></video>` : f.type === 'audio' ? `${f.poster ? `<img src="${src}/poster" alt="">` : ''}<audio src="${src}" controls autoplay></audio>` : `<img src="${src}" alt="${esc(vj.title)}">`;
  $('#v-title').textContent = vj.title || vj.url;
  $('#v-meta').textContent = [vj.site, vj.author, `${vi + 1} of ${n}`, f.name, size(f.size)].filter(Boolean).join(' · ');
  $('#v-source').href = vj.url;
  $('#v-prev').hidden = $('#v-next').hidden = n < 2;
  $('#v-strip').hidden = n < 2;
  if (n > 1) $('#v-strip').innerHTML = vj.files.map((x, k) => `<button type="button" data-i="${k}" aria-label="Item ${k + 1}" ${k === vi ? 'aria-current="true"' : ''}>${x.poster || x.type === 'image' ? `<img src="/media/${vj.id}/${k}/poster" alt="" loading="lazy">` : ''}</button>`).join('');
  $('#v-strip [aria-current]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}
$('#v-close').addEventListener('click', closeViewer);
$('#v-prev').addEventListener('click', () => show(vi - 1));
$('#v-next').addEventListener('click', () => show(vi + 1));
$('#v-strip').addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) show(Number(b.dataset.i)); });
$('#v-folder').addEventListener('click', () => vj && void api(`/api/jobs/${vj.id}/open`, { method: 'POST', body: { index: vi } }));
$('#v-copy').addEventListener('click', async () => { if (!vj) return; toast(await copyText(vj.files[vi].path) ? 'Path copied' : 'Could not copy'); });
$('#v-stage').addEventListener('click', e => { if (e.target === e.currentTarget) closeViewer(); });
document.addEventListener('keydown', e => {
  if ($('#viewer').hidden) return;
  if (e.key === 'Escape') closeViewer();
  if (e.key === 'ArrowLeft' && !e.target.closest('video, audio')) show(vi - 1);
  if (e.key === 'ArrowRight' && !e.target.closest('video, audio')) show(vi + 1);
});

// settings
const dlg = $('#settings'), form = $('#settings-form');
async function openSettings() {
  const [s, st] = await Promise.all([api('/api/settings'), api('/api/status')]);
  for (const [k, v] of Object.entries(s.settings)) if (form.elements[k]) form.elements[k].value = String(v ?? '');
  $('#versions').textContent = `yt-dlp ${st.ytdlp.version || 'not ready'} · gallery-dl ${st.gallerydl.version || 'not ready'} · ffmpeg ${st.ffmpeg.ready ? 'ready' : 'missing'}`;
  dlg.showModal();
}
$('#open-settings').addEventListener('click', openSettings);
dlg.addEventListener('close', async () => {
  if (dlg.returnValue !== 'save') return;
  const body = Object.fromEntries(new FormData(form));
  const r = await api('/api/settings', { method: 'POST', body });
  toast(r.ok ? 'Saved' : 'Could not save');
});

// live updates
function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('job', e => { const j = JSON.parse(e.data); jobs.set(j.id, j); scheduleRender(); });
  es.addEventListener('removed', e => { jobs.delete(JSON.parse(e.data).id); scheduleRender(); });
  es.addEventListener('open', () => void load());
}
let raf = 0; const scheduleRender = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); };
async function load() { const r = await api('/api/jobs').catch(() => null); if (!r?.ok) return; jobs.clear(); for (const j of r.jobs) jobs.set(j.id, j); render(); }
void load(); connect();
setInterval(render, 60000); // "5 min ago" stays true

// A picture whose file disappeared after the shelf loaded: drop the broken image, keep the card.
document.addEventListener('error', e => { if (e.target instanceof HTMLImageElement) e.target.remove(); }, true);
