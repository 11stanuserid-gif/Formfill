// Result card image without Chromium (2026-12-15, user request).
//
// When Chromium is OFF (proxy-only mode), the result screenshot cannot
// be rendered by a browser. This draws the same branded Gold Drop card
// as a PNG with pureimage (pure JS, no native deps, negligible RAM).
// Admin panel controls it: Keys -> Result Image ON/OFF
// (config RESULT_IMAGE, default ON).
const fs = require('fs');
const path = require('path');
const PImage = require('pureimage');

let fontsLoaded = false;
function ensureFonts() {
  if (fontsLoaded) return;
  const bold = PImage.registerFont(path.join(__dirname, '..', 'assets', 'DejaVuSans-Bold.ttf'), 'CardBold');
  const regular = PImage.registerFont(path.join(__dirname, '..', 'assets', 'DejaVuSans.ttf'), 'CardRegular');
  bold.loadSync();
  regular.loadSync();
  fontsLoaded = true;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

// data: { title, isWin, code, rows: [[label, value], ...], foot }
async function renderResultCardPng(data, outPath) {
  ensureFonts();
  const W = 720;
  const rows = (data.rows || []).filter((r) => r[1]);
  const H = 430 + rows.length * 62 + (data.code ? 150 : 0);
  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');

  // Background teal gradient (vertical bands)
  for (let y = 0; y < H; y += 4) {
    const t = y / H;
    const r = Math.round(10 + t * 6);
    const g = Math.round(124 - t * 30);
    const b = Math.round(123 - t * 20);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(0, y, W, 4);
  }

  // White card
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, 36, 36, W - 72, H - 72, 28);
  ctx.fill();

  ctx.textAlign = 'center';
  // Logo
  ctx.fillStyle = '#0e7c7b';
  ctx.font = '44pt CardBold';
  ctx.fillText('GOLD DROP', W / 2, 118);
  ctx.fillStyle = '#8a6d00';
  ctx.font = '17pt CardBold';
  ctx.fillText('G O L D   D H A M A K A   •   R E S U L T', W / 2, 152);

  // Title (strip emoji — font has none)
  const title = String(data.title || 'THANK YOU!')
    .replace(/[^\x20-\x7E]/g, '').trim() || 'THANK YOU!';
  ctx.fillStyle = data.isWin ? '#0a7d33' : '#112233';
  ctx.font = title.length > 24 ? '27pt CardBold' : '32pt CardBold';
  ctx.fillText(title, W / 2, 216);

  // Divider
  ctx.fillStyle = '#eeeeee';
  ctx.fillRect(76, 244, W - 152, 2);

  // Rows
  let y = 300;
  for (const [label, value] of rows) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#888888';
    ctx.font = '20pt CardBold';
    ctx.fillText(label, 80, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#112233';
    ctx.font = '21pt CardBold';
    let v = String(value);
    while (ctx.measureText(v).width > 340 && v.length > 4) v = v.slice(0, -2);
    ctx.fillText(v, W - 80, y);
    ctx.fillStyle = '#f0f0f0';
    ctx.fillRect(76, y + 16, W - 152, 2);
    y += 62;
  }

  // Code box
  if (data.code) {
    y += 8;
    ctx.fillStyle = '#fff8dc';
    roundRect(ctx, 76, y, W - 152, 118, 16);
    ctx.fill();
    ctx.strokeStyle = '#d4a017';
    ctx.lineWidth = 3;
    roundRect(ctx, 76, y, W - 152, 118, 16);
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#8a6d00';
    ctx.font = '16pt CardBold';
    ctx.fillText('Y O U R   C O D E', W / 2, y + 38);
    ctx.fillStyle = '#112233';
    ctx.font = '36pt CardBold';
    ctx.fillText(String(data.code), W / 2, y + 92);
    y += 118;
  }

  // Footer
  ctx.textAlign = 'center';
  ctx.fillStyle = '#0e7c7b';
  ctx.font = '21pt CardBold';
  ctx.fillText(data.foot || '', W / 2, y + 52);

  await PImage.encodePNGToStream(img, fs.createWriteStream(outPath));
  return outPath;
}

module.exports = { renderResultCardPng };
