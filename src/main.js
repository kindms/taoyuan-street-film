import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// 霧氣：迎光處染上夕陽色、背光處偏冷，越遠越淡，做出一層一層的空氣感
Object.assign(THREE.ShaderChunk, {
  fog_pars_vertex: '#ifdef USE_FOG\nvarying vec3 vFW;\n#endif',
  fog_vertex: '#ifdef USE_FOG\nvFW=(modelMatrix*vec4(transformed,1.)).xyz-cameraPosition;\n#endif',
  fog_pars_fragment: '#ifdef USE_FOG\nuniform vec3 fogColor;uniform float fogDensity;varying vec3 vFW;uniform vec3 uSun,uHor,uBack,uGlow;uniform float uAlt;\n#endif',
  fog_fragment: `#ifdef USE_FOG
    float fdl=length(vFW);vec3 fdv=vFW/fdl;float fh=max(cameraPosition.y+vFW.y*.5,0.);
    float ff=1.-exp(-fogDensity*max(fdl-12.,0.)*exp(-fh*.009));
    float faz=dot(normalize(fdv.xz+1e-5),normalize(uSun.xz));
    vec3 fc=mix(uBack,uHor,smoothstep(-.6,1.,faz))+uGlow*pow(max(dot(fdv,uSun),0.),10.)*.4*smoothstep(-8.,1.,uAlt);
    gl_FragColor.rgb=mix(gl_FragColor.rgb,fc,ff);
  #endif` });

// 座標：-Z ＝ 沿吉昌街往西南西（方位 245 度），+X ＝ 沿國際路往北，單位公尺
const STREET_BEARING = 245, START = 15.5, END = 18.5, SUNSET = 17 + 10 / 60;
const small = Math.min(innerWidth, innerHeight) < 600;
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const rr = (a, b) => a + rnd() * (b - a), pick = a => a[Math.floor(rnd() * a.length)];
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ss = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };

const canvas = document.getElementById('view');
let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' }); }
catch (e) { document.getElementById('fail').hidden = false; throw e; }
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xffffff, 0.0022);
const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);

/* ───── 太陽位置（桃園，12 月 23 日） ───── */
function sunAt(h) {
  const la = 24.989 * Math.PI / 180, de = -23.43 * Math.PI / 180, H = (h - 11.885) * 15 * Math.PI / 180;
  const alt = Math.asin(Math.sin(la) * Math.sin(de) + Math.cos(la) * Math.cos(de) * Math.cos(H));
  const az = Math.PI + Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(la) - Math.tan(de) * Math.cos(la));
  const a = az - STREET_BEARING * Math.PI / 180;
  return { alt: alt * 180 / Math.PI, dir: new THREE.Vector3(Math.sin(a) * Math.cos(alt), Math.sin(alt), -Math.cos(a) * Math.cos(alt)) };
}

// 月亮位置（低精度公式）：2026-12-23 接近滿月，傍晚從吉昌街另一頭升起
function moonAt(h) {
  const r = Math.PI / 180, d = (Date.UTC(2026, 11, 23) / 864e5 - 10957.5) + (h - 8) / 24, S = x => Math.sin(x * r);
  const L0 = 218.316 + 13.176396 * d, M0 = 134.963 + 13.064993 * d, F = 93.272 + 13.22935 * d, D = 297.85 + 12.190749 * d;
  const lon = (L0 + 6.289 * S(M0) + 1.274 * S(2 * D - M0) + .658 * S(2 * D)) * r, lat = 5.128 * S(F) * r, e = 23.44 * r;
  const ra = Math.atan2(Math.sin(lon) * Math.cos(e) - Math.tan(lat) * Math.sin(e), Math.cos(lon)), de = Math.asin(Math.sin(lat) * Math.cos(e) + Math.cos(lat) * Math.sin(e) * Math.sin(lon));
  const H = (280.46 + 360.98564737 * d + 121.289) * r - ra, la = 24.989 * r, alt = Math.asin(Math.sin(la) * Math.sin(de) + Math.cos(la) * Math.cos(de) * Math.cos(H));
  const az = Math.PI + Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(la) - Math.tan(de) * Math.cos(la)), a = az - STREET_BEARING * r;
  return { alt: alt / r, az: (az / r) % 360, dir: new THREE.Vector3(Math.sin(a) * Math.cos(alt), Math.sin(alt), -Math.cos(a) * Math.cos(alt)) };
}

/* ───── 天色關鍵點：依太陽高度 ───── */
const C = h => new THREE.Color(h);
const KEYS = [ // 高度, 天頂, 地平線(迎光), 地平線(背光), 光暈, 陽光色, 陽光強度, 環境光天, 環境光地, 環境強度, 曝光
  [21, '#3a74bd', '#c3d8e4', '#a9c8e0', '#fff0d0', '#fff0d8', 4.2, '#bcd6f2', '#8d8478', 1.5, 0.78],
  [11, '#4279b8', '#ecd9b4', '#b0c8dc', '#ffdf9e', '#ffdca4', 4.4, '#bdd0ea', '#94836f', 1.35, 0.8],
  [5, '#4470ad', '#fbc27a', '#bcbfd0', '#ffb45c', '#ffb768', 4.3, '#b4bfe0', '#95775f', 1.2, 0.86],
  [1, '#405f9f', '#ff9a4c', '#c4a5b9', '#ff7f38', '#ff8a42', 2.8, '#a9add8', '#86624f', 1.1, 0.94],
  [-2, '#33498a', '#f5743f', '#a583a6', '#f5602f', '#ff6a35', 0, '#8f93cc', '#614a4d', 1.0, 1.02],
  [-6, '#1c2b5e', '#b2516a', '#4d4a7c', '#a8405a', '#000000', 0, '#5f68ac', '#35304a', 0.8, 1.1],
  [-10, '#101a40', '#4d3a68', '#232a55', '#46305c', '#000000', 0, '#4d5796', '#3a3444', 0.95, 1.15],
  [-18, '#070c22', '#1f2445', '#161b38', '#181a36', '#000000', 0, '#46508c', '#3d3440', 0.95, 1.18],
].map(k => k.map(v => typeof v === 'string' ? C(v) : v));
const L = { c: Array.from({ length: 11 }, () => new THREE.Color()), n: [] };
function look(alt) {
  let i = 0; while (i < KEYS.length - 2 && alt < KEYS[i + 1][0]) i++;
  const A = KEYS[i], B = KEYS[i + 1], t = clamp((A[0] - alt) / (A[0] - B[0]));
  for (let k = 1; k < 11; k++) typeof A[k] === 'number' ? L.n[k] = A[k] + (B[k] - A[k]) * t : L.c[k].lerpColors(A[k], B[k], t);
}

const U = {
  uZen: { value: L.c[1] }, uHor: { value: L.c[2] }, uBack: { value: L.c[3] }, uGlow: { value: L.c[4] },
  uSun: { value: new THREE.Vector3(0, 1, 0) }, uAlt: { value: 20 }, uLit: { value: 0 }, uChurch: { value: 0 }, uTime: { value: 0 }, uStar: { value: 0 }, uMoon: { value: new THREE.Vector3(0, -1, 0) }, uMoonR: { value: .012 }, uSunR: { value: .0085 }
};

