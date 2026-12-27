import sharp from 'sharp';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Download one sticker as a WhatsApp-ready 512x512 WebP (for videos with <3 stickers).
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const { url } = req.body || {};
    if (!url || !/^https:\/\//.test(url)) return res.status(400).json({ error: 'Belum ada stiker yang dipilih.' });
    const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://www.tiktok.com/' } });
    if (!r.ok) return res.status(502).json({ error: 'Stiker itu sudah tidak bisa diunduh. Pindai ulang dulu.' });
    const buf = Buffer.from(await r.arrayBuffer());
    const bg = { r: 0, g: 0, b: 0, alpha: 0 };
    let out = null;
    for (const q of [70, 50, 35, 25]) {
      out = await sharp(buf, { animated: true })
        .resize(512, 512, { fit: 'contain', background: bg, kernel: 'cubic' })
        .webp({ quality: q, effort: 2, loop: 0 })
        .toBuffer();
      if (out.length <= 500 * 1024) break;
    }
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Content-Disposition', 'attachment; filename="sticker.webp"');
    return res.send(out);
  } catch (e) {
    return res.status(500).json({ error: 'Stiker itu gagal diubah. Coba stiker lain.' });
  }
}
