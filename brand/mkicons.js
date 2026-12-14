// Renders the OraHub mark to the icon files and favicon.ico (PNG-in-ICO). Run in the Playwright image.
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const svg = fs.readFileSync('/b/www/orahub-brand/mark.svg', 'utf8');
  const b = await chromium.launch();
  const p = await b.newPage();
  const out = {};
  for (const s of [16, 32, 48, 180, 192, 512]) {
    await p.setViewportSize({ width: s, height: s });
    await p.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${s}" height="${s}" `)}</body></html>`);
    out[s] = await p.screenshot({ omitBackground: true });
  }
  await b.close();
  fs.mkdirSync('/b/www/assets/frontend', { recursive: true });
  fs.writeFileSync('/b/www/apple-touch-icon.png', out[180]);
  fs.writeFileSync('/b/www/assets/frontend/app-icon-192.png', out[192]);
  fs.writeFileSync('/b/www/assets/frontend/app-icon-512.png', out[512]);
  const sizes = [16, 32, 48];
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let off = head.length;
  sizes.forEach((s, i) => {
    const e = 6 + i * 16;
    head.writeUInt8(s, e); head.writeUInt8(s, e + 1); head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(out[s].length, e + 8); head.writeUInt32LE(off, e + 12); off += out[s].length;
  });
  fs.writeFileSync('/b/www/favicon.ico', Buffer.concat([head, ...sizes.map((s) => out[s])]));
  console.log('icons done');
})();
