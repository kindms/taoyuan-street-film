// 產生分享預覽圖 og.jpg
import { chromium } from 'playwright-core'; import { pathToFileURL } from 'url';
const b = await chromium.launch({ channel: 'chrome', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] }); const p = await b.newPage({ viewport: { width: 1200, height: 630 } });
await p.goto(pathToFileURL('index.html').href + '#pause'); await p.waitForFunction('window.__film'); await p.addStyleTag({ content: '#ui{display:none}' });
await p.evaluate(() => { __film.setView('church'); __film.seek(17.05); }); await p.waitForTimeout(1200); await p.screenshot({ path: 'og.jpg', type: 'jpeg', quality: 86 }); await b.close();
