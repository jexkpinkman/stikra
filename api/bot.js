import crypto from 'crypto';
import { list, get, put, del } from '@vercel/blob';

// Bot polling endpoint. Header: x-bot-secret must match STIKRA_BOT_SECRET.
//
// Many bots run the same plugin (the owner's and members'), so a job must be
// claimed by exactly ONE bot:
// GET  /api/bot?botId=X    -> atomically claim pending jobs for bot X
//                             (conditional write with ifMatch/etag: if another
//                             bot claimed first, this write fails and the job
//                             is skipped). Claims expire after 2 minutes, so a
//                             bot that dies mid-send releases the job.
// GET  /api/bot?job=ID&i=N&claim=TOKEN -> sticker N, only for the claim owner
// POST /api/bot {id, claim} -> ack, only the claim owner may delete the job
const CLAIM_MS = 2 * 60 * 1000;

async function readJob(pathname) {
  const r = await get(pathname, { access: 'private' });
  if (!r) return null;
  const job = JSON.parse(await new Response(r.stream).text());
  return { job, etag: r.blob?.etag };
}

export default async function handler(req, res) {
  const secret = process.env.STIKRA_BOT_SECRET;
  if (!secret || req.headers['x-bot-secret'] !== secret) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    if (req.method === 'POST') {
      const id = String((req.body || {}).id || '').replace(/[^\w-]/g, '');
      const claim = String((req.body || {}).claim || '');
      if (!id) return res.status(400).json({ error: 'No job id.' });
      const found = await readJob(`jobs/${id}/job.json`).catch(() => null);
      if (found && found.job.claimToken && found.job.claimToken !== claim) {
        return res.status(409).json({ error: 'Job claimed by another bot.' });
      }
      const { blobs } = await list({ prefix: `jobs/${id}/`, limit: 100 });
      if (blobs.length) await del(blobs.map(b => b.url));
      return res.status(200).json({ ok: true, deleted: blobs.length });
    }
    const { job, i, claim, botId } = req.query || {};
    if (job && i) {
      const id = String(job).replace(/[^\w-]/g, '');
      const n = Number(i);
      if (!id || !(n >= 1 && n <= 30)) return res.status(400).json({ error: 'Bad sticker.' });
      const found = await readJob(`jobs/${id}/job.json`).catch(() => null);
      if (!found) return res.status(404).json({ error: 'Job not found.' });
      if (found.job.claimToken && found.job.claimToken !== String(claim || '')) {
        return res.status(409).json({ error: 'Job claimed by another bot.' });
      }
      const r = await get(`jobs/${id}/${n}.webp`, { access: 'private' });
      if (!r) return res.status(404).json({ error: 'Sticker not found.' });
      const buf = Buffer.from(await new Response(r.stream).arrayBuffer());
      res.setHeader('Content-Type', 'image/webp');
      return res.status(200).send(buf);
    }
    const bot = String(botId || '').replace(/[^\w-]/g, '').slice(0, 64) || 'unknown-bot';
    const now = Date.now();
    const { blobs } = await list({ prefix: 'jobs/', limit: 200 });
    const candidates = [];
    for (const b of blobs.filter(b => b.pathname.endsWith('/job.json'))) {
      try {
        const found = await readJob(b.pathname);
        if (!found) continue;
        const j = found.job;
        if (j.expiresAt <= now) {
          const all = await list({ prefix: `jobs/${j.id}/`, limit: 100 });
          if (all.blobs.length) await del(all.blobs.map(x => x.url));
          continue;
        }
        const claimable = j.status === 'pending' ||
          (j.status === 'processing' && (!j.claimExpiresAt || j.claimExpiresAt <= now));
        if (claimable) candidates.push(found);
      } catch {}
    }
    candidates.sort((a, b) => a.job.createdAt - b.job.createdAt);
    const claimed = [];
    for (const { job: j, etag } of candidates.slice(0, 10)) {
      const claimToken = crypto.randomBytes(16).toString('base64url');
      const updated = {
        ...j, status: 'processing', claimedBy: bot, claimToken,
        claimedAt: now, claimExpiresAt: now + CLAIM_MS,
      };
      try {
        // Atomic claim: only succeeds if nobody else wrote since our read.
        await put(`jobs/${j.id}/job.json`, JSON.stringify(updated), {
          access: 'private', contentType: 'application/json',
          addRandomSuffix: false, allowOverwrite: true, ifMatch: etag,
        });
        claimed.push(updated);
      } catch {
        // Another bot claimed it first — skip, do not send.
      }
    }
    return res.status(200).json({ jobs: claimed });
  } catch (e) {
    return res.status(500).json({ error: 'Bot endpoint failed.' });
  }
}
