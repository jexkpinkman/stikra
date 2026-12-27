import sharp from 'sharp';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export default async function handler(req, res) {
  try {
    const u = new URL(req.query.u || '');
    if (!/(^|\.)tiktokcdn(-[a-z]+)?\.com$/.test(u.hostname) && !/(^|\.)tiktokcdn\.com$/.test(u.hostname)) {
      return res.status(400).send('Bad image host');
    }
    const r = await fetch(u, { headers: { 'User-Agent': UA, Referer: 'https://www.tiktok.com/' } });
    if (!r.ok) return res.status(502).send('Image unavailable');
    const buf = Buffer.from(await r.arrayBuffer());
    const out = await sharp(buf, { animated: true, page: 0 })
      .resize(256, 256, { fit: 'inside' })
      .webp({ quality: 80 })
      .toBuffer();
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.status(200).send(out);
  } catch {
    return res.status(502).send('Image unavailable');
  }
}
