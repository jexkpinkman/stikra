import crypto from 'crypto';
import { put, list, get } from '@vercel/blob';
import { convertSticker } from './_sticker.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const hits = new Map(); // per-instance rate limit (best effort)

export function normalizeNumber(raw) {
  let n = String(raw || '').replace(/[^\d]/g, '');
  if (n.startsWith('0')) n = '62' + n.slice(1);
  if (!/^\d{9,15}$/.test(n)) return null;
  return n;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const { number, stickers = [], name = 'Sticker Pack' } = req.body || {};
    const num = normalizeNumber(number);
    if (!num) return res.status(400).json({ error: 'Nomor WhatsApp tidak valid. Contoh: 081234567890' });
    const urls = stickers.filter(u => typeof u === 'string' && /^https:\/\//.test(u)).slice(0, 30);
    if (!urls.length) return res.status(400).json({ error: 'Pilih stikernya dulu.' });

    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0] || 'unknown';
    const now = Date.now();
    for (const key of [`ip:${ip}`, `num:${num}`]) {
      const arr = (hits.get(key) || []).filter(t => now - t < 3600e3);
      if (arr.length >= (key.startsWith('ip') ? 20 : 5)) {
        return res.status(429).json({ error: 'Terlalu banyak permintaan. Coba lagi nanti.' });
      }
      arr.push(now); hits.set(key, arr);
    }

    // Max 3 pending jobs per number (checked against stored jobs).
    const existing = await list({ prefix: 'jobs/', limit: 100 });
    let pendingForNum = 0;
    for (const b of existing.blobs.filter(b => b.pathname.endsWith('/job.json'))) {
      try {
        const r = await get(b.pathname, { access: 'private' });
        const j = JSON.parse(await new Response(r.stream).text());
        if (j.number === num && j.status === 'pending' && j.expiresAt > now) pendingForNum++;
      } catch {}
    }
    if (pendingForNum >= 3) return res.status(429).json({ error: 'Masih ada kiriman yang belum sampai ke nomor itu. Tunggu sebentar.' });

    const results = new Array(urls.length).fill(null);
    let next = 0;
    async function worker() {
      while (next < urls.length) {
        const i = next++;
        try {
          const r = await fetch(urls[i], { headers: { 'User-Agent': UA, Referer: 'https://www.tiktok.com/' } });
          if (!r.ok) throw new Error('download');
          results[i] = await convertSticker(Buffer.from(await r.arrayBuffer()));
        } catch { results[i] = null; }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()]);
    const ok = results.filter(Boolean);
    if (!ok.length) return res.status(422).json({ error: 'Stikernya gagal disiapkan. Scan ulang lalu coba lagi.' });

    const id = crypto.randomBytes(9).toString('base64url');
    for (let i = 0; i < ok.length; i++) {
      await put(`jobs/${id}/${i + 1}.webp`, ok[i].data, { access: 'private', contentType: 'image/webp', addRandomSuffix: false });
    }
    const job = {
      id, number: num, name: String(name).slice(0, 40) || 'Sticker Pack',
      count: ok.length, failed: urls.length - ok.length,
      status: 'pending', createdAt: now, expiresAt: now + 24 * 3600e3,
    };
    await put(`jobs/${id}/job.json`, JSON.stringify(job), { access: 'private', contentType: 'application/json', addRandomSuffix: false });
    return res.status(200).json({ ok: true, jobId: id, count: ok.length, failed: job.failed });
  } catch (e) {
    return res.status(500).json({ error: 'Gagal menyiapkan kiriman. Coba lagi.' });
  }
}
