const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BUDGET_MS = 45000; // stay inside the 60s function limit
const TARGET = 100000; // scan everything; per-request budget + continuation state handles big videos
const PAGE = 50;

function pick(o) {
  if (!o) return null;
  if (typeof o === 'string') return o;
  if (Array.isArray(o.url_list) && o.url_list[0]) return o.url_list[0];
  const r = o.high_resolution_url || o.mid_resolution_url || o.low_resolution_url;
  return r && r.url_list && r.url_list[0] ? r.url_list[0] : null;
}

async function resolveId(input) {
  const m = String(input).match(/\/video\/(\d{6,})/) || String(input).match(/[?&](?:aweme_id|item_id|video_id)=(\d{6,})/);
  if (m) return m[1];
  let url = String(input).trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
  const finalUrl = r.url || '';
  const m2 = finalUrl.match(/\/video\/(\d{6,})/) || finalUrl.match(/[?&](?:aweme_id|item_id|video_id)=(\d{6,})/);
  if (m2) return m2[1];
  const html = await r.text().catch(() => '');
  const m3 = html.match(/"aweme_id"\s*:\s*"(\d{6,})"/) || html.match(/\/video\/(\d{6,})/);
  return m3 ? m3[1] : null;
}

function headers(awemeId) {
  return { 'User-Agent': UA, Referer: `https://www.tiktok.com/@/video/${awemeId}`, Accept: 'application/json' };
}

async function fetchJson(url, awemeId) {
  const r = await fetch(url, { headers: headers(awemeId) });
  if (!r.ok) return null;
  const j = await r.json().catch(() => null);
  return j && j.status_code === 0 ? j : null;
}

function mediaUrl(v) {
  if (!v) return null;
  if (typeof v === 'string') return v;
  return pick(v.play_addr) || pick(v.download_addr) || pick(v.url) || pick(v) ||
    pick(v.video?.play_addr) || pick(v.video?.download_addr) || null;
}
function coverUrl(v) {
  if (!v || typeof v === 'string') return null;
  return pick(v.cover) || pick(v.cover_url) || pick(v.origin_cover) || pick(v.dynamic_cover) ||
    pick(v.video?.cover) || pick(v.poster) || null;
}

