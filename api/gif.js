import sharp from 'sharp';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Convert one animated sticker to GIF so it keeps moving when shared to WhatsApp.
// Static stickers/photos become a 1-frame GIF (still shareable).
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
    // Shrink until the GIF stays share-friendly (< ~2 MB).
    for (const [size, colours] of [[512, 256], [448, 192], [384, 128], [320, 96], [256, 64]]) {
      out = await sharp(buf, { animated: true })
        .resize(size, size, { fit: 'contain', background: bg, kernel: 'cubic' })
        .gif({ loop: 0, colours, dither: 0 })
        .toBuffer();
      if (out.length <= 2 * 1024 * 1024) break;
    }
    const meta = await sharp(out, { animated: true }).metadata();
    res.setHeader('Content-Type', 'image/gif');
    res.setHeader('Content-Disposition', 'attachment; filename="sticker.gif"');
    res.setHeader('X-Gif-Frames', String(meta.pages || 1));
    return res.send(out);
  } catch (e) {
    return res.status(500).json({ error: 'Stiker itu gagal diubah jadi GIF. Coba stiker lain.' });
  }
}
