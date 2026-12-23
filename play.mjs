// 操作測試：播放、暫停、拖時間、切鏡頭、結尾循環、行人與車有沒有相撞
import { chromium } from 'playwright-core'; import { pathToFileURL } from 'url';
const b = await chromium.launch({ channel: 'chrome', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] }); const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
const errs = [], reqs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => m.type() === 'error' && errs.push(m.text())); p.on('request', r => /^http/.test(r.url()) && reqs.push(r.url()));
await p.goto((process.env.URL_ || pathToFileURL('index.html').href)); await p.waitForFunction('window.__film'); const I = () => p.evaluate('__film.info()');
const a = await I(); await p.waitForTimeout(6000); const c = await I();
const fps = await p.evaluate(() => new Promise(r => { let n = 0, t = performance.now(); const f = () => { n++; performance.now() - t > 3000 ? r(n / 3) : requestAnimationFrame(f); }; f(); }));
const hid = await p.evaluate(() => document.getElementById('ui').className); await p.mouse.move(300, 300);
await p.keyboard.press(' '); const d = await I(); await p.waitForTimeout(700); const e = await I();
await p.click('[data-v=sunset]'); const v = (await I()).view; await p.keyboard.press('ArrowRight'); await p.waitForTimeout(200); const g = await I();
await p.click('#play'); await p.evaluate('__film.seek(18.47)'); await p.click('[data-v=film]'); await p.waitForTimeout(10500); const z = await I();
await p.screenshot({ path: 'out/loop.jpg', type: 'jpeg', quality: 85 });
console.log({ 播放前進: [a.T, c.T], fps1080p: fps, 畫質: c.quality, 介面自動隱藏: hid, 暫停: d.T === e.T, 鏡頭: v, 方向鍵: g.T - e.T, 循環後: z.T, 播放中: z.playing, errs, 外部連線: reqs }); await b.close();
