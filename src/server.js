// Grab: local service on 127.0.0.1:3240. The page is the user's download shelf; /api is for agents and the page.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as jobs from './jobs.js';
import * as tools from './tools.js';
import { extractLinks } from './links.js';

const PORT = Number(process.env.GRAB_PORT || 3240);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');

const HELP = `Grab: download videos, images and audio from a link (Instagram, X/Twitter, YouTube, TikTok, Reddit,
Pinterest, Threads, Facebook, Vimeo, Bluesky, SoundCloud and ~1800 more sites via yt-dlp and gallery-dl).
Base URL http://127.0.0.1:${PORT}, no token. JSON in and out.

POST /api/grab        {"text": "<anything with links>"} or {"url": "<link>"}
                      optional "kind": "auto" (default) | "video" | "audio" (mp3) | "images", "wait": true
                      Share links, short links (t.co, vm.tiktok, pin.it, instagram /share/), mirror hosts
                      (fxtwitter, vxtwitter, ddinstagram) and tracking params are handled. One job per link.
                      With "wait": true the call returns when the jobs finish (up to 10 minutes).
                      -> {"ok":true,"jobs":[{id,status,...}]}
GET  /api/jobs        all downloads, newest first. GET /api/jobs/<id> for one.
                      A finished job has status "done" and files: [{name, path, type: video|image|audio, size, poster}]
                      status "error" has "error" and sometimes "hint" (e.g. the post needs a signed-in browser).
POST /api/jobs/<id>/copy   {"to": "<absolute folder>"} copies the files there (e.g. your .dispatch/outputs folder)
                      -> {"ok":true,"files":["<new paths>"]}
POST /api/jobs/<id>/retry | /cancel | /open (shows it in Explorer)
DELETE /api/jobs/<id>?files=1   forget a download (files=1 also deletes its files)
GET  /api/settings, POST /api/settings {downloadDir, cookiesBrowser: "firefox"|"chrome"|"edge"|"", cookiesFile, maxHeight: 0|720|1080|2160, concurrency}
GET  /api/status      downloader versions
GET  /api/events      server-sent events: "job" (a job changed), "removed"

Tips: Instagram and X often need a signed-in browser (Settings). Files land in ~/Downloads/Grab/<date>/<id> unless changed.
Copy finished files into your outputs folder with /copy before showing them to the user.
`;

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const readBody = req => new Promise(resolve => { let b = ''; req.on('data', d => { b += d; if (b.length > 1e6) req.destroy(); }); req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve({}); } }); });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.opus': 'audio/ogg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac' };

