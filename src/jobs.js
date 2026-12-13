// Download jobs: a small queue that runs yt-dlp / gallery-dl, tracks progress and makes previews.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import * as tools from './tools.js';
import { resolveShort, imageFirst, siteName, hostOf } from './links.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const JOBS_FILE = path.join(DATA, 'jobs.json');
const SETTINGS_FILE = path.join(DATA, 'settings.json');
fs.mkdirSync(DATA, { recursive: true });

export const events = new EventEmitter();
events.setMaxListeners(100);

const DEFAULTS = { downloadDir: path.join(os.homedir(), 'Downloads', 'Grab'), cookiesFile: '', cookiesBrowser: '', maxHeight: 1080, concurrency: 2 };
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
let settings = { ...DEFAULTS, ...readJson(SETTINGS_FILE, {}) };
export const getSettings = () => ({ ...settings });
export function setSettings(patch = {}) {
  const next = { ...settings };
  if (typeof patch.downloadDir === 'string' && patch.downloadDir.trim()) next.downloadDir = path.resolve(patch.downloadDir.trim());
  if (typeof patch.cookiesFile === 'string') next.cookiesFile = patch.cookiesFile.trim();
  if (typeof patch.cookiesBrowser === 'string') next.cookiesBrowser = patch.cookiesBrowser.trim().toLowerCase();
  if (patch.maxHeight != null && [0, 480, 720, 1080, 1440, 2160].includes(Number(patch.maxHeight))) next.maxHeight = Number(patch.maxHeight);
  if (patch.concurrency != null) next.concurrency = Math.max(1, Math.min(6, Number(patch.concurrency) || 2));
  settings = next;
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  pump();
  return getSettings();
}

/** @type {Map<string, any>} */
const jobs = new Map(readJson(JOBS_FILE, []).map(j => [j.id, j]));
// A job that was running when the service stopped did not finish.
for (const j of jobs.values()) if (j.status === 'running' || j.status === 'queued') Object.assign(j, { status: 'queued', progress: 0, speed: '', eta: '' });

let saveTimer = null;
const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => fs.writeFileSync(JOBS_FILE, JSON.stringify([...jobs.values()], null, 1)), 300); };
const publicJob = j => { const { log, ...rest } = j; return rest; };
const changed = j => { save(); events.emit('job', publicJob(j)); };

// Files the user deleted on disk are dropped from their download; a finished download with no file left is
// forgotten, so the shelf never shows a broken picture for something that is gone.
function prune() {
  let dirty = false;
  for (const j of [...jobs.values()]) {
    if (j.status !== 'done' || !Array.isArray(j.files) || !j.files.length) continue;
    const files = j.files.filter(f => f?.path && fs.existsSync(f.path));
    for (const f of files) if (f.poster && !fs.existsSync(f.poster)) { delete f.poster; dirty = true; }
    if (files.length === j.files.length) continue;
    dirty = true;
    if (files.length) j.files = files;
    else { jobs.delete(j.id); events.emit('removed', { id: j.id }); }
  }
  if (dirty) save();
}

export const list = () => { prune(); return [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt).map(publicJob); };
export const get = id => { prune(); const j = jobs.get(id); return j ? publicJob(j) : null; };
export const getFull = id => jobs.get(id) || null;

const KINDS = ['auto', 'video', 'audio', 'images'];
export function add(url, { kind = 'auto', note = '' } = {}) {
  const id = crypto.randomBytes(5).toString('hex');
  const day = new Date().toISOString().slice(0, 10);
  const job = {
    id, url, input: url, site: siteName(url), host: hostOf(url), kind: KINDS.includes(kind) ? kind : 'auto', note: String(note || '').slice(0, 200),
    status: 'queued', progress: 0, speed: '', eta: '', title: '', author: '', tool: '', error: '', hint: '',
    files: [], dir: path.join(settings.downloadDir, day, id), createdAt: Date.now(), finishedAt: 0, log: [],
  };
  jobs.set(id, job); changed(job); pump();
  return publicJob(job);
}

