// Finds links in any pasted text and turns share/mirror links into the canonical post URL.

const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]}]+|\b(?:www\.)?(?:x|twitter|instagram|tiktok|youtube|youtu|reddit|pinterest|threads|facebook|fb|vimeo|bsky|tumblr|imgur|soundcloud)\.(?:com|be|net|app|it)\/[^\s<>"'`)\]}]+/gi;

// Mirror / embed-fixer hosts people paste instead of the real one.
const MIRRORS = {
  'fxtwitter.com': 'x.com', 'vxtwitter.com': 'x.com', 'fixupx.com': 'x.com', 'fixvx.com': 'x.com', 'twittpr.com': 'x.com',
  'nitter.net': 'x.com', 'mobile.twitter.com': 'x.com', 'twitter.com': 'x.com', 'mobile.x.com': 'x.com',
  'ddinstagram.com': 'www.instagram.com', 'instagramez.com': 'www.instagram.com', 'kkinstagram.com': 'www.instagram.com', 'instagram.com': 'www.instagram.com', 'm.instagram.com': 'www.instagram.com',
  'vxtiktok.com': 'www.tiktok.com', 'tnktok.com': 'www.tiktok.com', 'm.tiktok.com': 'www.tiktok.com',
  'rxddit.com': 'www.reddit.com', 'vxreddit.com': 'www.reddit.com', 'old.reddit.com': 'www.reddit.com', 'm.reddit.com': 'www.reddit.com',
  'm.youtube.com': 'www.youtube.com', 'music.youtube.com': 'music.youtube.com',
};

// Query keys that only track the share and never pick the post.
const TRACKING = /^(utm_\w+|igsh|igshid|s|t|si|ref|ref_src|ref_url|feature|share_id|_r|_t|is_from_webapp|sender_device|sender_web_id|web_id|mibextid|rdid|share_app_id|share_link_id|tt_from|u_code|preview_pb|checksum|sec_uid|sec_user_id|share_item_id|timestamp|user_id|lang|context|embed_source|from)$/i;

export function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }

export function normalize(raw) {
  let s = String(raw).trim().replace(/[.,;:!?…]+$/, '');
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u; try { u = new URL(s); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const to = MIRRORS[host] || MIRRORS['www.' + host];
  if (to) u.hostname = to;
  // youtube.com/shorts/ID and youtu.be/ID keep their path; watch?v= keeps v (and list only when there is no v).
  const keep = new URLSearchParams();
  for (const [k, v] of u.searchParams) {
    if (TRACKING.test(k)) {
      // YouTube's t= is a start time, not tracking
      if (k === 't' && /youtu/.test(u.hostname)) keep.set(k, v);
      continue;
    }
    keep.set(k, v);
  }
  u.search = keep.toString();
  u.hash = '';
  // x.com/user/status/123/photo/1 and /video/1 point to the same post
  if (/(^|\.)x\.com$/.test(u.hostname)) u.pathname = u.pathname.replace(/^(\/[^/]+\/status\/\d+).*$/, '$1').replace(/^\/i\/web(\/status\/\d+).*$/, '/i$1');
  return u.toString();
}

/** All distinct links in a pasted text, normalized. */
export function extractLinks(text) {
  const out = [];
  for (const m of String(text || '').matchAll(URL_RE)) {
    const n = normalize(m[0]);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

// Short links that hide the real post: resolved before choosing a tool.
const SHORT = /^(t\.co|bit\.ly|tinyurl\.com|vm\.tiktok\.com|vt\.tiktok\.com|pin\.it|redd\.it|on\.soundcloud\.com|fb\.watch|lnkd\.in|buff\.ly|ow\.ly|shorturl\.at|dlvr\.it|is\.gd|goo\.gl)$/i;

export async function resolveShort(url) {
  const h = hostOf(url);
  const shareLike = SHORT.test(h) || /instagram\.com\/share\//.test(url) || /facebook\.com\/share\//.test(url) || /reddit\.com\/r\/[^/]+\/s\//.test(url);
  if (!shareLike) return url;
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10000), headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' } });
    let final = res.url;
    // t.co answers with a meta refresh page instead of a redirect
    if (hostOf(final) === hostOf(url)) {
      const body = await res.text();
      const m = body.match(/URL=([^"'>\s]+)/i) || body.match(/<title>(https?:\/\/[^<]+)<\/title>/i);
      if (m) final = m[1];
    }
    return normalize(final) || url;
  } catch { return url; }
}

// Hosts where a post is mostly pictures (or a mix): gallery-dl first, it gets images and videos alike.
export function imageFirst(url) {
  const h = hostOf(url);
  if (/instagram\.com$/.test(h)) return /\/p\/|\/stories\//.test(url);
  return /(pinterest\.|imgur\.com|flickr\.com|deviantart\.com|artstation\.com|tumblr\.com|danbooru|gelbooru|pixiv\.net|behance\.net|dribbble\.com|unsplash\.com|500px\.com|weibo\.com|bsky\.app|vsco\.co|patreon\.com|kemono|civitai\.com|wallhaven\.cc)/i.test(h);
}

export function siteName(url) {
  const h = hostOf(url);
  const names = { 'x.com': 'X', 'instagram.com': 'Instagram', 'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'music.youtube.com': 'YouTube Music', 'tiktok.com': 'TikTok', 'reddit.com': 'Reddit', 'pinterest.com': 'Pinterest', 'threads.net': 'Threads', 'facebook.com': 'Facebook', 'vimeo.com': 'Vimeo', 'bsky.app': 'Bluesky', 'soundcloud.com': 'SoundCloud', 'twitch.tv': 'Twitch', 'linkedin.com': 'LinkedIn' };
  return names[h] || h;
}
