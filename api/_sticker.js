import sharp from 'sharp';
const MAX_STICKER=500*1024;const MAX_STATIC=100*1024;const MAX_TRAY=50*1024;
export async function convertSticker(buf) {
  const meta = await sharp(buf, { animated: true }).metadata();
  const pages = meta.pages || 1;
  const bg = { r: 0, g: 0, b: 0, alpha: 0 };
  if (pages === 1) {
    // Photos/static stickers become a 2-frame animated WebP so they can
    // share one WhatsApp pack with animated stickers (packs cannot mix).
    const { data } = await sharp(buf)
      .resize(512, 512, { fit: 'contain', background: bg, kernel: 'cubic' })
      .raw().toBuffer({ resolveWithObject: true });
    for (const q of [70, 50, 35, 25]) {
      const frame2 = Buffer.from(data); for (let i = 3; i < frame2.length; i += 4) if (frame2[i] > 0) frame2[i]--; // encoder merges identical frames
      const out = await sharp(Buffer.concat([data, frame2]), { raw: { width: 512, height: 1024, channels: 4, pageHeight: 512 } })
        .webp({ quality: q, effort: 1, delay: [1000, 1000], loop: 0 })
        .toBuffer();
      if (out.length <= MAX_STICKER) return { data: out, animated: true };
    }
    return null;
  }
  if (pages <= 36) {
    for (const q of [65, 45, 30]) {
      const out = await sharp(buf, { animated: true })
        .resize(512, 512, { fit: 'contain', background: bg, kernel: 'cubic' })
        .webp({ quality: q, effort: 1, loop: 0 })
        .toBuffer();
      if (out.length <= (pages>1?MAX_STICKER:MAX_STATIC)) return { data: out, animated: pages > 1 };
    }
    if (pages <= 1) return null;
  }
  // Many frames: drop frames up front so the pack fits WhatsApp's limit.
  const { data } = await sharp(buf, { animated: true })
    .resize(512, 512, { fit: 'contain', background: bg, kernel: 'cubic' })
    .raw().toBuffer({ resolveWithObject: true });
  const frameBytes = 512 * 512 * 4;
  let step = Math.max(2, Math.ceil(pages / 36));
  for (let attempt = 0; attempt < 4; attempt++, step = Math.ceil(step * 1.6)) {
    const frames = []; const delays = [];
    for (let i = 0; i < pages; i += step) {
      frames.push(data.subarray(i * frameBytes, (i + 1) * frameBytes));
      delays.push(Math.min(1000, (meta.delay?.[i] || 100) * step));
    }
    if (frames.length < 2) break;
    for (const q of [55, 38]) {
      const out = await sharp(Buffer.concat(frames), { raw: { width: 512, height: 512 * frames.length, channels: 4, pageHeight: 512 } })
        .webp({ quality: q, effort: 1, delay: delays, loop: 0 })
        .toBuffer();
      if (out.length <= MAX_STICKER) return { data: out, animated: true };
    }
  }
  return null;
}

export async function convertTray(buf) {
  for (const q of [80, 60, 40, 25]) {
    const out = await sharp(buf, { animated: true })
      .resize(96, 96, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9 })
      .toBuffer();
    if (out.length <= MAX_TRAY) return out;
  }
  return sharp(buf).resize(96, 96, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png({ palette: true }).toBuffer();
}