const running = new Map(); // id -> AbortController
export function cancel(id) { const c = running.get(id); if (c) c.abort(); const j = jobs.get(id); if (j && j.status === 'queued') { j.status = 'canceled'; changed(j); } return !!j; }
export function retry(id) {
  const j = jobs.get(id); if (!j || j.status === 'running') return null;
  Object.assign(j, { status: 'queued', progress: 0, speed: '', eta: '', error: '', hint: '', finishedAt: 0, log: [] });
  changed(j); pump(); return publicJob(j);
}
export function remove(id, { deleteFiles = false } = {}) {
  const j = jobs.get(id); if (!j) return false;
  running.get(id)?.abort();
  // only ever the job's own folder (named after its id)
  if (deleteFiles && j.dir && path.basename(j.dir) === j.id) fs.rmSync(j.dir, { recursive: true, force: true });
  jobs.delete(id); save(); events.emit('removed', { id });
  return true;
}
export function copyTo(id, to) {
  const j = jobs.get(id); if (!j) throw new Error('No such download');
  if (!to || !path.isAbsolute(to)) throw new Error('"to" must be an absolute folder path');
  fs.mkdirSync(to, { recursive: true });
  return j.files.map(f => { const dest = path.join(to, f.name); fs.copyFileSync(f.path, dest); return dest; });
}

function pump() {
  const busy = [...jobs.values()].filter(j => j.status === 'running').length;
  let free = settings.concurrency - busy;
  const waiting = [...jobs.values()].filter(j => j.status === 'queued').sort((a, b) => a.createdAt - b.createdAt);
  for (const j of waiting) { if (free-- <= 0) break; void runJob(j); }
}

const VIDEO = /\.(mp4|webm|mkv|mov|m4v|avi|flv|ts)$/i;
const AUDIO = /\.(mp3|m4a|opus|ogg|wav|flac|aac)$/i;
const IMAGE = /\.(jpe?g|png|webp|gif|avif|bmp|heic)$/i;
const typeOf = n => VIDEO.test(n) ? 'video' : AUDIO.test(n) ? 'audio' : IMAGE.test(n) ? 'image' : 'other';

function cookieArgs(tool) {
  if (settings.cookiesFile && fs.existsSync(settings.cookiesFile)) return ['--cookies', settings.cookiesFile];
  if (settings.cookiesBrowser) return tool === 'gallery-dl' ? ['--cookies-from-browser', settings.cookiesBrowser] : ['--cookies-from-browser', settings.cookiesBrowser];
  return [];
}

function ytdlpArgs(job, audio) {
  const tpl = path.join(job.dir, '%(title).80B [%(id)s].%(ext)s');
  const args = [job.url, '--newline', '--no-colors', '--quiet', '--progress', '--no-simulate', '--no-mtime',
    '--progress-template', 'download:GRAB|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '--print', 'before_dl:META %(.{title,uploader,channel,fulltitle,description,id})j',
    '--windows-filenames', '--trim-filenames', '150', '-o', tpl,
    '--write-thumbnail', '--convert-thumbnails', 'jpg',
    '--ffmpeg-location', tools.ffmpeg(), '--no-playlist', '--max-downloads', '300', ...cookieArgs('yt-dlp')];
  if (audio) args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
  else args.push('-f', 'bv*+ba/b', '-S', `${settings.maxHeight ? `res:${settings.maxHeight},` : 'res,'}vcodec:h264,acodec:aac`, '--merge-output-format', 'mp4');
  return args;
}

function galleryArgs(job) {
  return [job.url, '-D', job.dir, '--write-info-json', '--no-colors', ...cookieArgs('gallery-dl')];
}

const pct = s => { const n = parseFloat(String(s).replace('%', '')); return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0; };