/* ───── 天空 ───── */
const sky = new THREE.Mesh(new THREE.SphereGeometry(1500, 48, 32), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false, uniforms: U,
  vertexShader: 'varying vec3 d;void main(){d=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: `varying vec3 d;uniform vec3 uZen,uHor,uBack,uGlow,uSun;uniform vec3 uMoon;uniform float uAlt,uTime,uStar,uMoonR,uSunR;
  float h(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
  float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
  float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<6;i++){s+=a*n(p);p=mat2(1.6,1.2,-1.2,1.6)*p;a*=.5;}return s;}
  void main(){vec3 v=normalize(d);float y=max(v.y,0.);
   float az=dot(normalize(v.xz+1e-5),normalize(uSun.xz));float side=smoothstep(-.6,1.,az);
   vec3 hor=mix(uBack,uHor,side);
   vec3 c=mix(hor,uZen,pow(smoothstep(0.,.75,y),.62));
   float sd=max(dot(v,uSun),0.);float low=1.-smoothstep(2.,16.,uAlt);float up=smoothstep(-9.,1.,uAlt);
   c+=uGlow*(pow(sd,9.)*.34*low+pow(sd,60.)*.5+pow(sd,420.)*1.2)*up;
   vec2 q=v.xz/(y+.16);
   float f=fbm(q*vec2(1.05,2.3)+vec2(uTime*.006,uTime*.002)+3.1);
   float g=fbm(q*vec2(2.6,6.)+vec2(uTime*.01,0.)+9.);
   float cl=smoothstep(.47,.8,f*.72+g*.32)*smoothstep(.015,.14,y);
   float dens=smoothstep(.6,.95,f*.72+g*.32);
   vec3 day=mix(hor*1.12+.1,vec3(1.05),smoothstep(3.,18.,uAlt));
   vec3 warm=mix(uBack*1.05,uGlow*1.35+uHor*.25,pow(max(az,0.),1.5)*.85+.15);
   vec3 cc=mix(warm,day,smoothstep(4.,17.,uAlt));cc=mix(cc,uZen*1.3+uHor*.18,smoothstep(-3.,-9.,uAlt));
   cc=mix(cc,cc*.68+uZen*.16,dens);
   cc+=uGlow*pow(sd,14.)*.55*up*(1.-dens*.6);
   c=mix(c,cc,cl*.82);
   float sa=length(v-uSun)/uSunR,disc=1.-smoothstep(.97,1.03,sa);float vy=clamp((v.y-uSun.y)/uSunR*.5+.5,0.,1.);
   vec3 lowS=mix(vec3(1.7,.24,.05),vec3(2.6,1.5,.34),smoothstep(0.,.75,vy));
   c=mix(c,mix(lowS,vec3(20.,17.,13.),smoothstep(5.,13.,uAlt)),disc*(1.-cl*.35));
   float ma=length(v-uMoon)/uMoonR,md=1.-smoothstep(.96,1.03,ma);
   if(ma<9.){vec3 mx=normalize(cross(vec3(0,1,0),uMoon)),my=cross(uMoon,mx);vec2 mq=vec2(dot(v-uMoon,mx),dot(v-uMoon,my))/uMoonR;
    float mm=smoothstep(.38,.68,fbm(mq*1.5+4.7))*.42+fbm(mq*6.+1.)*.16;float dusk=smoothstep(2.,-7.,uAlt);
    vec3 mc=mix(vec3(1.05,.86,.6),vec3(1.2,1.12,.96),smoothstep(6.,20.,uMoon.y*57.3))*(1.-mm)*(.94+.1*sqrt(max(0.,1.-ma*ma)));
    c=mix(c,mc,md*(.45+.55*dusk)*(1.-cl*.45));c+=vec3(.75,.7,.62)*pow(max(0.,1.-ma/9.),3.)*.2*dusk*(1.-md);}
   vec2 sp=v.xz/(y+.3)*60.;float st=step(.9965,h(floor(sp)))*smoothstep(.35,0.,length(fract(sp)-.5));
   c+=st*uStar*.8*(1.-cl)*smoothstep(.12,.5,y);
   gl_FragColor=vec4(c,1.);}`
}));
sky.frustumCulled = false; scene.add(sky);

/* ───── 燈光 ───── */
const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(small ? 2048 : 4096);
Object.assign(sun.shadow.camera, { left: -75, right: 75, top: 75, bottom: -45, near: 10, far: 620 });
sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.08;
const hemi = new THREE.HemisphereLight(0xffffff, 0x888888, 1);
scene.add(sun, sun.target, hemi); sun.target.position.set(-8, 0, -14);

/* ───── 貼圖工具 ───── */
const maxAni = renderer.capabilities.getMaxAnisotropy();
function tex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = Math.min(8, maxAni);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t;
}
const R = (g, c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
function speckle(g, w, h, n, a) { for (let i = 0; i < n; i++) { g.fillStyle = `rgba(${rnd() < .5 ? '0,0,0' : '255,255,255'},${rnd() * a})`; g.fillRect(rnd() * w, rnd() * h, rr(1, 4), rr(1, 4)); } }
function tiles(g, w, h, sx, sy, a) { g.strokeStyle = `rgba(60,55,50,${a})`; g.lineWidth = 1; g.beginPath(); for (let x = 0; x <= w; x += sx) { g.moveTo(x, 0); g.lineTo(x, h); } for (let y = 0; y <= h; y += sy) { g.moveTo(0, y); g.lineTo(w, y); } g.stroke(); }

// 立面：一格＝一個開間 × 一層樓；mask 的 R＝玻璃
function facade(draw, o = {}) {
  const S = 512, holes = [];
  const map = tex(S, S, (g, w, h) => draw(g, w, h, (x, y, a, b, c = '#5d9aa0') => { R(g, c, x, y, a, b); holes.push([x, y, a, b]); }));
  const src = map.image.getContext('2d').getImageData(0, 0, S, S).data, at = (x, y) => (y * S + x) * 4;
  const mask = tex(S, S, (g, w, h) => { const im = g.createImageData(w, h); for (let i = 3; i < im.data.length; i += 4) im.data[i] = 255;
    for (const [x, y, a, b] of holes) { const o = at(x + (a * .3 | 0), y + b - 24), c = [src[o], src[o + 1], src[o + 2]]; for (let j = y; j < y + b; j++) for (let i = x; i < x + a; i++) { const k = at(i, j); if (Math.abs(src[k] - c[0]) + Math.abs(src[k + 1] - c[1]) + Math.abs(src[k + 2] - c[2]) < 70) im.data[k] = 255; } } g.putImageData(im, 0, 0); }, false);
  const bump = tex(S, S, (g, w, h) => { R(g, '#ccc', 0, 0, w, h); tiles(g, w, h, 11, 11, .25); for (const q of holes) { R(g, '#fff', q[0] - 6, q[1] + q[3], q[2] + 12, 9); R(g, '#333', ...q); } }, false);
  const m = new THREE.MeshStandardMaterial({ map, bumpMap: bump, bumpScale: 3, vertexColors: true, roughness: .82 });
  const lit = o.church ? U.uChurch : U.uLit;
  m.onBeforeCompile = s => {
    s.uniforms.uTint = { value: new THREE.Color(o.tint || '#ffffff') };
    Object.assign(s.uniforms, { uMask: { value: mask }, uLitX: lit, uDen: { value: o.density ?? .6 }, uZen: U.uZen, uHor: U.uHor, uBack: U.uBack, uGlow: U.uGlow, uSunD: U.uSun, uAltX: U.uAlt, uRef: { value: o.reflect ?? 1 }, uWarm: { value: o.warm ?? .72 } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvWP=(modelMatrix*vec4(position,1.)).xyz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vWP;uniform sampler2D uMask;uniform float uLitX,uDen,uAltX,uRef,uWarm;uniform vec3 uTint,uZen,uSunD;
      float hc(vec2 p){p=fract(p*vec2(.1031,.1130)+.37);p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x*7.13);}`)
      .replace('#include <emissivemap_fragment>', `
      float gl=texture2D(uMask,vMapUv).r;vec2 ce=floor(vMapUv);
      vec3 wn=inverseTransformDirection(normal,viewMatrix),Vw=normalize(vWP-cameraPosition),Rw=reflect(Vw,wn);
      float fr=.3+.7*pow(1.-abs(dot(Vw,wn)),3.);
      float sdr=max(dot(Rw,uSunD),0.);
      vec3 sk=mix(mix(uBack,uHor,smoothstep(-.6,1.,dot(normalize(Rw.xz),normalize(uSunD.xz)))),uZen,smoothstep(0.,.7,Rw.y));
      sk+=uGlow*pow(sdr,30.)*1.2*smoothstep(-2.,2.,uAltX);
      float k=hc(ce),k2=hc(ce+17.3);float on=smoothstep(k,k+.04,uLitX*uDen)*step(.001,uLitX);
      vec3 lc=mix(vec3(.82,.92,1.),vec3(1.,.66,.32),step(k2,uWarm))*(.35+.75*hc(ce+5.1));
      vec2 fu=fract(vMapUv);lc*=.5+.7*smoothstep(.2,.85,fu.y);float k3=hc(ce+41.);
      lc*=k3<.35?.72+.2*sin(fu.x*150.):1.;lc*=k3>.7?mix(.3,1.,smoothstep(k2*.5+.2,k2*.5+.22,fu.y)):1.;lc*=.7+.6*hc(floor(vMapUv*vec2(9.,7.)));
      totalEmissiveRadiance+=gl*(sk*uTint*fr*.72*uRef*(1.-on*.6)+on*lc*1.15);
      diffuseColor.rgb*=mix(1.,.42,gl);`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor=mix(roughnessFactor,.18,texture2D(uMask,vMapUv).r);');
  };
  m.customProgramCacheKey = () => 'facade';
  return m;
}
const FR = '#4e565a';
const M = {};
const podiumDraw = (g, w, h, G) => {
  R(g, '#b5aea7', 0, 0, w, h); tiles(g, w, h, 11, 11, .3); speckle(g, w, h, 500, .07);
  G(46, 74, 420, 352, '#5fb3b4'); g.fillStyle = FR;
  [46, 140, 362, 458].forEach(x => g.fillRect(x, 74, 8, 352)); [74, 158, 418].forEach(y => g.fillRect(46, y, 420, 8));
  R(g, 'rgba(40,30,25,.3)', 46, 66, 420, 9); R(g, 'rgba(255,255,255,.25)', 40, 426, 432, 7);
};
M.podium = facade(podiumDraw, { density: .5, warm: .55, tint: '#a6ece6' });
M.church = facade(podiumDraw, { church: true, density: 1.2, warm: 1, tint: '#a6ece6' });
const aptDraw = base => (g, w, h, G) => {
  R(g, base, 0, 0, w, h); tiles(g, w, h, 16, 9, .16); speckle(g, w, h, 700, .08);
  G(70, 96, 210, 200, '#5b7f86'); R(g, '#d8d6d0', 172, 96, 7, 200); R(g, '#c9c6bf', 62, 88, 226, 8); R(g, 'rgba(30,25,25,.35)', 70, 96, 210, 16);
  G(350, 96, 92, 130, '#5b7f86'); R(g, '#cfccc5', 393, 96, 6, 130);
  R(g, '#d9d8d3', 340, 252, 112, 74); R(g, '#8b8a87', 352, 262, 62, 54); R(g, 'rgba(0,0,0,.25)', 340, 326, 112, 10);
  g.fillStyle = 'rgba(70,60,55,.16)'; for (let i = 0; i < 5; i++) g.fillRect(rr(60, 450), 330, rr(3, 9), rr(60, 170));
};
M.apt = facade(aptDraw('#c4b8ac'), { density: .62 });
M.old = facade((g, w, h, G) => {
  R(g, '#bdb1a3', 0, 0, w, h); tiles(g, w, h, 20, 10, .2); speckle(g, w, h, 900, .1);
  G(40, 90, 432, 230, '#567880'); g.fillStyle = '#c8c5bd'; [40, 146, 254, 362, 466].forEach(x => g.fillRect(x, 90, 7, 230)); g.fillRect(40, 150, 432, 5);
  g.fillStyle = 'rgba(70,70,70,.55)'; for (let x = 40; x < 472; x += 18) g.fillRect(x, 240, 3, 90); R(g, '#77726b', 34, 328, 444, 9);
}, { density: .55 });

const paint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .78 });
const gloss = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .32, metalness: .15 });
const steel = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .3, metalness: .7 });
const lampMat = new THREE.MeshBasicMaterial({ vertexColors: true });
const asphalt = new THREE.MeshStandardMaterial({ roughness: .8, map: tex(512, 512, (g, w, h) => { R(g, '#6f6d6c', 0, 0, w, h); speckle(g, w, h, 9000, .13); g.strokeStyle = 'rgba(35,33,33,.3)'; g.lineWidth = 2; for (let i = 0; i < 5; i++) { g.beginPath(); let x = rnd() * w, y = rnd() * h; g.moveTo(x, y); for (let k = 0; k < 9; k++) g.lineTo(x += rr(-34, 34), y += rr(4, 34)); g.stroke(); } R(g, 'rgba(40,40,42,.22)', 90, 120, 190, 90); }) });
const paving = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .85, map: tex(256, 256, (g, w, h) => { R(g, '#b9aca0', 0, 0, w, h); for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) { g.fillStyle = `rgba(${rnd() < .5 ? '120,80,65' : '240,230,215'},${rnd() * .28})`; g.fillRect(x * 64 + (y % 2) * 32, y * 32, 62, 30); } tiles(g, w, h, 64, 32, .22); }) });

/* ───── 幾何收集器：同材質合併成一個物件 ───── */
const buckets = new Map();
function put(mat, geo, color = '#fff', shadow = true) {
  geo = geo.index ? geo.toNonIndexed() : geo;
  for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'uv'].includes(k)) geo.deleteAttribute(k);
  const n = geo.attributes.position.count, c = new THREE.Color(color), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  if (!buckets.has(mat)) buckets.set(mat, []); buckets.get(mat).push(geo); return geo;
}
const box = (x0, y0, z0, x1, y1, z1) => new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
const pb = (c, ...a) => put(paint, box(...a), c);
const cyl = (x, y0, y1, z, r, r2 = r, s = 20) => new THREE.CylinderGeometry(r2, r, y1 - y0, s).translate(x, (y0 + y1) / 2, z);
// 有立面的盒子：UV 以「開間/樓層」為單位
function fbox(mat, x0, y0, z0, x1, y1, z1, cw, fh, color = '#fff') {
  const g = box(x0, y0, z0, x1, y1, z1).toNonIndexed(), uv = g.attributes.uv, nm = g.attributes.normal, ox = Math.floor(rnd() * 60);
  const nx = Math.max(1, Math.round((x1 - x0) / cw)), nz = Math.max(1, Math.round((z1 - z0) / cw)), ny = Math.max(1, Math.round((y1 - y0) / fh));
  for (let i = 0; i < uv.count; i++) {
    if (Math.abs(nm.getY(i)) > .5) { uv.setXY(i, .01, .01); continue; }
    const side = Math.abs(nm.getX(i)) > .5; uv.setXY(i, uv.getX(i) * (side ? nz : nx) + ox + (side ? 31 : 0), uv.getY(i) * ny + ox);
  }
  put(mat, g, color);
}

/* ───── 招牌 ───── */
const signMats = [];
function sign(text, x, y, z, w, h, o = {}) {
  const px = 110, W = Math.min(2048, Math.round(w * px)), H = Math.min(2048, Math.round(h * px));
  const t = tex(W, H, g => {
    R(g, o.bg || '#d9462f', 0, 0, W, H); if (o.edge) { g.strokeStyle = o.edge; const q = Math.min(W, H); g.lineWidth = q * .05; g.strokeRect(q * .04, q * .04, W - q * .08, H - q * .08); }
    if (o.art) o.art(g, W, H);
    g.fillStyle = o.fg || '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const F = s => g.font = `${o.weight || 900} ${s}px "Noto Sans TC","Microsoft JhengHei","PingFang TC",sans-serif`;
    if (o.vert) { const s = Math.min(W * .74, H * (o.edge ? .83 : .92) / text.length); F(s); [...text].forEach((ch, i) => g.fillText(ch, W / 2, H * .5 + (i - (text.length - 1) / 2) * s * 1.08)); }
    else if (text) { const s = Math.min(H * (o.size || .66), W * .9 / Math.max(1, text.length)); F(s); g.fillText(text, W * (o.cx || .5), H * (o.sub ? .38 : .53)); if (o.sub) { F(s * .5); g.fillText(o.sub, W / 2, H * .78); } }
  });
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  const m = new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0, roughness: .5, side: o.curve ? THREE.DoubleSide : THREE.FrontSide });
  m.userData = { g: o.glow ?? 1, t: rr(16.6, 17.25), day: o.day || 0 }; signMats.push(m);
  const me = new THREE.Mesh(o.curve ? new THREE.CylinderGeometry(o.curve, o.curve, h, 40, 1, true, o.from, o.arc) : new THREE.PlaneGeometry(w, h), m);
  me.position.set(x, y, z); if (o.ry) me.rotation.y = o.ry; scene.add(me);
  if (o.box) { const d = o.box, s = Math.sin(o.ry || 0), c = Math.cos(o.ry || 0); put(paint, new THREE.BoxGeometry(w + .08, h + .08, d).rotateY(o.ry || 0).translate(x - s * (d / 2 + .02), y, z - c * (d / 2 + .02)), '#8a8783'); }
  if (o.both) { const b = me.clone(); const d = (o.box || 0) + .05, s = Math.sin(o.ry || 0), c = Math.cos(o.ry || 0); b.position.x -= s * d; b.position.z -= c * d; b.rotation.y = (o.ry || 0) + Math.PI; scene.add(b); }
  return me;
}

