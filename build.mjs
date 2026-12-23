// 把 src/ 打包成單一 HTML（離線可開）：npm i && node build.mjs
import { buildSync } from 'esbuild'; import fs from 'fs';
const js = buildSync({ entryPoints: ['src/main.js'], bundle: true, minify: true, format: 'iife', write: false, target: 'es2020', charset: 'utf8' }).outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
fs.writeFileSync('index.html', fs.readFileSync('src/index.html', 'utf8').replace('/*BUNDLE*/', () => js)); console.log('index.html', Math.round(fs.statSync('index.html').size / 1024) + ' KB');
