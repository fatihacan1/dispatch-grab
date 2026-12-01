// The two downloaders (yt-dlp for video/audio, gallery-dl for images and mixed posts) and ffmpeg.
// Downloaded on first run into bin/ and kept current, so nothing has to be installed by hand.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BIN = path.join(ROOT, 'bin');
const WIN = process.platform === 'win32';
const exe = n => path.join(BIN, WIN ? `${n}.exe` : n);

const SOURCES = {
  'yt-dlp': WIN ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe' : process.platform === 'darwin' ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos' : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
  // gallery-dl's own releases carry no binaries any more; its build repo publishes them daily
  'gallery-dl': `https://github.com/gdl-org/builds/releases/latest/download/gallery-dl_${WIN ? 'windows.exe' : process.platform === 'darwin' ? 'macos' : 'linux'}`,
};

export const ffmpeg = () => ffmpegStatic;
export const ytdlp = () => exe('yt-dlp');
export const gallerydl = () => exe('gallery-dl');

const state = { 'yt-dlp': { ready: false, version: '' }, 'gallery-dl': { ready: false, version: '' }, error: '' };
export const status = () => ({ ytdlp: state['yt-dlp'], gallerydl: state['gallery-dl'], ffmpeg: { ready: !!ffmpegStatic && fs.existsSync(ffmpegStatic) }, error: state.error });

async function download(url, to) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const tmp = to + '.part';
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  fs.renameSync(tmp, to);
  if (!WIN) fs.chmodSync(to, 0o755);
}

const version = file => { try { return spawnSync(file, ['--version'], { encoding: 'utf8', timeout: 30000, windowsHide: true }).stdout.trim().split('\n')[0]; } catch { return ''; } };

/** Makes sure both downloaders exist; updates them when older than a day (sites change often). */
export async function ensure({ update = true } = {}) {
  fs.mkdirSync(BIN, { recursive: true });
  for (const name of ['yt-dlp', 'gallery-dl']) {
    const file = exe(name);
    try {
      const age = fs.existsSync(file) ? Date.now() - fs.statSync(file).mtimeMs : Infinity;
      if (age === Infinity) await download(SOURCES[name], file);
      else if (update && age > 24 * 3600 * 1000) {
        // a failed update keeps the old binary
        try { await download(SOURCES[name], file); } catch { fs.utimesSync(file, new Date(), new Date()); }
      }
      state[name] = { ready: true, version: version(file) };
    } catch (e) { state.error = `${name}: ${e.message}`; state[name] = { ready: false, version: '' }; }
  }
  return status();
}

/** Runs a tool, streams stdout/stderr lines to onLine, resolves with the exit code. */
export function run(file, args, { onLine, signal } = {}) {
  return new Promise(resolve => {
    const child = spawn(file, args, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
    const split = stream => {
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', d => { buf += d; const lines = buf.split(/\r?\n|\r/); buf = lines.pop(); for (const l of lines) if (l.trim()) onLine?.(l, stream === child.stderr); });
      stream.on('end', () => { if (buf.trim()) onLine?.(buf, stream === child.stderr); });
    };
    split(child.stdout); split(child.stderr);
    const kill = () => { if (WIN) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); else child.kill('SIGTERM'); };
    signal?.addEventListener('abort', kill, { once: true });
    child.on('error', e => { onLine?.(String(e.message), true); resolve(-1); });
    child.on('close', code => resolve(code ?? -1));
  });
}