function serveFile(req, res, file) {
  let st; try { st = fs.statSync(file); } catch { return send(res, 404, { ok: false, error: 'not found' }); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  if (range) {
    const start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    if (start >= st.size || start > end) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { 'content-type': type, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${st.size}`, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600' });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  // the page's own files always fresh; downloaded media may be cached
  const cache = file.startsWith(PUBLIC) ? 'no-cache' : 'private, max-age=3600';
  res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'accept-ranges': 'bytes', 'cache-control': cache });
  fs.createReadStream(file).pipe(res);
}

const waitFor = (ids, ms) => new Promise(resolve => {
  const done = () => ids.every(id => ['done', 'error', 'canceled'].includes(jobs.get(id)?.status));
  if (done()) return resolve();
  const t = setTimeout(finish, ms);
  function on() { if (done()) finish(); }
  function finish() { clearTimeout(t); jobs.events.off('job', on); resolve(); }
  jobs.events.on('job', on);
});

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const p = u.pathname;
  try {
    if (p === '/dispatch.json') return send(res, 200, { name: 'Grab', page: '/', icon: '/favicon.svg' });
    if (p === '/help' || p === '/api/help') return send(res, 200, HELP, 'text/plain; charset=utf-8');
    // the page's copy fallback (inside a frame without clipboard access)
    if (p === '/api/clipboard' && req.method === 'POST') {
      const { text } = await readBody(req);
      if (typeof text !== 'string' || !text || text.length > 20000) return send(res, 400, { ok: false });
      if (process.platform !== 'win32') return send(res, 501, { ok: false });
      // the text travels as base64, so no quoting or console encoding can change it
      const b64 = Buffer.from(text, 'utf8').toString('base64');
      const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')))`], { windowsHide: true });
      return ps.on('close', code => send(res, code === 0 ? 200 : 500, { ok: code === 0 }));
    }
    if (p === '/api/status') return send(res, 200, { ok: true, ...tools.status() });
    if (p === '/api/settings') {
      if (req.method === 'POST') return send(res, 200, { ok: true, settings: jobs.setSettings(await readBody(req)) });
      return send(res, 200, { ok: true, settings: jobs.getSettings() });
    }
    if (p === '/api/grab' && req.method === 'POST') {
      const b = await readBody(req);
      const links = extractLinks([b.url, b.text, ...(Array.isArray(b.urls) ? b.urls : [])].filter(Boolean).join('\n'));
      if (!links.length) return send(res, 400, { ok: false, error: 'No link found in the text.' });
      const made = links.map(l => jobs.add(l, { kind: b.kind, note: b.note }));
      if (b.wait) await waitFor(made.map(j => j.id), 10 * 60 * 1000);
      return send(res, 200, { ok: true, jobs: made.map(j => jobs.get(j.id)) });
    }
    if (p === '/api/jobs') return send(res, 200, { ok: true, jobs: jobs.list() });
    const m = /^\/api\/jobs\/([0-9a-f]+)(?:\/(copy|retry|cancel|open))?$/.exec(p);
    if (m) {
      const [, id, action] = m;
      if (req.method === 'DELETE') return send(res, 200, { ok: jobs.remove(id, { deleteFiles: u.searchParams.get('files') === '1' }) });
      if (!action) { const j = jobs.get(id); return j ? send(res, 200, { ok: true, job: j }) : send(res, 404, { ok: false, error: 'No such download' }); }
      if (action === 'copy') return send(res, 200, { ok: true, files: jobs.copyTo(id, (await readBody(req)).to) });
      if (action === 'retry') { const j = jobs.retry(id); return send(res, j ? 200 : 409, j ? { ok: true, job: j } : { ok: false, error: 'Cannot retry now' }); }
      if (action === 'cancel') return send(res, 200, { ok: jobs.cancel(id) });
      if (action === 'open') {
        const j = jobs.getFull(id); if (!j) return send(res, 404, { ok: false });
        const { index } = await readBody(req);
        const file = j.files[Number(index) || 0] || j.files[0];
        // explorer wants /select,"path" as one raw argument; Node's own quoting breaks paths with spaces
        if (process.platform === 'win32') spawn('explorer.exe', [file ? `/select,"${file.path}"` : `"${j.dir}"`], { detached: true, windowsHide: false, windowsVerbatimArguments: true }).unref();
        else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [j.dir], { detached: true }).unref();
        return send(res, 200, { ok: true });
      }
    }
    // A downloaded file or its poster: /media/<job>/<index>[/poster]
    const f = /^\/media\/([0-9a-f]+)\/(\d+)(\/poster)?$/.exec(p);
    if (f) {
      const j = jobs.getFull(f[1]); const file = j?.files[Number(f[2])];
      if (!file) return send(res, 404, { ok: false });
      return serveFile(req, res, f[3] ? (file.poster || (file.type === 'image' ? file.path : '')) : file.path);
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      const onJob = j => res.write(`event: job\ndata: ${JSON.stringify(j)}\n\n`);
      const onRemoved = j => res.write(`event: removed\ndata: ${JSON.stringify(j)}\n\n`);
      jobs.events.on('job', onJob); jobs.events.on('removed', onRemoved);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => { clearInterval(ping); jobs.events.off('job', onJob); jobs.events.off('removed', onRemoved); });
      return;
    }
    // static page
    const rel = p === '/' ? 'index.html' : p.slice(1);
    const file = path.join(PUBLIC, path.normalize(rel));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, 'Not found', 'text/plain');
    return serveFile(req, res, file);
  } catch (e) {
    return send(res, 500, { ok: false, error: String(e?.message || e) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Grab on http://127.0.0.1:${PORT}  (agents: GET /help)`);
  tools.ensure().then(s => { console.log(`yt-dlp ${s.ytdlp.version || '(missing)'} · gallery-dl ${s.gallerydl.version || '(missing)'}${s.error ? ' · ' + s.error : ''}`); jobs.start(); });
  // keep the downloaders fresh while running for days
  setInterval(() => void tools.ensure(), 12 * 3600 * 1000).unref();
});