// X without signing in: the FixTweet API lists a post's photos, videos and GIFs with direct links.
async function runFx(job, ctrl) {
  const id = /status\/(\d+)/.exec(job.url)?.[1];
  if (!id) return { error: '' };
  job.tool = 'fxtwitter';
  const r = await fetch(`https://api.fxtwitter.com/status/${id}`, { signal: ctrl.signal, headers: { 'user-agent': 'dispatch-grab' } }).then(r => r.json()).catch(() => null);
  const t = r?.tweet;
  if (!t) return { error: r?.code === 404 || r?.message === 'NOT_FOUND' ? 'Post not found: deleted, private, or the link is wrong.' : r?.message === 'PRIVATE_TWEET' ? 'This post is private (protected account).' : 'The post could not be read.' };
  job.title ||= String(t.text || '').replace(/\s+/g, ' ').slice(0, 200);
  job.author ||= t.author?.name ? `${t.author.name} (@${t.author.screen_name})` : '';
  changed(job);
  const media = t.media?.all || [...(t.media?.photos || []), ...(t.media?.videos || [])];
  let n = 0;
  for (const m of media) {
    if (ctrl.signal.aborted) break;
    let url = m.url; if (!url) continue;
    if (m.type === 'photo') url = url.replace(/(\?.*)?$/, '?name=orig');
    const ext = m.type === 'photo' ? (/\.(png|webp)/.exec(m.url)?.[1] || 'jpg') : 'mp4';
    const res = await fetch(url, { signal: ctrl.signal }).catch(() => null);
    if (!res?.ok) continue;
    const name = `${(t.author?.screen_name || 'x')}_${id}_${++n}.${ext}`;
    fs.writeFileSync(path.join(job.dir, name), Buffer.from(await res.arrayBuffer()));
    if (m.thumbnail_url && m.type !== 'photo') { const th = await fetch(m.thumbnail_url).catch(() => null); if (th?.ok) fs.writeFileSync(path.join(job.dir, name.replace(/\.mp4$/, '.jpg')), Buffer.from(await th.arrayBuffer())); }
    job.progress = Math.round(n / media.length * 95); changed(job);
  }
  return { error: n ? '' : media.length ? 'Its media could not be downloaded.' : 'This post has no photos or videos.' };
}

async function runTool(job, which, ctrl) {
  if (which === 'fx') return runFx(job, ctrl);
  const audio = which === 'audio';
  const file = which === 'gallery' ? tools.gallerydl() : tools.ytdlp();
  const args = which === 'gallery' ? galleryArgs(job) : ytdlpArgs(job, audio);
  job.tool = which === 'gallery' ? 'gallery-dl' : 'yt-dlp';
  let errorLine = '';
  let items = 0;
  const code = await tools.run(file, args, {
    signal: ctrl.signal,
    onLine: (line, isErr) => {
      job.log.push(line.slice(0, 400)); if (job.log.length > 200) job.log.shift();
      if (line.startsWith('GRAB|')) {
        const [, p, speed, eta] = line.split('|');
        job.progress = items > 1 ? job.progress : pct(p); job.speed = (speed || '').trim().replace(/^Unknown.*$/, ''); job.eta = (eta || '').trim().replace(/^Unknown.*$/, '');
        throttle(job); return;
      }
      if (line.startsWith('META ')) {
        items++;
        try { const m = JSON.parse(line.slice(5)); if (!job.title) job.title = (m.title || m.fulltitle || m.description || '').replace(/\s+/g, ' ').slice(0, 200); if (!job.author) job.author = m.uploader || m.channel || ''; } catch {}
        changed(job); return;
      }
      if (which === 'gallery' && !isErr && !line.startsWith('#') && fs.existsSync(line.trim())) {
        items++; job.progress = Math.min(95, 10 + items * 8); throttle(job); return;
      }
      if (/ERROR|error:|\[error\]/i.test(line)) errorLine = line.replace(/^.*?ERROR:\s*/, '').replace(/^(\[[^\]]*\]\s*)+/, '').replace(/^[\w-]+:\s*/, '').replace(/^'(.*)'$/, '$1').trim();
    },
  });
  return { code, error: errorLine };
}

let lastEmit = new Map();
function throttle(job) { const t = Date.now(); if (t - (lastEmit.get(job.id) || 0) > 250) { lastEmit.set(job.id, t); changed(job); } }

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '.previews') out.push(...walk(p)); }
    else out.push(p);
  }
  return out;
}

