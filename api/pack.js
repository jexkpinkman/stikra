import {convertSticker,convertTray} from './_sticker.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_STICKER = 500 * 1024; // animated
const MAX_STATIC = 100 * 1024; // static stickers have a lower WhatsApp limit
const MAX_TRAY = 50 * 1024;

// --- minimal ZIP writer (store method; WebP is already compressed) ---
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(files) {
  const chunks = []; const central = []; let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name); const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18); local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, f.data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8); cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(f.data.length, 20); cen.writeUInt32LE(f.data.length, 24);
    cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += 30 + name.length + f.data.length;
  }
  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cenBuf, end]);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const { name = 'Sticker Pack', stickers = [], trayData = null, format = 'wastickers' } = req.body || {};
    const urls = stickers.filter(u => typeof u === 'string' && /^https:\/\//.test(u)).slice(0, 30);
    if (urls.length < 3) return res.status(400).json({ error: 'Pilih minimal 3 stiker.' });

    const results = new Array(urls.length).fill(null);
    let firstBuf = null;
    let next = 0;
    async function worker() {
      while (next < urls.length) {
        const i = next++;
        try {
          const r = await fetch(urls[i], { headers: { 'User-Agent': UA, Referer: 'https://www.tiktok.com/' } });
          if (!r.ok) throw new Error('download');
          const buf = Buffer.from(await r.arrayBuffer());
          if (!firstBuf) firstBuf = buf;
          results[i] = await convertSticker(buf);
        } catch { results[i] = null; }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()]);
    const files = []; const failed = []; const metaStickers = [];
    // WhatsApp packs must be all-animated or all-static, never mixed:
    // keep the majority kind, drop the rest and report them.
    const ok = results.map((r, i) => ({ r, i })).filter(x => x.r);
    const animCount = ok.filter(x => x.r.animated).length;
    const wantAnimated = animCount >= ok.length - animCount;
    results.forEach((out, i) => {
      if (!out || out.animated !== wantAnimated) { failed.push(i + 1); return; }
      const fname = `${metaStickers.length + 1}.webp`;
      files.push({ name: fname, data: out.data });
      metaStickers.push({ image_file: fname, emojis: ['😀'] });
    });
    if (metaStickers.length < 3) {
      return res.status(422).json({ error: 'Terlalu banyak stiker yang gagal diubah. Pilih stiker lain lalu coba lagi.', failed });
    }

    let trayBuf = null;
    if (trayData && typeof trayData === 'string' && trayData.startsWith('data:image/')) {
      trayBuf = Buffer.from(trayData.split(',')[1] || '', 'base64');
    }
    const tray = await convertTray(trayBuf && trayBuf.length ? trayBuf : firstBuf);
    files.unshift({ name: 'tray.png', data: tray });

    const packName = String(name).slice(0, 40) || 'Sticker Pack';
    const contents = {
      android_play_store_link: '', ios_app_store_link: '',
      sticker_packs: [{
        identifier: 'stikra-' + Date.now().toString(36),
        name: packName, publisher: 'Stikra',
        tray_image_file: 'tray.png',
        publisher_email: '', publisher_website: '', privacy_policy_website: '', license_agreement_website: '',
        image_data_version: '1', avoid_cache: false, animated_sticker_pack: wantAnimated,
        stickers: metaStickers,
      }],
    };
    if (format === 'zip') {
      files.push({ name: 'contents.json', data: Buffer.from(JSON.stringify(contents, null, 2)) });
    } else {
      // .wastickers: the pack format Sticker Maker / Sticker.ly import.
      // Plain ZIP holding title.txt, author.txt, tray.png and 1.webp..N.webp.
      files.push({ name: 'title.txt', data: Buffer.from(packName) });
      files.push({ name: 'author.txt', data: Buffer.from('Stikra') });
    }
    if (failed.length && format === 'zip') {
      files.push({ name: 'failed.txt', data: Buffer.from(`These selected stickers could not be converted under the WhatsApp size limit and were left out: ${failed.join(', ')}\n`) });
    }

    const zipBuf = zip(files);
    const ext = format === 'zip' ? 'zip' : 'wastickers';
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${packName.replace(/[^\w\- ]+/g, '').trim() || 'sticker-pack'}.${ext}"`);
    res.setHeader('X-Failed-Count', String(failed.length));
    res.setHeader('X-Sticker-Count', String(metaStickers.length));
    return res.status(200).send(zipBuf);
  } catch (e) {
    return res.status(500).json({ error: 'Paket gagal dibuat. Coba lagi.' });
  }
}
