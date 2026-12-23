// 截圖檢查：node shots.mjs view:15.5 view:17 ...（輸出到 out/）
import { chromium } from 'playwright-core'; import fs from 'fs'; import { pathToFileURL } from 'url';
fs.mkdirSync('out', { recursive: true }); const [w, h] = (process.env.SIZE || '1280x720').split('x').map(Number);
const b = await chromium.launch({ channel: 'chrome', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] }); const p = await b.newPage({ viewport: { width: w, height: h } });
p.on('console', m => ['error', 'warning'].includes(m.type()) && console.log(m.type(), m.text().slice(0, 700))); p.on('pageerror', e => console.log('ERR', e.message));
await p.goto((process.env.URL_ || pathToFileURL('index.html').href) + '#pause'); await p.waitForFunction('window.__film', { timeout: 40000 });
for (const a of process.argv.slice(2)) { const [v, t] = a.split(':'); await p.evaluate(([v, t]) => { __film.setView(v); __film.seek(+t); }, [v, t]); await p.waitForTimeout(700); await p.screenshot({ path: `out/${v}-${t}${process.env.TAG || ''}.jpg`, type: 'jpeg', quality: 88 }); }
console.log(JSON.stringify(await p.evaluate('__film.info()'))); await b.close();