async function collect(job) {
  const all = walk(job.dir).filter(p => !/\.(part|ytdl|tmp|json|txt|description)$/i.test(p));
  const media = all.filter(p => typeOf(p) !== 'other');
  const base = p => p.replace(/\.[^.]+$/, '');
  const videoBases = new Set(media.filter(p => typeOf(p) !== 'image').map(base));
  const files = [];
  const previews = path.join(job.dir, '.previews');
  for (const p of media.sort()) {
    const type = typeOf(p);
    // yt-dlp's thumbnail next to a video/audio file is its poster, not an item of its own
    if (type === 'image' && videoBases.has(base(p))) continue;
    const f = { name: path.basename(p), path: p, type, size: fs.statSync(p).size, poster: '' };
    const thumb = ['.jpg', '.webp', '.png'].map(x => base(p) + x).find(x => x !== p && fs.existsSync(x));
    if (type !== 'image' && thumb) f.poster = thumb;
    else if (type === 'video' || (type === 'image' && f.size > 400 * 1024 && !/\.gif$/i.test(p))) {
      fs.mkdirSync(previews, { recursive: true });
      const out = path.join(previews, path.basename(p) + '.jpg');
      if (!fs.existsSync(out)) {
        const args = type === 'video' ? ['-y', '-ss', '1', '-i', p, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', out] : ['-y', '-i', p, '-vf', 'scale=640:-2', '-q:v', '4', out];
        await tools.run(tools.ffmpeg(), args);
        if (!fs.existsSync(out) && type === 'video') await tools.run(tools.ffmpeg(), ['-y', '-i', p, '-frames:v', '1', '-vf', 'scale=640:-2', out]);
      }
      if (fs.existsSync(out)) f.poster = out;
    }
    files.push(f);
  }
  return files;
}

function titleFromInfo(job) {
  // gallery-dl's info.json: tweet text, post caption or title
  for (const p of walk(job.dir).filter(p => /info\.json$/i.test(p))) {
    const m = readJson(p, {});
    const t = m.content || m.description || m.title || m.caption || m.text || '';
    if (!job.title && t) job.title = String(typeof t === 'string' ? t : t.text || '').replace(/\s+/g, ' ').slice(0, 200);
    const a = m.author?.nick || m.author?.name || m.user?.name || m.username || m.owner?.username || m.uploader || '';
    if (!job.author && a) job.author = String(a);
  }
}

const NEEDS_LOGIN = /log ?in|sign ?in|cookies|authenticat|private|rate.?limit|blocked|sensitive|nsfw|authoriz|401|403|checkpoint|age.restricted|confirm your age/i;

async function runJob(job) {
  const ctrl = new AbortController();
  running.set(job.id, ctrl);
  Object.assign(job, { status: 'running', progress: 0, error: '', hint: '', speed: '', eta: '' });
  changed(job);
  try {
    if (!tools.status().ytdlp.ready || !tools.status().gallerydl.ready) await tools.ensure({ update: false });
    job.url = await resolveShort(job.url); job.site = siteName(job.url); job.host = hostOf(job.url);
    fs.mkdirSync(job.dir, { recursive: true });
    const isX = /(^|\.)x\.com$/.test(job.host) && /\/status\/\d+/.test(job.url);
    const order = job.kind === 'audio' ? ['audio']
      : isX ? (job.kind === 'images' ? ['fx', 'gallery'] : ['fx', 'video', 'gallery'])
      : job.kind === 'images' ? ['gallery'] : job.kind === 'video' ? ['video'] : imageFirst(job.url) ? ['gallery', 'video'] : ['video', 'gallery'];
    const errors = [];
    for (const which of order) {
      if (ctrl.signal.aborted) break;
      const { error } = await runTool(job, which, ctrl);
      if (error) errors.push(error);
      if (walk(job.dir).some(p => typeOf(p) !== 'other' && !/\.part$/.test(p))) break;
    }
    if (ctrl.signal.aborted) { job.status = 'canceled'; return; }
    titleFromInfo(job);
    job.files = await collect(job);
    if (job.files.length) {
      job.status = 'done'; job.progress = 100; job.error = '';
    } else {
      job.status = 'error';
      // the most useful reason: one that says the post needs a login, else the first tool's
      job.error = errors.find(e => NEEDS_LOGIN.test(e)) || errors[0] || 'Nothing to download was found at this link.';
      if (NEEDS_LOGIN.test(job.error)) job.hint = 'This post needs you signed in. In Settings, pick the browser you are logged in with (Firefox works best on Windows) or a cookies.txt file, then retry.';
    }
  } catch (e) {
    job.status = 'error'; job.error = String(e?.message || e);
  } finally {
    job.speed = ''; job.eta = ''; job.finishedAt = Date.now();
    running.delete(job.id); lastEmit.delete(job.id);
    changed(job); pump();
  }
}

export const start = () => pump();