function collect(comments, stickers, seen, counts, seenCids) {
  for (const c of comments) {
    if (c.cid) {
      if (seenCids.has(c.cid)) continue;
      seenCids.add(c.cid);
    }
    const author = c.user?.nickname || '';
    const s = c.cmt_sticker_struct;
    if (s) {
      counts[s.id] = (counts[s.id] || 0) + 1;
      if (!seen.has(s.id)) {
        const animated = pick(s.animated_url);
        const still = pick(s.static_url);
        if (animated || still) {
          seen.add(s.id);
          stickers.push({ id: s.id, kind: 'sticker', animated: animated || still, still: still || animated, author });
        }
      }
    }
    // Comment photos (image_list) can become stickers too.
    for (const img of c.image_list || []) {
      const url = img.origin_url?.url_list?.[0] || img.crop_url?.url_list?.[0] || img.url_list?.[0] || mediaUrl(img);
      if (!url) continue;
      const id = 'photo-' + (img.origin_url?.uri || img.uri || url).split('/').pop();
      counts[id] = (counts[id] || 0) + 1;
      if (seen.has(id)) continue;
      seen.add(id);
      stickers.push({ id, kind: 'photo', animated: url, still: url, author });
    }
    // Comment videos / GIFs, whatever field name TikTok uses for them.
    const videoFields = [c.video_list, c.gif_list, c.media_list, c.video ? [c.video] : null, c.gif ? [c.gif] : null];
    for (const list of videoFields) {
      for (const v of list || []) {
        const url = mediaUrl(v);
        if (!url) continue;
        const id = 'video-' + (v?.uri || v?.id || url).toString().split('/').pop().split('?')[0];
        counts[id] = (counts[id] || 0) + 1;
        if (seen.has(id)) continue;
        seen.add(id);
        stickers.push({ id, kind: 'video', animated: url, still: coverUrl(v) || url, author });
      }
    }
    // Embedded preview replies sometimes carry media the reply endpoint misses.
    if (Array.isArray(c.reply_comment) && c.reply_comment.length) {
      collect(c.reply_comment, stickers, seen, counts, seenCids);
    }
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const started = Date.now();
  try {
    const body = req.body || {};
    const { url, awemeId: givenId, state } = body;
    if (!url && !givenId) return res.status(400).json({ error: 'Tempel link video TikTok dulu.' });
    const awemeId = givenId || (await resolveId(url));
    if (!awemeId) return res.status(400).json({ error: 'Link itu sepertinya bukan video TikTok. Cek lagi linknya lalu coba lagi.' });

    const stickers = [];
    const seen = new Set(state?.seenIds || []);
    const seenCids = new Set(state?.seenCids || []);
    const counts = state?.counts || {};
    const target = TARGET;
    let cursor = state?.cursor ?? 0;
    // parents: [{cid,total,cur}] reply threads not fully scanned yet
    let parents = (state?.parents || []).map(p => typeof p === 'string' ? { cid: p, total: 0, cur: 0 } : p);
    const parentIds = new Set(parents.map(p => p.cid));
    let topDone = !!state?.topDone;
    let total = state?.total || 0;
    let emptyRun = state?.emptyRun || 0;
    let scannedTop = 0;
    let scannedReplies = 0;
    let firstPage = !state;

    // Phase 1: top-level comments. TikTok's has_more lies: it flips to 0
    // mid-list while later cursors still return comments (and stickers).
    // Sweep cursors in PAGE steps until past the listed total with an
    // empty page, or 3 empty pages in a row.
    // Overlapping cursors (step 10, count 50): ranking shifts between
    // pages, so non-overlapping sweeps miss comments entirely (proven:
    // a sticker at offset ~x only surfaces on offset-10 cursors).
    while (!topDone && stickers.length < target && Date.now() - started < BUDGET_MS) {
      const batchCursors = firstPage ? [cursor] : Array.from({ length: 8 }, (_, i) => cursor + i * 10);
      const pages = await Promise.all(batchCursors.map(c => fetchJson(
        `https://www.tiktok.com/api/comment/list/?aid=1988&aweme_id=${awemeId}&count=${PAGE}&cursor=${c}`, awemeId)));
      if (!pages.some(Boolean)) {
        if (firstPage && scannedTop === 0) {
          return res.status(502).json({ error: 'Komentar tidak bisa dibaca. Videonya mungkin privat atau komentarnya ditutup.' });
        }
        break;
      }
      firstPage = false;
      let batchComments = 0;
      for (const j of pages) {
        if (!j) continue;
        const comments = j.comments || [];
        if (comments.length && j.total > total) total = j.total;
        scannedTop += comments.length;
        batchComments += comments.length;
        collect(comments, stickers, seen, counts, seenCids);
        for (const c of comments) {
          if ((c.reply_comment_total || 0) > 0 && !parentIds.has(c.cid)) {
            parentIds.add(c.cid);
            parents.push({ cid: c.cid, total: c.reply_comment_total, cur: 0 });
          }
        }
      }
      emptyRun = batchComments ? 0 : emptyRun + 1;
      cursor += batchCursors.length * 10;
      if ((cursor > total + PAGE && emptyRun >= 1) || emptyRun >= 2) topDone = true;
    }

    // Phase 1b: app-style view (aid=1233) lists far more comments than
    // the web view (aid=1988 filters pure-sticker comments out), but
    // strips cmt_sticker_struct/image_list. Use it only to discover
    // reply threads whose parent is invisible on web; the replies
    // themselves are fetched with aid=1988 below so media survives.
    let mobileDone = !!state?.mobileDone;
    let mobileCursor = state?.mobileCursor ?? 0;
    let mobileEmpty = 0;
    while (topDone && !mobileDone && Date.now() - started < BUDGET_MS) {
      const batchCursors = Array.from({ length: 8 }, (_, i) => mobileCursor + i * 10);
      const pages = await Promise.all(batchCursors.map(c => fetchJson(
        `https://www.tiktok.com/api/comment/list/?aid=1233&aweme_id=${awemeId}&count=${PAGE}&cursor=${c}`, awemeId)));
      let batchComments = 0;
      for (const j of pages) {
        if (!j) continue;
        const comments = j.comments || [];
        batchComments += comments.length;
        for (const c of comments) {
          if ((c.reply_comment_total || 0) > 0 && !parentIds.has(c.cid)) {
            parentIds.add(c.cid);
            parents.push({ cid: c.cid, total: c.reply_comment_total, cur: 0 });
          }
        }
      }
      mobileEmpty = batchComments ? 0 : mobileEmpty + 1;
      mobileCursor += batchCursors.length * 10;
      if ((mobileCursor > total + PAGE && mobileEmpty >= 1) || mobileEmpty >= 2) mobileDone = true;
    }

    // Phase 2: replies, parallel batches. Same has_more problem, so sweep
    // each thread until past its reply total with an empty page. Threads
    // cut off by the time budget are re-queued with their cursor.
    while (topDone && mobileDone && stickers.length < target && parents.length && Date.now() - started < BUDGET_MS) {
      const batch = parents.splice(0, 8);
      const results = await Promise.all(batch.map(async (p) => {
        const found = [];
        let scanned = 0;
        let cur = p.cur || 0;
        let empty = 0;
        let done = false;
        while (Date.now() - started < BUDGET_MS) {
          const j = await fetchJson(
            `https://www.tiktok.com/api/comment/list/reply/?aid=1988&aweme_id=${awemeId}&comment_id=${p.cid}&count=${PAGE}&cursor=${cur}`, awemeId);
          if (!j) break;
          const comments = j.comments || [];
          scanned += comments.length;
          found.push(...comments);
          empty = comments.length ? 0 : empty + 1;
          cur += 10; // overlapping cursors, same ranking-shift reason
          if ((cur > Math.max(p.total || 0, PAGE) + PAGE && empty >= 1) || empty >= 3) { done = true; break; }
        }
        return { found, scanned, parent: done ? null : { cid: p.cid, total: p.total, cur } };
      }));
      for (const r of results) {
        scannedReplies += r.scanned;
        collect(r.found, stickers, seen, counts, seenCids);
        if (r.parent) parents.push(r.parent);
      }
      // If the budget ran out mid-batch, unfinished threads are back in
      // parents; stop here so the continuation state carries them.
      if (Date.now() - started >= BUDGET_MS) break;
    }

    const exhausted = topDone && mobileDone && parents.length === 0;
    const nextState = exhausted ? null : {
      cursor, parents, topDone, mobileDone, mobileCursor, total, emptyRun, seenIds: [...seen], seenCids: [...seenCids], counts,
    };
    return res.json({
      awemeId, stickers: stickers.map(s => ({ ...s, count: counts[s.id] || 1 })), counts, totalComments: total,
      scannedTop, scannedReplies, exhausted, hasMore: !exhausted,
      nextState, elapsedMs: Date.now() - started,
    });
  } catch (e) {
    return res.status(500).json({ error: 'Ada masalah saat memindai komentar. Coba lagi.' });
  }
}