/* ───── 地面 ───── */
{
  const g = new THREE.PlaneGeometry(5000, 5000).rotateX(-Math.PI / 2), uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 500, uv.getY(i) * 500);
  const m = new THREE.Mesh(g, asphalt); m.receiveShadow = true; scene.add(m);
}
const RX = 4.2, RZ = 9; // 吉昌街、國際路的半寬
function walk(sx, sz, z1) { // 帶圓角的人行道街廓
  const s = new THREE.Shape(), r = 4.5, X = RX, Z = RZ, E = 260;
  s.moveTo(X + r, Z); s.lineTo(E, Z); s.lineTo(E, z1); s.lineTo(X, z1); s.lineTo(X, Z + r); s.quadraticCurveTo(X, Z, X + r, Z);
  const g = new THREE.ExtrudeGeometry(s, { depth: .16, bevelEnabled: false, curveSegments: 14 }).rotateX(Math.PI / 2).translate(0, .16, 0).toNonIndexed();
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) { p.setX(i, p.getX(i) * sx); p.setZ(i, p.getZ(i) * sz); uv.setXY(i, p.getX(i) / 2.4, p.getZ(i) / 2.4); }
  if (sx * sz < 0) for (let i = 0; i < p.count; i += 3) for (const at of [p, uv]) { const n = at.itemSize, a = at.array; for (let k = 0; k < n; k++) { const t = a[(i + 1) * n + k]; a[(i + 1) * n + k] = a[(i + 2) * n + k]; a[(i + 2) * n + k] = t; } }
  g.computeVertexNormals(); put(paving, g, '#fff');
}
walk(-1, -1, 400); walk(1, -1, 400); walk(-1, 1, 260); walk(1, 1, 260);
const mark = (c, x0, z0, x1, z1, y = .02) => put(paint, new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, y, (z0 + z1) / 2), c);
const WH = '#dcdad4', YE = '#d9a02c', GR = '#4d9a77';
for (const s of [-1, 1]) {
  const a = s > 0 ? 9.6 : -12.8; mark(GR, a, -RZ, a + 3.2, RZ, .012); for (let z = -8.2; z < 8.4; z += 1.5) mark(WH, a, z, a + 3.2, z + .72);
  const b = s > 0 ? 11.6 : -14.8; mark(GR, -RX, b, RX, b + 3.2, .012); for (let x = -3.9; x < 3.6; x += 1.45) mark(WH, x, b, x + .72, b + 3.2);
  mark(WH, s * 14.4 - .2, s > 0 ? -RZ : 0.3, s * 14.4 + .2, s > 0 ? -0.3 : RZ);
  if (s > 0) mark(WH, -RX + .2, 16.2, RX - .2, 16.6);
  for (const o of [-.16, .16]) { mark(YE, s > 0 ? 15 : -250, o - .07, s > 0 ? 250 : -15, o + .07); }
  for (let x = 17; x < 200; x += 8) for (const z of [-4.5, 4.5]) mark(WH, s > 0 ? x : -x - 4, z - .06, s > 0 ? x + 4 : -x, z + .06);
}
// 路口角落的綠色鋪面與紅線（街景上看得到）
{ const s = new THREE.Shape(); s.absarc(-8.7, -13.5, 4.1, 0, Math.PI / 2, false); s.lineTo(-8.7, -13.5);
  const g = new THREE.ShapeGeometry(s, 16), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setXYZ(i, x, .18, y); }
  const ix = g.index.array; for (let i = 0; i < ix.length; i += 3) [ix[i], ix[i + 1]] = [ix[i + 1], ix[i]]; g.computeVertexNormals(); put(paint, g, '#5aa777'); }
mark('#b8473c', -RX + .1, -380, -RX + .24, -14.8); mark('#b8473c', -RX + .1, 17, -RX + .24, 230); mark(WH, 2.15, -170, 2.25, -21); // 吉昌街：左側紅線、右側機車格
mark('#b8473c', -240, -9.25, -12, -9.1, .172); mark('#b8473c', 12, -9.25, 240, -9.1, .172);

