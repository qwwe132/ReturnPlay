// 앱 아이콘 생성: assets/icon.svg → icon.png(256), icon.ico(16/32/48/256), tray.png(16) + tray@2x.png(32)
//   npx electron scripts/make-icon.cjs
// SVG 를 Electron(Chromium) 캔버스에 크기별로 그려 PNG 로 뽑고, PNG 를 담은 ICO 를 직접 조립한다.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const ASSETS = path.join(__dirname, '..', 'assets');
const ICO_SIZES = [16, 32, 48, 256];

async function render(win, size) {
  const svg = fs.readFileSync(path.join(ASSETS, 'icon.svg'), 'utf8');
  const url = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  const dataUrl = await win.webContents.executeJavaScript(`new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = ${size};
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, ${size}, ${size});
      ok(c.toDataURL('image/png'));
    };
    img.onerror = () => fail(new Error('SVG 로드 실패'));
    img.src = ${JSON.stringify(url)};
  })`);
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

function ico(pngs) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length;
  const entries = pngs.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([head, ...entries, ...pngs.map((p) => p.data)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('data:text/html,<html></html>');
  const pngs = [];
  for (const size of ICO_SIZES) pngs.push({ size, data: await render(win, size) });
  fs.writeFileSync(path.join(ASSETS, 'icon.ico'), ico(pngs));
  fs.writeFileSync(path.join(ASSETS, 'icon.png'), pngs.find((p) => p.size === 256).data);
  fs.writeFileSync(path.join(ASSETS, 'tray.png'), pngs.find((p) => p.size === 16).data);
  fs.writeFileSync(path.join(ASSETS, 'tray@2x.png'), pngs.find((p) => p.size === 32).data);
  console.log(`ok: icon.ico (${ICO_SIZES.join('/')}), icon.png 256, tray.png 16, tray@2x.png 32`);
  app.quit();
});
