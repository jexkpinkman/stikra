# Stikra

Collect stickers and photos from TikTok comments and turn them into
WhatsApp stickers.

Paste a public TikTok video link and Stikra scans every comment and
reply, gathering comment stickers (animation preserved) and comment
photos. From there you can:

- send the stickers to your WhatsApp number through a companion bot,
  arriving as real stickers you can add to favorites;
- download them yourself as 512×512 WebP images (single file or ZIP);
- share an animated sticker to WhatsApp as a moving GIF.

Live at https://stc.jexkcode.web.id

Stikra is an independent tool and is not affiliated with TikTok,
ByteDance, WhatsApp, or Meta. Only public videos with open comments
can be scanned.

## Run locally

```bash
npm install
npx vercel dev
```

## Configuration

Server-side environment variables:

- `STIKRA_BOT_SECRET` — shared secret the companion bot uses to poll
  the delivery queue.
- Blob storage credentials for the delivery queue.

## License

MIT