/* ───── 教會大樓 ───── */
const TILE = '#a8a19a', COL = '#cfccc6';
{
  const x0 = -56, x1 = -25, z1 = -14, z0 = -48, sB = 4.7, F = 3.8;
  fbox(M.podium, x0, sB, z0, x1, sB + F * 3, z1, 7.75, F);
  pb(TILE, x0 - .1, sB + F * 3, z0 - .1, x1 + .1, sB + F * 3 + 1, z1 + .1);
  for (let x = x0; x <= x1 + .1; x += 7.75) pb('#b2aba4', x - .45, sB, z1, x + .45, sB + F * 3, z1 + .35);
  for (let k = 0; k < 4; k++) pb('#aea79f', x0, sB + F * k - .22, z1, x1, sB + F * k + .3, z1 + .28);
  // 五樓以上退縮、帶陽台
  const y5 = sB + F * 3 + 1;
  fbox(M.church, x0 + 2, y5, z0 + 2, x1 - 1, y5 + F, z1 - 3.4, 7, F, '#efe8e2');
  fbox(M.apt, x0 + 2, y5 + F, z0 + 2, x1 - 1, y5 + F + 3.3 * 6, z1 - 3.4, 4.6, 3.3, '#d3cdca');
  for (let k = 1; k < 8; k++) { const y = y5 + F + 3.3 * (k - 1); pb('#a59d98', x0 + 3, y - .16, z1 - 3.5, x1 - 9, y + .1, z1 - 2); if (k < 7) pb('#8f8985', x0 + 3, y + .1, z1 - 2.1, x1 - 9, y + 1, z1 - 2); }
  pb('#9a9490', x0 + 1.5, y5 + F + 19.8, z0 + 1.5, x1 - .5, y5 + F + 20.9, z1 - 3);
  pb('#8c8783', -40, y5 + F + 20.9, -34, -31, y5 + F + 25, -24);
  // 騎樓
  pb('#6d6762', x0, 0, z1 - 8.2, x1, sB, z1 - 8); pb('#938d86', x0, sB - .25, z1 - 8, x1, sB, z1);
  for (let x = x0 + 1; x <= x1; x += 7.4) put(paint, cyl(x, 0, sB, z1 - .8, .75), COL);
  // 桃園旌旗教會：藍底白字直式看板，從國際路這一面側向凸出、雙面有字，五樓跨到六樓
  sign('桃園旌旗教會', -26.2, 21, z1 + 1.35, 2, 7.9, { ry: Math.PI / 2, both: 1, vert: 1, bg: '#1b4fa3', fg: '#ffffff', edge: '#dfe8f5', box: .45, glow: 1, day: .25 });
  for (const y of [18, 20.8, 23.6]) pb('#6d6a68', -26.52, y, z1 - 3.4, -26.36, y + .16, z1 + .4);
  // 康是美
  sign('', (x0 + x1) / 2 + 1, sB + .35, z1 + .5, 29, 2, { bg: '#e0673a', box: .6, glow: 1.1, art(g, w, h) { g.fillStyle = '#efece6'; g.beginPath(); g.moveTo(w * .8, 0); g.lineTo(w, 0); g.lineTo(w, h); g.lineTo(w * .74, h); g.fill(); g.fillStyle = '#fff'; g.font = `900 ${h * .62}px "Microsoft JhengHei",sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('康是美', w * .46, h * .53); g.fillStyle = '#e0673a'; g.font = `900 ${h * .4}px Arial,sans-serif`; g.fillText('COSMED', w * .885, h * .53); } });
  sign('', (x0 + x1) / 2, 2.05, z1 - 7.9, 30.5, 3.7, { glow: 1.5, day: .3, art(g, w, h) {
    R(g, '#f5f1e6', 0, 0, w, h); for (let i = 0; i < 16; i++) { const x = i * w / 16; R(g, '#6b5a4c', x, 0, 9, h); for (let r = 0; r < 4; r++) for (let k = 0; k < 13; k++) { g.fillStyle = pick(['#f3f1ea', '#e98a5a', '#8fc3c9', '#5f8fc0', '#fbfaf5', '#e79bb0', '#b9d6a6']); g.fillRect(x + 16 + k * (w / 16 - 22) / 13, h * (.2 + r * .19), (w / 16 - 30) / 13, h * .13); } } R(g, '#8c8379', 0, h * .94, w, h * .06); } });
  // 彩色樓梯
  const RB = ['#c8473e', '#d9763a', '#dfb23c', '#5f9d5a', '#3f8f94', '#4468a8', '#7b5599'];
  for (let i = 0; i < 24; i++) { const y = i * .19, z = -15.4 - i * .3; pb(RB[i % 7], -24.6, y, z - .3, -21.6, y + .19, z); pb('#d6cfc3', -24.6, y + .185, z - .3, -21.6, y + .2, z); }
  pb(TILE, -25.2, 0, -26, -24.6, 9.4, -14.4); pb('#8e8882', -21.6, 0, -24, -21.3, 4, -15.6); pb('#5d5855', -24.6, 4.6, -26, -21.4, 9, -22.8);
  // 圓弧量體與挑高雨遮
  const cx = -17.6, cz = -20, r = 7, yC = 9, dr = (y0, y1, mat, c) => {
    const g = new THREE.CylinderGeometry(r, r, y1 - y0, 56, 1, true).toNonIndexed(), uv = g.attributes.uv; const n = 8, m = Math.max(1, Math.round((y1 - y0) / F)); for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * n + 40, uv.getY(i) * m + 7);
    put(mat, g.translate(cx, (y0 + y1) / 2, cz), c); };
  dr(yC + 1.2, yC + 1.2 + F * 2, M.podium, '#f2ece8'); dr(yC + 1.2 + F * 2, yC + 1.2 + F * 3, M.church, '#f2ece8');
  for (let k = 0; k < 4; k++) put(paint, cyl(cx, yC + 1 + F * k, yC + 1.5 + F * k, cz, r + .22, r + .22, 56), '#aaa39c');
  put(paint, cyl(cx, yC - .1, yC + 1.2, cz, r + .3, r + .3, 56), '#d8d2c4');
  sign('日間照顧中心', cx, yC + .58, cz, 13, 1.35, { curve: r + .42, from: -.45, arc: 1.75, bg: '#f2f0ec', fg: '#2f4152', size: .7, glow: .9 });
  // 圓樓女兒牆與屋頂設備
  put(paint, cyl(cx, yC + 1.2 + F * 3, yC + 2.45 + F * 3, cz, r + .34, r + .34, 64), '#a29b95'); put(paint, cyl(cx, yC + 2.45 + F * 3, yC + 2.65 + F * 3, cz, r + .5, r + .5, 64), '#cfc9c1');
  put(paint, cyl(cx, yC + 2.5 + F * 3, yC + 2.65 + F * 3, cz, r - .3, r - .3, 56), '#8f8c86'); put(steel, cyl(cx - 2.5, yC + 2.65 + F * 3, yC + 4.35 + F * 3, cz - 2, .9, .9, 20), '#c9ced1'); for (const [a, b] of [[0, 2.4], [2.2, 2], [1.2, -2.6], [-1.4, .6]]) { pb('#c6c6c1', cx + a, yC + 2.65 + F * 3, cz + b, cx + a + 1.5, yC + 3.55 + F * 3, cz + b + 1); put(paint, cyl(cx + a + .75, yC + 3.55 + F * 3, yC + 3.61 + F * 3, cz + b + .5, .38), '#4a4d50'); }
  for (const a of [.18, 1.45]) { const x = cx + Math.sin(a) * 5.9, z = cz + Math.cos(a) * 5.9; put(paint, cyl(x, 0, yC, z, .8), COL); for (const y of [3, 6]) put(paint, cyl(x, y, y + .1, z, .86), '#8d8a86'); }
  // 圓弧後方的樓體，沿吉昌街
  fbox(M.podium, -25, 9, -48, -11.6, 9 + F * 4, -26, 6.5, F, '#ece4de'); fbox(M.old, -25, 4.7, -48, -11.6, 9, -26, 4.4, 4.3);
  pb('#7d766f', -25, 0, -48, -14, 4.7, -27); for (let z = -28; z > -48; z -= 5) put(paint, cyl(-12.3, 0, 4.7, z, .42), COL);
  sign('燒肉', -11.3, 5.6, -31, 5, 1.4, { ry: Math.PI / 2, bg: '#2c2624', fg: '#ffb861', box: .3 }); sign('美語', -11.3, 5.6, -39, 5, 1.4, { ry: Math.PI / 2, bg: '#2f6fa8', box: .3 });
  sign('', -13.9, 2, -37, 19, 3.4, { ry: Math.PI / 2, glow: 1.3, day: .25, art: shopArt });
  // 工地三角錐與機車棚旁護欄
  for (const x of [-27, -29.5, -32]) { put(paint, new THREE.ConeGeometry(.2, .75, 12).translate(x, .4, -8.3), '#e2572f'); put(paint, cyl(x, .36, .5, -8.3, .14, .11, 12), '#eee'); }
}
function shopArt(g, w, h) {
  R(g, '#3a312b', 0, 0, w, h); const n = Math.max(2, Math.round(w / h / 1.1));
  for (let i = 0; i < n; i++) { const x = i * w / n, c = pick(['#ffd9a0', '#fff0d4', '#ffe2b0', '#e9f1ee', '#ffc98a']); const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, c); gr.addColorStop(1, '#a87b52'); g.fillStyle = gr; g.fillRect(x + w / n * .05, h * .06, w / n * .9, h * .94);
    for (let k = 0; k < 9; k++) { g.fillStyle = pick(['#5c4334', '#8c5a3c', '#a04a3a', '#4f6a5c', '#30383e']); const a = rr(.03, .16) * w / n; g.fillRect(x + rr(.08, .8) * w / n, h * (1 - rr(.18, .5)), a, h * .5); }
    g.fillStyle = 'rgba(40,30,25,.7)'; g.fillRect(x + w / n * .49, h * .06, w / n * .02, h); }
}

/* ───── 右側社區大樓 ───── */
{
  const x0 = 12, x1 = 40, z1 = -17, z0 = -52, p = 9, f = 3.1;
  fbox(M.apt, x0, p, z0, x1, p + f * 8, z1, 4.6, f, '#efc9b0'); fbox(M.apt, x0, p + f * 8, z0, x1, p + f * 20, z1, 4.6, f, '#eeeae6');
  for (let k = 0; k < 20; k++) { const y = p + f * k, c = k < 8 ? '#cfa088' : '#c4bfbb'; for (const [a, b] of [[14, 20], [30, 37]]) { pb(c, a, y, z1, b, y + 1.05, z1 + 1.1); pb('#8b827c', a, y - .12, z1, b, y, z1 + 1.15); } for (const [a, b] of [[-24, -31], [-38, -46]]) pb(c, x0 - 1.1, y, b, x0, y + 1.05, a); }
  pb('#8f8a88', x0 - .3, p + f * 20, z0, x1 + .3, p + f * 20 + 1.3, z1 + .3); pb('#9a9592', 18, p + f * 20 + 1.3, -40, 30, p + f * 20 + 7, -28);
  // 綠色商場裙樓
  pb('#94776a', x0 - .6, 7.6, z0, x1 + .6, 9, z1 + .8); pb('#3f8a63', x0 + 14, 0, z1 - 2, x1, 7.6, z1 + .4); pb('#7a6052', x0, 4.5, z0, x0 + 14, 7.6, z1);
  pb('#584a42', x0 + 1.5, 0, z0, x0 + 14, 4.5, z1 - 2.4); for (let x = x0 + .7; x < x0 + 15; x += 4.4) pb('#8c7061', x - .5, 0, z1 - 1, x + .5, 4.5, z1);
  for (let z = -22; z > z0; z -= 6) pb('#8c7061', x0, 0, z - .5, x0 + 1, 4.5, z + .5);
  sign('', 19, 2.1, z1 - 2.35, 12.6, 3.7, { glow: 1.4, day: .3, art: shopArt }); sign('', x0 + 1.45, 2.1, -36, 31, 3.7, { ry: -Math.PI / 2, glow: 1.4, day: .25, art: shopArt });
  sign('文具', 16.6, 5.5, z1 + .3, 6.4, 1.5, { bg: '#7cb342', box: .3 }); sign('果汁', 23.2, 5.5, z1 + .3, 5.2, 1.5, { bg: '#2f8f5b', fg: '#ffe98a', box: .3 });
  sign('租售', 32, 5, z1 + .9, 6.4, 4, { bg: '#e8623a', sub: '一樓店面', size: .4, box: .3 }); sign('P', 37.6, 6, z1 + .9, 1.5, 1.5, { bg: '#2c63b8', box: .2 });
  pb('#4a5650', 28.4, 0, z1 + .4, 35.6, 2.8, z1 + .5);
  sign('牛肉麵', x0 - .4, 5.7, -26, 5.4, 1.5, { ry: -Math.PI / 2, bg: '#b8322a', fg: '#ffe9a8', box: .3 }); sign('補習班', x0 - .4, 5.7, -34, 5.4, 1.5, { ry: -Math.PI / 2, bg: '#f0ede6', fg: '#275a9e', box: .3 }); sign('拉麵', x0 - .4, 5.7, -42, 5, 1.5, { ry: -Math.PI / 2, bg: '#2b2523', fg: '#fff', box: .3 });
  // 花台與台階
  pb('#8c8078', 25, .16, -12.8, 39, 1, -12.2); pb('#8c8078', 25, .16, -14.6, 39, 1, -14); for (let i = 0; i < 26; i++) put(paint, new THREE.IcosahedronGeometry(rr(.35, .6), 1).translate(25.6 + i * .5, 1.15, rr(-13.9, -12.9)), pick(['#4d7440', '#5d8347', '#3f6637']));
}

/* ───── 沿街其他房子 ───── */
const NAMES = ['早餐', '眼鏡', '藥局', '便當', '咖啡', '髮廊', '火鍋', '鍋貼', '書局', '水果', '麵包', '洗衣', '豆漿', '鐵板燒', '滷味', '茶飲', '機車行', '五金'];
const SB = [['#c9382d', '#fff'], ['#f1ede2', '#b1352b'], ['#e9b62f', '#3a2a1a'], ['#2d6fae', '#fff'], ['#2f8a5a', '#fff'], ['#efeae0', '#27507f'], ['#d8652e', '#fff'], ['#362c2a', '#ffcf82']];
const TONE = ['#efe0d0', '#e3bfa8', '#e6e3de', '#d6b09c', '#f3eada', '#c9bbb0', '#ead0ba', '#d9dedc'];
function house(ax, a0, a1, face, dir, depth, floors, near) { // ax:'z' 沿吉昌街、'x' 沿國際路
  const f = 3.3, H = 4.4 + floors * f, c = pick(TONE), mat = floors > 6 ? M.apt : pick([M.old, M.apt, M.old]), b = face + dir * depth;
  const [lo, hi] = [Math.min(face, b), Math.max(face, b)], B = (m, y0, y1, l, h, col, cw, fh) => ax === 'z' ? fbox(m, l, y0, a0, h, y1, a1, cw, fh, col) : fbox(m, a0, y0, l, a1, y1, h, cw, fh, col);
  const P = (col, s0, s1, y0, y1, d0, d1) => { const u = face + dir * d0, v = face + dir * d1, l = Math.min(u, v), h = Math.max(u, v); ax === 'z' ? pb(col, l, y0, s0, h, y1, s1) : pb(col, s0, y0, l, s1, y1, h); };
  B(mat, 4.4, H, lo, hi, c, 4.4, f); P('#756c66', a0, a1, 0, 4.4, 3, depth); P(c, a0, a1, H, H + .9, -.15, .3);
  P('#8b827b', a0, a0 + .7, 0, 4.4, 0, .7); P('#8b827b', a1 - .7, a1, 0, 4.4, 0, .7);
  if (floors < 7) for (let k = 1; k < floors; k++) if (rnd() < .6) P('#a39a92', a0 + .6, a1 - .6, 4.4 + f * k - .1, 4.4 + f * k + .95, -1, 0);
  if (rnd() < .7) { const s = rr(a0 + 1, a1 - 4); P('#9fa6a8', s, s + 2, H + .9, H + 2.9, 3, 5); } else P('#7f9187', a0 + .5, a1 - .5, H + .9, H + 3.4, 1.5, depth - 1);
  if (!near) return;
  const mid = (a0 + a1) / 2, w = a1 - a0 - .5, [bg, fg] = pick(SB), n = pick(NAMES), ry = ax === 'z' ? -dir * Math.PI / 2 : dir > 0 ? Math.PI : 0, d = face - dir * .5;
  sign(n, ax === 'z' ? d : mid, 5.1, ax === 'z' ? mid : d, w, 1.4, { ry, bg, fg, box: .35 });
  sign('', ax === 'z' ? face + dir * 2.95 : mid, 2.1, ax === 'z' ? mid : face + dir * 2.95, w - 1, 3.9, { ry, glow: 1.4, day: .22, art: shopArt });
  if (rnd() < .8) { const [b2, f2] = pick(SB), t = pick(NAMES), h = rr(3.2, 5), o = face - dir * 1.3, yy = rr(8, 11); sign(t, ax === 'z' ? o : a1 - .6, yy, ax === 'z' ? a1 - .6 : o, 1.35, h, { ry: ax === 'z' ? 0 : Math.PI / 2, vert: 1, bg: b2, fg: f2, box: .3, both: 1 }); }
}
for (const s of [-1, 1]) { let z = -53; while (z > -330) { const w = rr(7, 14), far = z < -150, fl = Math.floor(far ? rr(2, 5) : rnd() < .3 ? rr(7, 13) : rr(3, 6)); house('z', z - w, z, s * rr(11.4, 12.2), s, 16, fl, z > -135); z -= w + (rnd() < .15 ? 5 : .05); } }
{ let x = -57; while (x > -190) { const w = rr(9, 16); house('x', x - w, x, -14, -1, 18, Math.floor(rr(6, 13)), x > -110); x -= w + .05; } }
{ let x = 58; while (x < 190) { const w = rr(7, 12); house('x', x, x + w, -15, -1, 16, Math.floor(rr(2, 6)), x < 110); x += w + .05; } }
for (let i = 0; i < 90; i++) { const x = rr(-420, 420), z = rr(-560, -250), w = rr(14, 34); if (x + w > -40 - Math.abs(z) * .07 && x < 40 + Math.abs(z) * .03) continue; fbox(M.apt, x, 0, z, x + w, rr(12, Math.abs(x) > 90 ? 62 : 26), z + rr(12, 26), 4.6, 3.2, pick(TONE)); }
for (let i = 0; i < 40; i++) { const s = i % 2 ? 1 : -1, x = s * rr(45, 170), z = rr(-240, -60), w = rr(12, 24); fbox(M.apt, x, 0, z, x + w, rr(12, 40), z + rr(12, 22), 4.6, 3.2, pick(TONE)); }

// 東側（鏡頭這一側）的透天厝與巷弄
for (const s of [-1, 1]) { let x = 12.5; while (x < 190) { const w = rr(5.5, 9); s > 0 ? house('x', x, x + w, 14, 1, 15, Math.floor(rr(2, 5)), x < 70) : house('x', -x - w, -x, 14, 1, 15, x < 50 ? 2 : Math.floor(rr(2, 5)), x < 70); x += w + (rnd() < .12 ? 5 : .05); }
  let z = 30; while (z < 225) { const w = rr(5, 9); house('z', z, z + w, s * rr(11.6, 12.4), s, 13, s < 0 ? 1 : Math.floor(rr(2, 5)), z < 90); z += w + .05; } }
for (let i = 0; i < 70; i++) { const s = i % 2 ? 1 : -1, x = s * rr(28, 190), z = rr(36, 240), w = rr(7, 13), h = rr(8, 17), d = rr(9, 14); fbox(M.old, x, 0, z, x + w, h, z + d, 4.4, 3.3, pick(TONE)); pb(pick(['#8b9a8c', '#a8765f', '#9aa1a4', '#7d8f9a']), x + 1, h, z + 1, x + w - 1.5, h + 2.4, z + d * .7); }
for (let i = 0; i < 260; i++) { const a = rr(-1.15, 1.15), d = rr(520, 1500), x = Math.sin(a) * d, z = -Math.cos(a) * d, w = rr(16, 40), low = x + w > -40 - d * .07 && x < 40 + d * .03; fbox(M.apt, x, 0, z, x + w, low ? rr(7, 13) : rnd() < .16 ? rr(50, 95) : rr(12, 40), z + rr(14, 30), 4.6, 3.2, pick(TONE)); }
// 屋頂雜物：水塔、冷氣、梯間、管線
function roof(x0, z0, x1, z1, y, n) { for (let i = 0; i < n; i++) { const x = rr(x0 + 2, x1 - 3), z = rr(z0 + 2, z1 - 3), k = rnd(); if (k < .35) { put(steel, cyl(x, y + .5, y + 2.4, z, .8, .8, 18), '#c9ced1'); put(steel, new THREE.SphereGeometry(.8, 16, 6, 0, 6.3, 0, 1.57).scale(1, .35, 1).translate(x, y + 2.4, z), '#c9ced1'); } else if (k < .75) { pb('#c6c6c1', x, y, z, x + 1.7, y + 1.1, z + 1.1); put(paint, cyl(x + .85, y + 1.1, y + 1.16, z + .55, .42), '#4a4d50'); } else pb('#8f8e89', x, y + .1, z, x + rr(3, 8), y + .3, z + .25); } }
roof(-55, -47, -26, -18, 38.8, 16); roof(13, -51, 39, -20, 71, 14); roof(-24, -47, -13, -28, 24.2, 7);
pb('#8a9a86', -54, 38.6, -46, -42, 38.75, -20);

/* ───── 植栽 ───── */
const leaf = ['#4f7a3d', '#5f8a45', '#42693a', '#6d9150'];
function tree(x, z, h = 6) { put(paint, cyl(x, 0, h * .6, z, .16, .1, 8), '#6b5443'); for (let i = 0; i < 9; i++) { const g = new THREE.IcosahedronGeometry(rr(.8, 1.35) * h / 6, 2), p = g.attributes.position; for (let k = 0; k < p.count; k++) { const q = 1 + .22 * Math.sin(p.getX(k) * 7 + i) * Math.cos(p.getZ(k) * 8 + p.getY(k) * 6); p.setXYZ(k, p.getX(k) * q, p.getY(k) * q * .85, p.getZ(k) * q); } g.computeVertexNormals(); put(paint, g.translate(x + rr(-1.1, 1.1), h * rr(.62, .98), z + rr(-1.1, 1.1)), pick(leaf)); } }
for (let z = -58; z > -190; z -= rr(12, 18)) { tree(-7.6, z, rr(4.6, 6)); tree(7.8, z - 6, rr(4.6, 6)); }
function palm(x, z, h) {
  put(paint, cyl(x, 0, h, z, .3, .2, 10), '#8f8172'); put(paint, cyl(x, h, h + 1.3, z, .2, .13, 10), '#6d9150');
  for (let i = 0; i < 13; i++) { const a = i / 13 * 6.283 + rnd(), g = new THREE.PlaneGeometry(1, 4, 2, 8).rotateX(-Math.PI / 2).translate(0, 0, 2), p = g.attributes.position, up = rr(.35, 1.1); for (let k = 0; k < p.count; k++) { const s = p.getZ(k) / 4; p.setY(k, Math.sin(s * 2.4) * up * 1.5 - s * s * 2.2 - Math.abs(p.getX(k)) * .5); p.setX(k, p.getX(k) * Math.sin(Math.min(1, s + .12) * 2.9) * 1.1); p.setZ(k, p.getZ(k) * .85); } g.rotateY(a).translate(x, h + 1.1, z); g.computeVertexNormals(); put(leafMat, g, pick(leaf)); }
}
const leafMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .7, side: THREE.DoubleSide });
for (let i = 0; i < 5; i++) palm(43 + i * 3.6, i % 2 ? -13 : -17, rr(8, 10.5));

/* ───── 路燈、電線、號誌、路牌 ───── */
const pools = [], glowTex = tex(128, 128, (g, w) => { const q = g.createRadialGradient(64, 64, 0, 64, 64, 64); q.addColorStop(0, 'rgba(255,255,255,1)'); q.addColorStop(.35, 'rgba(255,255,255,.42)'); q.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = q; g.fillRect(0, 0, w, w); });
const poolMat = (c) => new THREE.MeshBasicMaterial({ map: glowTex, color: c, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0, fog: false });
const lampPool = poolMat('#ffb469'), lampHalo = poolMat('#ffcf98'), shopPool = poolMat('#ffb06a'), lampHead = new THREE.MeshBasicMaterial({ color: '#fff' });
const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const lampGeo = [], poolGeo = [], shopGeo = [];
function lamp(x, z, dx, dz) {
  put(paint, cyl(x, 0, 8.4, z, .11, .07, 10), '#8d9292'); const g = new THREE.CylinderGeometry(.05, .06, 2.6, 8).rotateZ(Math.PI / 2 - .12).translate(1.2, 0, 0).rotateY(-Math.atan2(dz, dx)); put(paint, g.translate(x, 8.5, z), '#8d9292');
  const hx = x + dx * 2.5, hz = z + dz * 2.5; put(paint, new THREE.BoxGeometry(.75, .12, .3).rotateY(-Math.atan2(dz, dx)).translate(hx, 8.7, hz), '#8d9292');
  lampGeo.push(new THREE.BoxGeometry(.6, .05, .24).rotateY(-Math.atan2(dz, dx)).translate(hx, 8.62, hz)); poolGeo.push(plane.clone().scale(17, 1, 17).translate(hx, .19, hz));
  const h = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, fog: false, color: '#ffc98a', blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: 0 })); h.scale.setScalar(2.6); h.position.set(hx, 8.55, hz); h.userData.halo = 1; scene.add(h); pools.push(h);
}
lamp(-8.4, -10.6, .3, 1); lamp(10.2, -10.4, -.5, 1); for (let z = -34; z > -230; z -= 27) { lamp(-4.9, z, 1, 0); lamp(4.9, z - 13, -1, 0); }
for (const s of [-1, 1]) for (let x = 40; x < 180; x += 30) lamp(s * x, -9.8, 0, 1);
shopGeo.push(plane.clone().scale(34, 1, 11).translate(-40, .2, -14.5), plane.clone().scale(11, 1, 22).translate(-11, .2, -38), plane.clone().scale(11, 1, 34).translate(11, .2, -36), plane.clone().scale(18, 1, 9).translate(19, .2, -15.6));
for (let z = -60; z > -135; z -= 14) for (const s of [-1, 1]) shopGeo.push(plane.clone().scale(9, 1, 14).translate(s * 10.4, .2, z));
function wire(a, b, sag) { const c = new THREE.QuadraticBezierCurve3(a, a.clone().lerp(b, .5).add(new THREE.Vector3(0, -sag * 2, 0)), b); put(paint, new THREE.TubeGeometry(c, 22, .022, 4), '#2f2f33'); }
const V = (x, y, z) => new THREE.Vector3(x, y, z);
for (const [i, y] of [[0, 10.6], [1, 10.15], [2, 9.2]]) { wire(V(-110, y + 1, -10.2), V(-30, y, -10.2), .9); wire(V(-30, y, -10.2), V(9.6, y, -10.6), .8); wire(V(9.6, y, -10.6), V(60, y + .3, -10.6), .9); wire(V(9.6, y, -10.6), V(9.2, y, -54), .9); wire(V(9.2, y, -54), V(9.2, y, -105), 1); }
for (const [x, z] of [[-30, -10.2], [9.6, -10.6], [60, -10.6], [9.2, -54], [9.2, -105]]) { put(paint, cyl(x, 0, 11.2, z, .19, .13, 12), '#8f8b86'); pb('#6e6a66', x - .8, 10.5, z - .06, x + .8, 10.62, z + .06); }
const signals = [];
function signal(x, z, ry, group, arm) {
  put(paint, cyl(x, 0, 6.2, z, .1, .08, 10), '#5b6a62'); const s = Math.sin(ry), c = Math.cos(ry), px = x + c * arm, pz = z - s * arm;
  put(paint, new THREE.CylinderGeometry(.05, .05, Math.abs(arm), 8).rotateZ(Math.PI / 2).rotateY(ry).translate((x + px) / 2, 6, (z + pz) / 2), '#5b6a62');
  put(paint, new THREE.BoxGeometry(1.35, .46, .26).rotateY(ry).translate(px, 6, pz), '#1f2a26');
  ['#ff3b28', '#ffb21f', '#27e08a'].forEach((col, i) => { const m = new THREE.Mesh(new THREE.CircleGeometry(.155, 18), new THREE.MeshBasicMaterial({ color: col })); const o = (i - 1) * .42; m.position.set(px + c * o + s * .15, 6, pz - s * o + c * .15); m.rotation.y = ry; m.userData.base = new THREE.Color(col); scene.add(m); signals.push({ m, group, i }); });
}
signal(9, -10.2, 0, 'side', -3.4); signal(-9, -10.2, Math.PI / 2, 'main', -2.8); signal(9.4, 10.2, -Math.PI / 2, 'main', -2.8);
sign('吉昌街', 14.6, 6.2, -9.9, 2.7, 1.05, { bg: '#1f7a55', edge: '#e8efe9', sub: 'Jichang St.', size: .5, glow: .35, box: .06 }); sign('← 中壢', 11.9, 6.2, -9.9, 2.3, .85, { bg: '#e6b421', fg: '#262320', size: .5, glow: .35, box: .06 });
put(paint, cyl(10.6, 0, 7, -9.96, .09, .08, 10), '#8d9292'); put(paint, new THREE.CylinderGeometry(.05, .05, 5.4, 8).rotateZ(Math.PI / 2).translate(13.3, 6.85, -10.02), '#8d9292');
sign('國際路', -8.3, 3.6, -10.1, 1.9, .55, { bg: '#1f7a55', edge: '#e8efe9', glow: .35, box: .05 }); put(paint, cyl(-8.3, 0, 3.4, -10.15, .05, .05, 8), '#8d9292');
// 變電箱
pb('#9aa39c', -9.8, .16, -12.4, -8.7, 1.7, -11.6);

/* ───── 車與人 ───── */
const headM = new THREE.MeshBasicMaterial({ color: '#fff' }), tailM = new THREE.MeshBasicMaterial({ color: '#f00' }), beamM = poolMat('#ffe6bd'), redM = poolMat('#ff3a20'), blobM = new THREE.MeshBasicMaterial({ map: tex(128, 128, (g, w) => { const q = g.createRadialGradient(64, 64, 10, 64, 64, 64); q.addColorStop(0, 'rgba(0,0,0,.75)'); q.addColorStop(.6, 'rgba(0,0,0,.45)'); q.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = q; g.fillRect(0, 0, w, w); }), transparent: true, depthWrite: false });
function build(fn) { // 用同一套 put() 產生獨立合併物件
  const save = new Map(buckets); buckets.clear(); fn(); const G = new THREE.Group();
  for (const [m, a] of buckets) { const me = new THREE.Mesh(mergeGeometries(a), m); me.castShadow = me.receiveShadow = true; G.add(me); }
  buckets.clear(); for (const [k, v] of save) buckets.set(k, v); return G;
}
// 車身：俯視收角、車頂內縮，做出曲面
const shell = (pts, w, L, belt, taper, bevel) => { const g = prof(pts, w, bevel), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), e = Math.pow(Math.min(1, Math.abs(x) / (L / 2)), 5); p.setZ(i, p.getZ(i) * (1 - .17 * e) * (1 - taper * clamp((y - belt) / .8)) * (1 - .05 * clamp((.55 - y) / .3))); } return toCreasedNormals(g, .7); };
const prof = (pts, w, bevel = .08) => { const s = new THREE.Shape(); pts.forEach(([x, y], i) => i ? s.lineTo(x, y) : s.moveTo(x, y)); return new THREE.ExtrudeGeometry(s, { depth: w - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3 }).translate(0, 0, -w / 2 + bevel); };
function wheel(x, z, r = .33, w = .22) { put(paint, new THREE.CylinderGeometry(r, r, w, 20).rotateX(Math.PI / 2).translate(x, r, z), '#1b1b1d'); put(gloss, new THREE.CylinderGeometry(r * .6, r * .6, w + .02, 12).rotateX(Math.PI / 2).translate(x, r, z), '#a7abae'); }
const CARS = {
  sedan: { L: 4.4, W: 1.76, body: [[-2.1, .34], [2.1, .34], [2.14, .72], [1.35, .9], [-1.9, .95], [-2.14, .8]], cab: [[-1.65, .92], [-1.05, 1.42], [.35, 1.44], [1.2, .9]], roof: [-1, .3, 1.46] },
  suv: { L: 4.5, W: 1.84, body: [[-2.15, .4], [2.15, .4], [2.18, .9], [1.3, 1.06], [-2.1, 1.08]], cab: [[-2, 1.05], [-1.7, 1.64], [.3, 1.66], [1.15, 1.04]], roof: [-1.65, .25, 1.68] },
  van: { L: 4.7, W: 1.8, body: [[-2.25, .4], [2.25, .4], [2.28, .95], [1.85, 1.12], [-2.25, 1.12]], cab: [[-2.2, 1.1], [-2.12, 1.86], [1, 1.88], [1.75, 1.1]], roof: [-2.05, .95, 1.9] },
  bus: { L: 10.8, W: 2.45, body: [[-5.3, .45], [5.3, .45], [5.3, 1.35], [-5.3, 1.35]], cab: [[-5.3, 1.35], [-5.3, 2.75], [5.2, 2.75], [5.3, 1.35]], roof: [-5.2, 5.1, 2.98] }
};
const lightsGeo = (x, y, z, w, h) => mergeGeometries([-1, 1].map(s => new THREE.BoxGeometry(.06, h, w).translate(x, y, z * s)));
function car(kind, color) {
  const k = CARS[kind], hy = kind === 'bus' ? .85 : .72;
  const G = build(() => { const fine = q => new THREE.SplineCurve(q.map(a => new THREE.Vector2(...a))).getPoints(q.length * 6).map(a => [a.x, Math.max(a.y, q === k.body ? .3 : .8)]), bus = kind === 'bus'; put(gloss, bus ? prof(k.body, k.W) : shell([...k.body.slice(0, 2), ...fine(k.body.slice(1))], k.W, k.L, 9, 0, .12), color); put(gloss, bus ? prof(k.cab, k.W - .16, .06) : shell(fine(k.cab), k.W - .14, 9, k.cab[0][1], .2, .07), '#141b21'); put(gloss, bus ? box(k.roof[0], k.roof[2] - .05, -k.W / 2 + .2, k.roof[1], k.roof[2] + .12, k.W / 2 - .2) : new THREE.SphereGeometry(1, 24, 10, 0, 6.3, 0, 1.57).scale((k.roof[1] - k.roof[0]) * .56, .09, k.W * .4).translate((k.roof[0] + k.roof[1]) / 2, k.roof[2] - .01, 0), color);
    for (const s of [-1, 1]) { const wb = k.L * .3; for (const x of [-wb, wb]) wheel(x, s * (k.W / 2 - .06), kind === 'bus' ? .48 : .33); if (kind !== 'bus') { put(gloss, new THREE.BoxGeometry(.07, k.roof[2] - .98, .04).rotateX(-s * .2).translate(-.3, (k.roof[2] + .92) / 2, s * (k.W / 2 - .15)), color); put(paint, box(s * k.L / 2 - .02, .42, -.52, s * k.L / 2 + .02, .58, .52), '#17191b'); put(paint, box(s * k.L / 2 - .01, .45, -.19, s * k.L / 2 + .035, .56, .19), '#ecebe6'); put(paint, box(-1.6, .33, s * (k.W / 2) - .03, 1.6, .42, s * (k.W / 2) + .01), '#1c1d1f'); put(gloss, new THREE.BoxGeometry(.2, .14, .16).translate(.75, 1.02, s * (k.W / 2 + .1)), color); } else for (let x = -4; x < 5; x += 1.6) put(gloss, box(x, 1.4, s * 1.17 - .03, x + .12, 2.8, s * 1.17 + .03), color); }
    if (color === '#eab22a') put(paint, box(-.55, 1.5, -.3, -.2, 1.66, .3), '#f6f2e6'); });
  const f = new THREE.Mesh(lightsGeo(k.L / 2 + .02, hy, k.W / 2 - .46, .3, .13), headM), b = new THREE.Mesh(lightsGeo(-k.L / 2 - .02, hy + .08, k.W / 2 - .42, .3, .13), tailM);
  const beam = new THREE.Mesh(plane.clone().scale(11, 1, 4.4).translate(k.L / 2 + 4.8, .05, 0), beamM), red = new THREE.Mesh(plane.clone().scale(3.6, 1, 3).translate(-k.L / 2 - 1.1, .05, 0), redM), blob = new THREE.Mesh(plane.clone().scale(k.L + .9, 1, k.W + .9).translate(0, .035, 0), blobM);
  G.add(f, b, beam, red, blob); G.userData.len = k.L; return G;
}
const SK = ['#c99574', '#b98263', '#d9a988'], TOP = ['#c9473a', '#3f6fa0', '#e3ddd0', '#3a4148', '#d9a03a', '#6b8f71', '#8a5a78', '#24303c'];
function scooter(color, rider = true) {
  const G = build(() => { wheel(-.6, 0, .24, .12); wheel(.62, 0, .24, .12); put(gloss, prof([[-.85, .42], [-.8, .72], [-.1, .74], [-.05, .4], [.3, .3], [.42, .95], [.52, .95], [.7, .45], [.35, .22], [-.3, .22]], .34, .05), color); put(paint, box(-.8, .74, -.15, -.05, .82, .15), '#1d1d20'); put(paint, new THREE.CylinderGeometry(.02, .02, .62, 6).rotateX(Math.PI / 2).translate(.42, 1.02, 0), '#222');
    if (rider) { const c = pick(TOP); put(paint, new THREE.CapsuleGeometry(.19, .42, 6, 12).rotateZ(-.12).translate(-.28, 1.16, 0), c); put(paint, new THREE.SphereGeometry(.17, 16, 12).translate(-.2, 1.66, 0), pick(['#f0eee8', '#2a2c30', '#b83a34', '#d8b04a'])); put(gloss, new THREE.SphereGeometry(.176, 16, 10, -.75 + Math.PI, 1.5, 1.25, .75).translate(-.2, 1.66, 0), '#12161a'); put(paint, new THREE.SphereGeometry(.12, 12, 10).translate(-.17, 1.58, 0), pick(SK)); for (const s of [-1, 1]) { put(paint, new THREE.CapsuleGeometry(.055, .48, 4, 8).rotateZ(1.15).translate(.05, 1.22, s * .22), c); put(paint, new THREE.CapsuleGeometry(.08, .36, 4, 8).rotateZ(1.45).translate(-.02, .86, s * .13), '#2f3a4a'); put(paint, new THREE.CapsuleGeometry(.07, .34, 4, 8).translate(.2, .55, s * .13), '#2f3a4a'); } } });
  if (rider) { const f = new THREE.Mesh(new THREE.SphereGeometry(.07, 10, 8).translate(.62, .82, 0), headM), b = new THREE.Mesh(new THREE.BoxGeometry(.04, .08, .18).translate(-.87, .66, 0), tailM), beam = new THREE.Mesh(plane.clone().scale(6, 1, 2.4).translate(3.4, .05, 0), beamM); G.add(f, b, beam); }
  G.add(new THREE.Mesh(plane.clone().scale(2.2, 1, .9).translate(0, .035, 0), blobM)); G.userData.len = 1.8; return G;
}
const COLS = ['#e9e8e4', '#e9e8e4', '#b9bec1', '#8b9594', '#2b3036', '#a83a32', '#3d5a7c', '#eab22a', '#5c6468'];
const lanes = [ // axis, dir, offset, 停止線, 車
  { ax: 'x', dir: 1, off: 2.4, g: 'main', v: 11, list: ['suv', 'm', 'sedan', 'van', 'sedan'] }, { ax: 'x', dir: 1, off: 6.6, g: 'main', v: 9.5, list: ['m', 'm', 'bus', 'm', 'sedan', 'm'] },
  { ax: 'x', dir: -1, off: -2.4, g: 'main', v: 11, list: ['sedan', 'suv', 'm', 'sedan', 'van'] }, { ax: 'x', dir: -1, off: -6.4, g: 'main', v: 9.5, list: ['m', 'sedan', 'm', 'm', 'suv'] },
  { ax: 'z', dir: -1, off: -1, g: 'side', v: 8, list: ['sedan', 'm', 'm', 'suv', 'm', 'van', 'm', 'sedan'] }]; // 吉昌街單線道
const LOOP = 320;
for (const l of lanes) {
  l.stop = l.ax === 'x' ? -14.9 : -16.9; const n = l.list.length;
  l.cars = l.list.map((k, i) => { const o = k === 'm' ? scooter(pick(TOP)) : car(k, k === 'bus' ? '#dfe6e2' : pick(COLS)); scene.add(o); const side = l.ax === 'x' ? l.off : l.off; o.rotation.y = l.ax === 'x' ? (l.dir > 0 ? 0 : Math.PI) : (l.dir < 0 ? Math.PI / 2 : -Math.PI / 2); return { o, len: o.userData.len, s: 150 - i * (LOOP / n) + rr(-8, 8), v: l.v * rr(.85, 1), vm: l.v * (k === 'bus' ? .8 : rr(.88, 1.06)), side: side + (k === 'm' ? rr(-.8, .8) : 0) }; });
}
// 路邊停的車與機車
const bake = G => { G.updateMatrixWorld(true); G.traverse(o => { if (o.isMesh && o.material !== blobM) { const g = o.geometry.clone().applyMatrix4(o.matrixWorld); if (!buckets.has(o.material)) buckets.set(o.material, []); buckets.get(o.material).push(g); } }); };
const BK = ['#2a2c30', '#33363b', '#d9d8d3', '#4a4e55', '#8f9498', '#2c4a78', '#8c2f2b', '#e4e2dc', '#23252a', '#c7a24a'], proto = BK.map(c => scooter(c, false));
for (let z = -22; z > -168; z -= rr(.78, .95)) { if (rnd() < .05) { z -= rr(1.5, 4); continue; } const g = pick(proto); g.position.set(3.25 + rr(-.08, .08), 0, z); g.rotation.y = -.42 + rr(-.07, .07); bake(g); }
for (let z = 40; z < 120; z += rr(.8, 1)) { if (rnd() < .12) { z += 3; continue; } const g = pick(proto); g.position.set(3.25, 0, z); g.rotation.y = -.42 + rr(-.07, .07); bake(g); }
for (let i = 0; i < 12; i++) { const s = scooter(pick(TOP), false); s.position.set(-34 - i * .95, .16, -11); s.rotation.y = -Math.PI / 2 + rr(-.1, .1); scene.add(s); }
{ const s = scooter('#b93244', false); s.position.set(-13.4, .16, -11.4); s.rotation.y = -.5; scene.add(s); }

const legG = new THREE.CapsuleGeometry(.075, .62, 4, 8).translate(0, -.36, 0), armG = new THREE.CapsuleGeometry(.05, .46, 4, 8).translate(0, -.26, 0);
function person() {
  const c = pick(['#d2594a', '#4f86bd', '#ece6d8', '#e0a94a', '#7faa86', '#a9708f', '#8d9bb0']), skin = pick(SK), hair = pick(['#1f1a18', '#2b211c', '#3a2a20']), pants = pick(['#46597a', '#6b645a', '#7d838c', '#3d4450']), bag = rnd() < .45;
  const G = build(() => { put(paint, new THREE.CapsuleGeometry(.17, .4, 6, 12).scale(1.15, 1, .8).translate(0, 1.14, 0), c); put(paint, new THREE.SphereGeometry(.115, 14, 12).translate(0, 1.63, .01), skin); put(paint, new THREE.SphereGeometry(.13, 14, 12, 0, 6.3, 0, 1.75).rotateX(-.35).translate(0, 1.65, -.015), hair); put(paint, cyl(0, 1.42, 1.56, 0, .05), skin); if (bag) put(paint, new THREE.BoxGeometry(.28, .38, .16).translate(0, 1.2, -.2), pick(TOP)); });
  const mat = h => new THREE.MeshStandardMaterial({ color: h, roughness: .85 }), limbs = [];
  for (const s of [-1, 1]) { const l = new THREE.Mesh(legG, mat(pants)); l.position.set(s * .095, .84, 0); const a = new THREE.Mesh(armG, mat(c)); a.position.set(s * .24, 1.36, 0); l.castShadow = a.castShadow = true; G.add(l, a); limbs.push([l, a, s]); }
  G.add(new THREE.Mesh(plane.clone().scale(.8, 1, .8).translate(0, .03, 0), blobM)); const k = rr(.92, 1.06); G.scale.setScalar(k); G.userData = { limbs, ph: rnd() * 6 }; scene.add(G); return G;
}
// 路線：a→b 來回；cross 表示要看燈的斑馬線
const walkers = [];
const W = (a, b, n, cross) => { for (let i = 0; i < n; i++) walkers.push({ o: person(), a: V(a[0], 0, a[1]), b: V(b[0], 0, b[1]), t: rnd(), v: rr(1.05, 1.5), d: rnd() < .5 ? 1 : -1, off: rr(-1, 1), cross, run: false }); };
W([-13.5, -11.4], [-60, -11.2], 6); W([-8.4, -17], [-8.4, -110], 6); W([8.8, -17], [8.8, -110], 7); W([15, -11.5], [60, -11.5], 4);
W([-5.7, -13.2], [5.7, -13.2], 4, 'main'); W([-11.2, -10.2], [-11.2, 10.2], 3, 'side'); W([11.2, -10.2], [11.2, 10.2], 2, 'side'); W([-23, -14.6], [-14, -14], 2);

for (let i = 0; i < 46; i++) { const a = rnd() < .5, u = rr(-120, 120), v = a ? rr(-8, 7) : rr(-3.8, 1.8); a ? mark(pick(['#5b5a5a', '#646362', '#7a7877']), u, v, u + rr(2, 11), v + rr(.8, 2), .006) : mark(pick(['#5b5a5a', '#646362', '#7a7877']), v, u, v + rr(.8, 2), u + rr(2, 11), .006); }
for (const [x, z] of [[4, -3], [-6, 5], [2.4, 24], [-2.6, -30], [26, -6], [-24, 2]]) put(paint, new THREE.CircleGeometry(.42, 24).rotateX(-Math.PI / 2).translate(x, .022, z), '#4a4a4b');
for (const s of [-1, 1]) for (const [x, z] of [[s * 24, s > 0 ? -2.3 : 2.3], [s * 24, s > 0 ? -6.6 : 6.6]]) { const sh = new THREE.Shape([[-1.9, -.09], [.5, -.09], [.5, -.42], [1.9, 0], [.5, .42], [.5, .09], [-1.9, .09]].map(a => new THREE.Vector2(...a))); put(paint, new THREE.ShapeGeometry(sh).rotateX(-Math.PI / 2).rotateY(s > 0 ? Math.PI : 0).translate(x, .02, z), WH); }
const birds = new THREE.Group(), birdM = new THREE.MeshStandardMaterial({ color: '#f4f1ea', side: THREE.DoubleSide, roughness: .8 }); scene.add(birds);
{ const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, .16, .5, .04, .1, 0, 0, -.16, .5, .04, .1, .52, .04, -.14, 0, 0, -.16, .5, .04, .1, 1.1, 0, -.22, .52, .04, -.14], 3)); wg.computeVertexNormals();
  for (let i = 0; i < 9; i++) { const b = new THREE.Group(), w1 = new THREE.Mesh(wg, birdM), w2 = new THREE.Mesh(wg, birdM), bd = new THREE.Mesh(new THREE.CapsuleGeometry(.07, .5, 4, 8).rotateX(Math.PI / 2), birdM); w2.scale.x = -1; b.add(w1, w2, bd); b.userData = { w1, w2, o: [(i % 2 ? 1 : -1) * Math.ceil(i / 2) * 2.3 + rr(-.5, .5), rr(-.6, .6), -Math.ceil(i / 2) * 1.9 + rr(-.4, .4)], ph: rnd() * 6 }; birds.add(b); } }

/* ───── 收尾合併 ───── */
for (const [m, a] of buckets) { const me = new THREE.Mesh(mergeGeometries(a), m); me.castShadow = me.receiveShadow = true; scene.add(me); }
buckets.clear();
const addG = (a, m) => { const x = new THREE.Mesh(mergeGeometries(a), m); x.renderOrder = 2; scene.add(x); };
addG(lampGeo, lampHead); addG(poolGeo, lampPool); addG(shopGeo, shopPool);
const pts = [[-40, 3, -9.5, '#ffc489', 30], [-17, 6.6, -18, '#ffd9ae', 30], [15, 3.6, -15, '#ffcf96', 22], [0, 8.2, -12, '#ffbb78', 34]].map(([x, y, z, c, d]) => { const p = new THREE.PointLight(c, 0, d, 1.7); p.position.set(x, y, z); scene.add(p); return p; });

// 夜裡路面的倒影（柏油的粗糙反光，不是鏡面）
const wet = new Reflector(mergeGeometries([new THREE.PlaneGeometry(400, 18), new THREE.PlaneGeometry(8.4, 170).translate(0, 94, 0), new THREE.PlaneGeometry(8.4, 170).translate(0, -94, 0)]), { textureWidth: small ? 384 : 960, textureHeight: small ? 384 : 540, clipBias: .003, multisample: 0,
  shader: { name: 'wet', uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, uK: { value: 0 } },
    vertexShader: 'uniform mat4 textureMatrix;varying vec4 vU;varying vec3 vP;void main(){vU=textureMatrix*vec4(position,1.);vP=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `uniform sampler2D tDiffuse;uniform float uK;varying vec4 vU;varying vec3 vP;
      float h(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
      float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
      void main(){vec2 u=vU.xy/vU.w;vec3 V=normalize(cameraPosition-vP);float fr=pow(1.-max(V.y,0.),4.);vec3 c=vec3(0.);float j=h(vP.xz*37.)-.5;
       float rx=.0035+.004*n(vP.xz*3.),ry=.03;for(int i=0;i<12;i++){float a=(float(i)+j)/11.-.5;c+=min(texture2D(tDiffuse,u+vec2((h(vP.xz*31.+float(i))-.5)*rx*2.,a*ry*2.)).rgb,vec3(3.));}
       c/=12.;float w=.45+.55*smoothstep(.3,.7,n(vP.xz*.35)*.7+n(vP.xz*1.7)*.3);gl_FragColor=vec4(c*fr*w*uK,1.);}` } });
wet.rotation.x = -Math.PI / 2; wet.position.y = .03; wet.material.transparent = true; wet.material.blending = THREE.AdditiveBlending; wet.material.depthWrite = false; wet.renderOrder = 1; scene.add(wet);
// 車漆與玻璃反射天空
const pmrem = new THREE.PMREMGenerator(renderer), envScene = new THREE.Scene(); envScene.add(new THREE.Mesh(sky.geometry, sky.material)); let envRT = null, envT = -9;
function updateEnv() { if (Math.abs(T - envT) < .05) return; envT = T; const o = pmrem.fromScene(envScene, .02, 1, 2000); gloss.envMap = steel.envMap = o.texture; gloss.envMapIntensity = .9; steel.envMapIntensity = .8; envRT?.dispose(); envRT = o; }
// 所有材質接上同一組霧氣參數
{ const seen = new Set(); scene.traverse(o => { const m = o.material; if (!m || seen.has(m) || !m.isMaterial || !/^Mesh/.test(m.type)) return; seen.add(m); const f = m.onBeforeCompile.bind(m); m.onBeforeCompile = (s, q) => { Object.assign(s.uniforms, { uSun: U.uSun, uHor: U.uHor, uBack: U.uBack, uGlow: U.uGlow, uAlt: U.uAlt }); f(s, q); }; }); }

/* ───── 後製 ───── */
const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: small ? 2 : 4 });
const composer = new EffectComposer(renderer, rt); composer.addPass(new RenderPass(scene, camera));
const noAO = []; scene.traverse(o => { if (o.isSprite || o === wet || o === sky || (o.material?.transparent)) noAO.push(o); });
const ao = new GTAOPass(scene, camera, 4, 4); ao.blendIntensity = .85; ao.updateGtaoMaterial({ radius: 2.2, distanceExponent: 1.4, thickness: 2, scale: 1.25, samples: 10 }); ao.updatePdMaterial({ radius: 5, samples: 8, rings: 2 });
{ let was = []; ao.overrideVisibility = () => { was = noAO.map(o => o.visible); noAO.forEach(o => o.visible = false); }; ao.restoreVisibility = () => noAO.forEach((o, i) => o.visible = was[i]); }
if (!small) composer.addPass(ao);
const bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), .3, .6, 1); composer.addPass(bloom); composer.addPass(new OutputPass());
const grade = new ShaderPass({ uniforms: { tDiffuse: { value: null }, uT: { value: 0 }, uWarm: { value: 0 } }, vertexShader: 'varying vec2 u;void main(){u=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: `uniform sampler2D tDiffuse;uniform float uT,uWarm;varying vec2 u;void main(){vec3 c=texture2D(tDiffuse,u).rgb;float l=dot(c,vec3(.3,.59,.11));
   c+=(1.-l)*(1.-l)*vec3(-.004,.004,.022)+l*(1.-l)*vec3(.03,.008,-.022)*uWarm;c=mix(vec3(l),c,1.06);c=mix(c,c*c*(3.-2.*c),.22);
   vec2 q=u-.5;c*=1.-dot(q,q)*.5;c+=(fract(sin(dot(gl_FragCoord.xy+uT,vec2(12.9898,78.233)))*43758.5453)-.5)*.018;gl_FragColor=vec4(c,1.);}` }); composer.addPass(grade);
let quality = 1;
function resize() { const w = innerWidth, h = innerHeight; renderer.setPixelRatio(Math.min(devicePixelRatio, small ? 1.5 : 1.5) * quality); renderer.setSize(w, h, false); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); camera.aspect = w / h; }
addEventListener('resize', resize); resize();

/* ───── 時間、鏡頭、播放 ───── */
// 導演版：八個分鏡。t＝影片內時刻，d＝秒數；p→q 鏡頭位置，l→m 注視點，f 視角
const hm = (h, m) => h + m / 60;
const SHOTS = [
  { t: [15.5, hm(15, 52)], d: 10, p: [-9, 92, -4], q: [-3, 78, -7], l: [-9, 0, -4.01], m: [-3, 0, -7.01], up: [-.42, 0, -.9], up2: [-.2, 0, -.98], f: 42, near: 10, bird: [[-34, 46, 26], [30, 46, -34]], wide: 1, ex: 1.75, fog: .15, tone: [10, 9] },
  { t: [hm(15, 52), hm(16, 14)], d: 9, p: [-6.2, 1.5, 15.5], q: [-8.6, 1.7, 13.5], l: [-24, 11.6, -16], m: [-25, 12.4, -16], nx: -2, f: 60 },
  { t: [hm(16, 14), hm(16, 46)], d: 10, p: [2.7, 1.6, 36], q: [2.6, 1.7, 32], l: [-1.2, 3.1, -14], m: [-1.2, 3.4, -14], f: 26, near: 1, fog: 1.15, ex: .92 },
  { t: [hm(16, 46), hm(17, 6)], d: 12, p: [6.4, 8.5, 215], q: [6.4, 8.5, 215], sun: 1, f: 6.6, near: 20, fog: .42, ex: .7, tone: [2.4, .2], noao: 1, wide: 1, sunR: .0165, bird: [[-26, 24, 40], [26, 28, 10]] },
  { t: [hm(17, 6), hm(17, 27)], d: 10, p: [4, 41, 84], q: [-2, 37, 76], l: [-19, 19.5, -60], m: [-20, 18.5, -60], f: 34, near: 4, fog: .62, tone: [-1, -4.5], wide: 1, bird: [[20, 40, 10], [-60, 47, -30]] },
  { t: [hm(17, 27), hm(17, 49)], d: 10, p: [1.45, 2.3, -95], q: [1.35, 2.5, -88], l: [-1.4, 13, 0], m: [-1.4, 13.5, 0], f: 34, near: 1, moonR: .031 },
  { t: [hm(17, 49), hm(18, 11)], d: 10, p: [6.4, 1.6, 19], q: [4.6, 1.7, 16.5], l: [-19, 10.4, -18], m: [-20.5, 11, -18], nx: -5, f: 57 },
  { t: [hm(18, 11), 18.5], d: 13, p: [-9, 2.4, 11.5], q: [-5.5, 17.5, 3], l: [-26, 12.4, -14], m: [-25.4, 19.8, -13], nx: -1, f: 42 }
];
const VIEWS = {
  cross: { p: [8.8, 3.3, 27], q: [7.9, 2.8, 21.5], l: [-6.5, 9.6, -20], m: [-4.5, 9.2, -22], f: 62 },
  church: { p: [-7.9, 2.5, 14.5], q: [-9.4, 2.5, 12.6], l: [-25, 12, -17], m: [-25, 12.4, -17], nx: -2, f: 62 },
  sunset: { p: [2.9, 2.6, 13], q: [2.8, 2.6, 11.4], l: [-1.2, 8, -60], m: [-1.2, 8.4, -60], f: 46 }
};
let view = 'film', T = START, playing = true, hold = 0, yaw = 0, pitch = 0, ty = 0, tp = 0, shotFog = 1, cut = -1; const SPEED = 3 / 100; // 小時／秒
const shotIdx = () => { for (let i = 0; i < SHOTS.length; i++) if (T < SHOTS[i].t[1]) return i; return SHOTS.length - 1; };
const speedNow = () => { if (view !== 'film') return SPEED; const s = SHOTS[shotIdx()]; return (s.t[1] - s.t[0]) / s.d; };
const camP = V(8.5, 3.3, 27), camL = V(-6.5, 9.2, -20); let camF = 62, snap = true;
const hash = new URLSearchParams(location.hash.slice(1));
if (hash.get('t')) { const [h, m] = hash.get('t').split(':').map(Number); T = clamp(h + (m || 0) / 60, START, END); }
if (VIEWS[hash.get('v')]) view = hash.get('v'); if (hash.has('pause')) playing = false;

const $ = i => document.getElementById(i), scrub = $('scrub'), ui = $('ui');
const PH = [[15.5, '午後'], [16.35, '斜陽'], [16.85, '夕陽'], [17.17, '日落'], [17.4, '暮色'], [17.85, '華燈初上'], [18.2, '入夜']];
function applyTime() {
  const s = sunAt(T), mo = moonAt(T); const shot = view === 'film' ? SHOTS[shotIdx()] : {}; look(shot.tone ? shot.tone[0] + (shot.tone[1] - shot.tone[0]) * clamp((T - shot.t[0]) / (shot.t[1] - shot.t[0])) : s.alt); U.uMoon.value.copy(mo.dir); U.uSun.value.copy(s.dir); U.uAlt.value = s.alt;
  sun.position.copy(sun.target.position).addScaledVector(s.dir, 330); sun.color.copy(L.c[5]); sun.intensity = Math.max(0, L.n[6]);
  hemi.color.copy(L.c[7]); hemi.groundColor.copy(L.c[8]); hemi.intensity = L.n[9] * (1.9 + .9 * ss(17.2, 18, T)); renderer.toneMappingExposure = L.n[10] * (shot.ex || 1);
  scene.fog.density = (.0016 + .0011 * ss(14, 1, s.alt) - .0009 * ss(-3, -12, s.alt)) * shotFog;
  const lamps = ss(17.12, 17.2, T), night = ss(16.8, 17.7, T);
  U.uLit.value = ss(16.5, 18.2, T) * .95; U.uChurch.value = ss(16.3, 17.3, T); U.uStar.value = ss(17.8, 18.4, T);
  for (const m of signMats) { const u = m.userData; m.emissiveIntensity = u.g * (u.day * .5 + ss(u.t, u.t + .06, T) * (.42 + .4 * night)); }
  lampHead.color.set('#ffdca8').multiplyScalar(.5 + 5 * lamps); lampPool.opacity = .62 * lamps * (.35 + .65 * night); pools.forEach(p => p.material.opacity = .5 * lamps * (.3 + .7 * night)); shopPool.opacity = .5 * night;
  const hd = ss(16.75, 17.25, T); headM.color.set('#fff1d6').multiplyScalar(.55 + 5 * hd); tailM.color.set('#ff2a18').multiplyScalar(.35 + 2.6 * hd); beamM.opacity = .42 * night * hd; redM.opacity = .22 * night;
  [4, 26, 16, 60].forEach((k, i) => pts[i].intensity = k * night * 2.2);
  bloom.strength = .2 + .16 * night; grade.uniforms.uWarm.value = ss(15, 3, s.alt) * ss(-8, 0, s.alt); wet.material.uniforms.uK.value = .12 * ss(9, 1, s.alt) + .62 * night; wet.visible = !(view === 'film' && [0, 3, 4].includes(cut)) && s.alt < 9;
  blobM.opacity = .75;
  const mm = Math.floor(T * 60 + 1e-6); $('clock').textContent = `${Math.floor(mm / 60)}:${String(mm % 60).padStart(2, '0')}`;
  $('phase').textContent = PH.filter(p => T >= p[0] - .001).pop()[1]; if (document.activeElement !== scrub || playing) scrub.value = T; scrub.setAttribute('aria-valuetext', $('clock').textContent);
}
let sig = 0;
function traffic(dt) {
  sig = (sig + dt) % 42; const st = { main: sig < 16 ? 2 : sig < 18 ? 1 : 0, side: sig < 20 ? 0 : sig < 38 ? 2 : sig < 40 ? 1 : 0 };
  for (const s of signals) { const on = [0, 1, 2][s.i] === st[s.group]; s.m.material.color.copy(s.m.userData.base).multiplyScalar(on ? 2.4 : .07); }
  for (const l of lanes) for (let i = 0; i < l.cars.length; i++) {
    const c = l.cars[i], f = l.cars[(i - 1 + l.cars.length) % l.cars.length]; let ds = f.s - c.s; while (ds <= 0) ds += LOOP; while (ds > LOOP) ds -= LOOP; let gap = ds - (f.len + c.len) / 2 - 1.6;
    if (st[l.g] < 2) { const g2 = l.stop - c.s - c.len / 2; if (g2 > -.6 && !(st[l.g] === 1 && g2 < c.v * 1.1)) gap = Math.min(gap, g2); }
    const want = Math.min(c.vm, Math.sqrt(Math.max(0, 2 * 3.2 * Math.max(0, gap)))); c.v += clamp(want - c.v, -7 * dt, 2.4 * dt); c.s += c.v * dt; if (c.s > LOOP / 2) c.s -= LOOP;
    l.ax === 'x' ? c.o.position.set(c.s * l.dir, 0, c.side) : c.o.position.set(c.side, 0, c.s * l.dir - (l.dir > 0 ? 0 : 0));
  }
  for (const w of walkers) {
    const len = w.a.distanceTo(w.b); let go = true;
    // 行人只在平行車流剛轉綠時起步，保證走完才變燈
    if (w.cross) { const atEnd = w.t <= 0 || w.t >= 1, ok = w.cross === 'main' ? sig < 2 : sig > 20 && sig < 22.5; if (atEnd && !ok) go = false; }
    if (go) { w.t += w.d * w.v * dt / len; if (w.t >= 1) { w.t = 1; w.d = -1; } else if (w.t <= 0) { w.t = 0; w.d = 1; } }
    const dx = (w.b.x - w.a.x) / len, dz = (w.b.z - w.a.z) / len, o = w.o; o.position.set(w.a.x + (w.b.x - w.a.x) * w.t - dz * w.off, w.cross && w.t > .08 && w.t < .92 ? .02 : .16, w.a.z + (w.b.z - w.a.z) * w.t + dx * w.off);
    o.rotation.y = Math.atan2(dx * w.d, dz * w.d); const u = o.userData; if (go) u.ph += dt * w.v * 4.6; const k = go ? .5 : 0; for (const [l, a, s] of u.limbs) { l.rotation.x = Math.sin(u.ph) * s * k; a.rotation.x = -Math.sin(u.ph) * s * k * .8; }
  }
}
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const tmpU = V(0, 1, 0), J = (a, b, k) => V(...a).lerp(V(...(b || a)), k);
function moveCam(dt) {
  const narrow = clamp(1.25 - camera.aspect, 0, .8), film = view === 'film'; let o, k, f;
  if (film) { const i = shotIdx(); if (i !== cut) { cut = i; envT = -9; } o = SHOTS[i]; k = still ? .5 : clamp((T - o.t[0]) / (o.t[1] - o.t[0])); f = o.f * (1 + narrow * .5);
    camP.copy(J(o.p, o.q, k)); if (o.sun) { const d = sunAt(hm(16, 57)).dir; camL.copy(camP).addScaledVector(d, 100); camL.y += .1; camL.x -= .3; } else camL.copy(J(o.l, o.m, k)); camL.x += (o.nx || 0) * narrow; camF = f; snap = true; }
  else { cut = -1; o = VIEWS[view]; k = still ? 0 : ss(0, 1, (T - START) / (END - START)); const e = snap ? 1 : 1 - Math.exp(-dt * 2.2); snap = false; camP.lerp(J(o.p, o.q, k), e); camL.lerp(J(o.l, o.m, k).add(V((o.nx || 0) * narrow, 0, 0)), e); camF += (o.f + narrow * 22 - camF) * e; }
  shotFog = o.fog || 1; U.uSunR.value = o.sunR || .0085; U.uMoonR.value = o.moonR || .016; ao.enabled = !o.noao && quality > .7;
  const sc = sun.shadow.camera, w = o.wide ? 130 : 75; if (sc.right !== w) { sc.left = -w; sc.right = w; sc.top = w; sc.bottom = -w * .7; sc.updateProjectionMatrix(); }
  yaw += (ty - yaw) * Math.min(1, dt * 7); pitch += (tp - pitch) * Math.min(1, dt * 7);
  camera.up.copy(o.up ? J(o.up, o.up2, k).normalize() : tmpU); camera.near = o.near || .4; camera.far = 3200; camera.fov = camF; camera.position.copy(camP); camera.lookAt(camL); if (yaw || pitch) { const z = Math.min(1, camF / 40); camera.rotateOnWorldAxis(tmpU, yaw * z); camera.rotateX(pitch * z); } camera.updateProjectionMatrix(); camera.updateMatrixWorld(); sky.position.copy(camera.position);
  birds.visible = !!(film && o.bird); if (birds.visible) { const a = V(...o.bird[0]), b = V(...o.bird[1]); birds.position.lerpVectors(a, b, k); birds.lookAt(b); for (const q of birds.children) { const u = q.userData, h = Math.sin(U.uTime.value * .75 + u.ph) * .55; u.w1.rotation.z = h; u.w2.rotation.z = -h; q.position.set(...u.o); } }
}
const veil = $('veil'), titleEl = $('title'); let slow = 0, frames = 0;
function step(dt) {
  U.uTime.value += dt * (playing ? 9 : 1);
  if (playing) { if (T < END) { T = Math.min(END, T + dt * speedNow()); } else { hold += dt; veil.style.opacity = ss(6, 7.4, hold); if (hold > 7.6) { T = START; hold = 0; snap = true; veil.style.opacity = 0; } } }
  moveCam(dt); applyTime(); updateEnv(); traffic(dt); grade.uniforms.uT.value = (grade.uniforms.uT.value + dt * 60) % 997; titleEl.style.opacity = view === 'film' && playing && T < 15.72 ? ss(15.505, 15.54, T) * ss(15.72, 15.67, T) : 0; composer.render();
}
let last = 0;
function loop(now) {
  const raw = (now - last) / 1000; last = now; step(Math.min(.05, raw || .016));
  if (++frames > 40 && raw < .5) { slow = slow * .96 + raw * .04; if (slow > .036 && quality > .5) { quality *= .82; slow = .02; frames = 0; resize(); } }
  requestAnimationFrame(loop);
}
for (let i = 0; i < 500; i++) traffic(.05);

/* ───── 操作 ───── */
const setPlay = p => { playing = p; $('play').dataset.on = p; $('play').setAttribute('aria-label', p ? '暫停' : '播放'); };
const toggle = () => { if (!playing && T >= END) { T = START; hold = 0; } setPlay(!playing); };
$('play').onclick = toggle; setPlay(playing);
scrub.oninput = () => { T = +scrub.value; hold = 0; veil.style.opacity = 0; }; scrub.onchange = () => scrub.blur();
const setView = v => { view = v; ty = tp = 0; snap = true; envT = -9; document.querySelectorAll('[data-v]').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v)); };
document.querySelectorAll('[data-v]').forEach(b => b.onclick = () => setView(b.dataset.v)); setView(view);
$('full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.(); if (!document.documentElement.requestFullscreen) $('full').hidden = true;
let idle; const wake = () => { ui.classList.remove('off'); clearTimeout(idle); idle = setTimeout(() => { if (playing && !ui.contains(document.activeElement?.matches?.(':focus-visible') ? document.activeElement : null)) ui.classList.add('off'); }, 4500); };
['pointermove', 'pointerdown', 'keydown'].forEach(e => addEventListener(e, wake)); wake();
let drag = null; canvas.onpointerdown = e => { drag = [e.clientX, e.clientY, ty, tp]; canvas.setPointerCapture(e.pointerId); };
canvas.onpointermove = e => { if (drag) { const k = .0028; ty = clamp(drag[2] + (e.clientX - drag[0]) * k, -.6, .6); tp = clamp(drag[3] + (e.clientY - drag[1]) * k, -.22, .4); } }; canvas.onpointerup = canvas.onpointercancel = () => drag = null;
addEventListener('keydown', e => { if (e.target.closest('button')) { if (e.key === ' ') return; } if (e.key === ' ') { e.preventDefault(); toggle(); } else if (e.key === 'f') $('full').click(); else if (e.target !== scrub && /^Arrow(Left|Right)$/.test(e.key)) { T = clamp(T + (e.key === 'ArrowRight' ? 5 : -5) / 60, START, END); hold = 0; veil.style.opacity = 0; } });
$('mark').style.left = (SUNSET - START) / (END - START) * 100 + '%';
window.__film = { step, moonAt, sunAt, seek: t => { T = t; envT = -9; hold = 0; snap = true; }, setView, info: () => ({ T, view, playing, quality, calls: renderer.info.render, slow, alt: sunAt(T).alt }) };
// 開播前每個分鏡先畫一次，避免播放中途才編譯而卡頓
{ const t0 = T, v0 = view, p0 = playing; playing = false; view = 'film'; for (const o of SHOTS) { T = (o.t[0] + o.t[1]) / 2; step(.001); } T = t0; view = v0; playing = p0; snap = true; envT = -9; }
requestAnimationFrame(t => { last = t; document.body.classList.add('ready'); loop(t); });
