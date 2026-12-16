// Wat Arun · Temple of Dawn — v3 (photo-real pass). Procedural geometry + CC0 assets (Poly Haven HDRI, ambientCG PBR).
import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { Water } from 'three/addons/objects/Water.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// ------------------------------------------------------------------ config / quality tiers
const Q = new URLSearchParams(location.search);
const CAPTURE = Q.has('capture');
const isTouch = matchMedia('(pointer: coarse)').matches;
const TIERS = {
  low:   { sm: 2048, msaa: 0, ao: false, refl: 256,  sky: 'sky4k', trees: 0.45, mosaic: 1024, figs: false, pr: 1,    city: 0.5 },
  med:   { sm: 4096, msaa: 4, ao: false, refl: 512,  sky: 'sky8k', trees: 0.75, mosaic: 2048, figs: true,  pr: 1.25, city: 0.8 },
  high:  { sm: 4096, msaa: 4, ao: true,  refl: 1024, sky: 'sky8k', trees: 1,    mosaic: 2048, figs: true,  pr: 1.5,  city: 1 },
  ultra: { sm: 8192, msaa: 8, ao: true,  refl: 2048, sky: 'sky8k', trees: 1,    mosaic: 2048, figs: true,  pr: 2,    city: 1 } };
const QUALITY = TIERS[Q.get('q')] ? Q.get('q') : (CAPTURE ? 'ultra' : (isTouch ? 'low' : 'med'));
const TQ = TIERS[QUALITY];
const LOW = QUALITY === 'low';
const SS = CAPTURE ? Math.max(1, +(Q.get('ss') || 1)) : 1;
const CW = +(Q.get('w') || 1920), CH = +(Q.get('h') || 1080);
const PATH_NAME = Q.get('path') || (CAPTURE && CH > CW ? 'reel' : 'landscape');

function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;}}
let rand = mulberry32(20261216);
const R = (a,b)=>a+(b-a)*rand();
const pick = arr => arr[Math.floor(rand()*arr.length)];
const D2R = Math.PI/180;
const setStatus = s => { const el=document.getElementById('loading'); if(el) el.textContent = s; };

// ------------------------------------------------------------------ assets (all CC0)
setStatus('LOADING SKY & TEXTURES…');
const texLoader = new THREE.TextureLoader();
const loadTex = (url, srgb=false) => new Promise(res => texLoader.load(url, t => { t.wrapS=t.wrapT=THREE.RepeatWrapping; if(srgb) t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=8; res(t); }, undefined, () => { console.warn('missing', url); res(null); }));
const loadImg = url => new Promise(res => { const im=new Image(); im.onload=()=>res(im); im.onerror=()=>res(null); im.src=url; });
const TX = {};
const texList = ['planks','concrete','plaster','pavers','roof','bark','ground'];
const [envHDR, skyTex, plasterImg] = await Promise.all([
  new HDRLoader().setDataType(THREE.FloatType).loadAsync('assets/sky/env1k.hdr'),
  loadTex('assets/sky/' + TQ.sky + '.jpg', true),
  loadImg('assets/tex/plaster_c.jpg'),
  ...texList.flatMap(n => [ loadTex('assets/tex/'+n+'_c.jpg', true).then(t=>TX[n+'_c']=t), loadTex('assets/tex/'+n+'_n.jpg').then(t=>TX[n+'_n']=t), loadTex('assets/tex/'+n+'_r.jpg').then(t=>TX[n+'_r']=t) ]) ]);
skyTex.wrapT = THREE.ClampToEdgeWrapping; skyTex.generateMipmaps = true; skyTex.minFilter = THREE.LinearMipmapLinearFilter;
setStatus('BUILDING THE TEMPLE OF DAWN…');

// ---- find the sun in the HDRI and align the sky to our December sunset azimuth (~18° south of west for composition)
const HDR = (()=>{ const {data,width:w,height:h}=envHDR.image; let best=-1,bx=0,by=0;
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){ const i=(y*w+x)*4; const l=data[i]*0.2126+data[i+1]*0.7152+data[i+2]*0.0722; if(l>best){best=l;bx=x;by=y;} }
  const flipped = by > h/2; const vTop = flipped ? 1-(by+0.5)/h : (by+0.5)/h; // 0 = zenith
  return { u:(bx+0.5)/w, el:(0.5 - vTop)*Math.PI, flipped, peak:best }; })();
const SUN_AZ = 18*D2R;
const SUN_EL = Math.max(HDR.el, 6.0*D2R);
const SKY_SHIFT = SUN_EL - HDR.el;             // raise the HDRI horizon a few degrees so its sun sits where our light is
const sunDir = new THREE.Vector3(-Math.sin(SUN_AZ)*Math.cos(SUN_EL), Math.sin(SUN_EL), -Math.cos(SUN_AZ)*Math.cos(SUN_EL)).normalize();
const SKY_ROT = HDR.u - (Math.atan2(sunDir.z, sunDir.x)/(2*Math.PI) + 0.5);
const f3 = v => 'vec3('+v.map(x=>x.toFixed(5)).join(',')+')';

// ---- atmospheric haze: height fog + sun in-scattering, patched into every material (incl. water)
const HAZE = { falloff: 1/38, sun: [0.42, 0.25, 0.11] };
THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\nvarying float vFogDepth; varying vec3 vFogDir;\n#endif';
THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\nvFogDepth = - mvPosition.z;\nvFogDir = (vec4(mvPosition.xyz,0.0) * viewMatrix).xyz;\n#endif';
THREE.ShaderChunk.fog_pars_fragment = '#ifdef USE_FOG\nuniform vec3 fogColor; varying float vFogDepth; varying vec3 vFogDir;\n#ifdef FOG_EXP2\nuniform float fogDensity;\n#else\nuniform float fogNear; uniform float fogFar;\n#endif\n#endif';
THREE.ShaderChunk.fog_fragment = '#ifdef USE_FOG\n{\n#ifdef FOG_EXP2\nfloat fD = fogDensity;\n#else\nfloat fD = 1.0/fogFar;\n#endif\n'+
 'float fdist = length(vFogDir); vec3 fdir = vFogDir / max(fdist,1e-4);\n'+
 'float hb = '+HAZE.falloff.toFixed(5)+'; float cy = max(cameraPosition.y,0.0); float dy = vFogDir.y;\n'+
 'float ht = abs(dy) > 0.05 ? (exp(-hb*cy) - exp(-hb*max(cy+dy,0.0))) / (hb*dy) : exp(-hb*cy);\n'+
 'float fogAmt = clamp(1.0 - exp(-fD * fdist * ht), 0.0, 1.0);\n'+
 'float sa = max(dot(fdir, '+f3(sunDir.toArray())+'), 0.0);\n'+
 'vec3 fc = fogColor + '+f3(HAZE.sun)+' * (0.5*pow(sa, 6.0) + pow(sa, 40.0));\n'+
 'gl_FragColor.rgb = mix(gl_FragColor.rgb, fc, fogAmt);\n}\n#endif';

// ------------------------------------------------------------------ renderer / scene
const canvasEl = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: CAPTURE });
renderer.setPixelRatio(CAPTURE ? SS : Math.min(devicePixelRatio, TQ.pr));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(new THREE.Color(0.56, 0.47, 0.40), 1/1100);
const camera = new THREE.PerspectiveCamera(60, CW/CH, 0.25, 9000);
camera.rotation.order = 'YXZ';

// ------------------------------------------------------------------ procedural texture helpers
function mkCanvas(w,h){ const c=document.createElement('canvas'); c.width=w; c.height=h; return [c, c.getContext('2d')]; }
function tex(c, {srgb=true, repeat=[1,1]}={}){ const t=new THREE.CanvasTexture(c); t.wrapS=t.wrapT=THREE.RepeatWrapping; t.repeat.set(repeat[0],repeat[1]); if(srgb) t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=8; return t; }
function makeNoise(seed){
  const r=mulberry32(seed); const perm=[...Array(256).keys()];
  for(let i=255;i>0;i--){const j=Math.floor(r()*(i+1)); [perm[i],perm[j]]=[perm[j],perm[i]];}
  const p=new Uint8Array(512); for(let i=0;i<512;i++)p[i]=perm[i&255];
  const g=new Float32Array(256); for(let i=0;i<256;i++)g[i]=r();
  const f=(x,y,per)=>{ const xi=Math.floor(x), yi=Math.floor(y), xf=x-xi, yf=y-yi; const u=xf*xf*(3-2*xf), v=yf*yf*(3-2*yf);
    const X0=((xi%per)+per)%per, Y0=((yi%per)+per)%per, X1=(X0+1)%per, Y1=(Y0+1)%per;
    const a=g[p[X0+p[Y0]]], b=g[p[X1+p[Y0]]], c=g[p[X0+p[Y1]]], d=g[p[X1+p[Y1]]];
    return a+(b-a)*u+(c-a)*v+(a-b-c+d)*u*v; };
  return (x,y,per=16,oct=4)=>{ let s=0,a=0.5,fr=1,n=0; for(let o=0;o<oct;o++){ s+=a*f(x*fr,y*fr,per*fr); n+=a; a*=0.5; fr*=2;} return s/n; };
}
const noise = makeNoise(7);
function noiseCanvas(S, cells, fn, oct=4){ const [c,g]=mkCanvas(S,S); const im=g.createImageData(S,S); const d=im.data;
  for(let y=0;y<S;y++)for(let x=0;x<S;x++){ const v=noise(x/S*cells,y/S*cells,cells,oct); const col=fn(v,x,y); const i=(y*S+x)*4; d[i]=col[0];d[i+1]=col[1];d[i+2]=col[2];d[i+3]=col.length>3?col[3]:255; }
  g.putImageData(im,0,0); return [c,g]; }
function heightToNormal(hc, S, strength, tiltCanvas){ // height canvas (gray) [+ optional per-shard tilt canvas] -> normal canvas
  const hd = hc.getContext('2d').getImageData(0,0,S,S).data; const td = tiltCanvas ? tiltCanvas.getContext('2d').getImageData(0,0,S,S).data : null;
  const [c,g]=mkCanvas(S,S); const im=g.createImageData(S,S); const d=im.data; const H=(x,y)=>hd[((((y+S)%S)*S+((x+S)%S))*4)]/255;
  for(let y=0;y<S;y++)for(let x=0;x<S;x++){ let nx=(H(x-1,y)-H(x+1,y))*strength, ny=(H(x,y-1)-H(x,y+1))*strength; const i=(y*S+x)*4;
    if(td && td[i+3]>0){ nx += (td[i]/255-0.5)*0.9; ny += (td[i+1]/255-0.5)*0.9; }
    const l=Math.hypot(nx,ny,1); d[i]=(nx/l*0.5+0.5)*255; d[i+1]=(ny/l*0.5+0.5)*255; d[i+2]=(1/l*0.5+0.5)*255; d[i+3]=255; }
  g.putImageData(im,0,0); return c; }

// Wat Arun porcelain: broken Chinese plates & seashells set as flowers into off-white/grey lime stucco. 1 tile = 2 m.
const MOSAIC_M = 4.5;
function makeMosaic(){
  const S = TQ.mosaic, k = S/2048;
  const [c,g] = mkCanvas(S,S);          // albedo
  const [cm,gm] = mkCanvas(S,S);        // R = clearcoat mask (glaze), G = roughness
  const [ch,gh] = mkCanvas(S,S);        // height
  const [ct,gt] = mkCanvas(S,S);        // per-shard tilt (sparkle)
  if (plasterImg) { for(let y=0;y<S;y+=S/2) for(let x=0;x<S;x+=S/2) g.drawImage(plasterImg, x, y, S/2, S/2); g.fillStyle='rgba(214,206,190,0.55)'; g.fillRect(0,0,S,S); }
  else { g.fillStyle='#d8d0c0'; g.fillRect(0,0,S,S); }
  // lime stucco tonal variation
  const nimg = g.getImageData(0,0,S,S); const nd=nimg.data;
  for(let y=0;y<S;y+=1) for(let x=0;x<S;x+=1){ const v=noise(x/S*10,y/S*10,10,5); const i=(y*S+x)*4; const b=0.86+0.22*v; nd[i]*=b; nd[i+1]*=b; nd[i+2]*=b*0.98; }
  g.putImageData(nimg,0,0);
  gm.fillStyle='rgb(0,215,0)'; gm.fillRect(0,0,S,S); gh.fillStyle='rgb(70,70,70)'; gh.fillRect(0,0,S,S); gt.clearRect(0,0,S,S);
  const glazes = ['#f2efe6','#f5f3ec','#e9e4d6','#9fc6d6','#7aa7c7','#3f6fa6','#86b89a','#5f9a72','#e7a99c','#d9776a','#e9cd72','#d9a441','#c9c2e0','#f0e0c0'];
  const wrap = (fn) => { for(const ox of [-S,0,S]) for(const oy of [-S,0,S]) { fn(ox,oy); } };
  function shard(path, col, opts={}){
    const rough = Math.floor(R(14,70)); const tx=R(0.15,0.85), ty=R(0.15,0.85);
    wrap((ox,oy)=>{
      g.save(); g.translate(ox,oy); path(g); const gr=g.createLinearGradient(0,0,S*0.002,S*0.002); g.fillStyle=col; g.fill();
      g.lineWidth=2.2*k; g.strokeStyle='rgba(255,255,255,0.55)'; if(opts.rim!==false) g.stroke(); g.lineWidth=1.2*k; g.strokeStyle='rgba(70,62,52,0.55)'; g.stroke(); g.restore();
      gm.save(); gm.translate(ox,oy); path(gm); gm.fillStyle='rgb(255,'+rough+',0)'; gm.fill(); gm.restore();
      gh.save(); gh.translate(ox,oy); path(gh); gh.fillStyle='rgb(200,200,200)'; gh.fill(); gh.lineWidth=2*k; gh.strokeStyle='rgb(150,150,150)'; gh.stroke(); gh.restore();
      gt.save(); gt.translate(ox,oy); path(gt); gt.fillStyle='rgb('+Math.floor(tx*255)+','+Math.floor(ty*255)+',0)'; gt.fill(); gt.restore(); });
  }
  const petal = (cx,cy,len,wid,ang) => ctx => { ctx.beginPath(); const ca=Math.cos(ang), sa=Math.sin(ang); const P=(u,v)=>[cx+ca*u-sa*v, cy+sa*u+ca*v];
    let p=P(0,0); ctx.moveTo(p[0],p[1]); p=P(len*0.45,-wid); let q=P(len,0); ctx.quadraticCurveTo(p[0],p[1],q[0],q[1]); p=P(len*0.45,wid); q=P(0,0); ctx.quadraticCurveTo(p[0],p[1],q[0],q[1]); ctx.closePath(); };
  const disc = (cx,cy,r) => ctx => { ctx.beginPath(); ctx.arc(cx,cy,r,0,Math.PI*2); };
  const shell = (cx,cy,r,ang) => ctx => { ctx.beginPath(); ctx.moveTo(cx,cy); ctx.arc(cx,cy,r,ang-0.9,ang+0.9); ctx.closePath(); };
  function flower(cx,cy,rad){
    const petals = pick([8,8,10,12,6]); const pc = pick(glazes), pc2 = pick(glazes), cc = pick(['#e9cd72','#3f6fa6','#d9776a','#f2efe6']);
    for(let p=0;p<petals;p++){ const a=p/petals*Math.PI*2+R(-0.06,0.06); shard(petal(cx,cy,rad*R(0.92,1.05),rad*0.24,a), p%2?pc:pc2); }
    for(let p=0;p<petals;p++){ const a=(p+0.5)/petals*Math.PI*2; shard(petal(cx,cy,rad*0.55,rad*0.14,a), pick(glazes)); }
    shard(disc(cx,cy,rad*0.2), cc); shard(disc(cx,cy,rad*0.09), pick(glazes));
  }
  // band layout (vertical, repeats every 2 m): big flowers | diamond border | vine with leaves & shells | scale border
  const rowY = [0.0, 0.30, 0.36, 0.86, 1.0].map(v=>v*S);
  // big flowers, packed edge to edge with leaf sprays between
  const nF = 8; for(let i=0;i<nF;i++){ const cx=(i+0.5)/nF*S, cy=(rowY[0]+rowY[1])/2; flower(cx,cy,S*0.056*R(0.95,1.05));
    for(const s of [-1,1]) for(let l=0;l<3;l++){ const a=s*(0.4+l*0.5); const lx=cx+s*S*0.062, ly=cy+(l-1)*S*0.045; shard(petal(lx,ly,S*0.026,S*0.009,a+(s<0?Math.PI:0)), pick(['#86b89a','#5f9a72','#7fb08f'])); }
    for(const dy of [-1,1]) flower(cx+S/nF/2, cy+dy*S*0.105, S*0.026); }
  // diamond border
  const nD = 48; for(let i=0;i<nD;i++){ const cx=(i+0.5)/nD*S, cy=(rowY[1]+rowY[2])/2, r=S*0.016;
    shard(ctx=>{ ctx.beginPath(); ctx.moveTo(cx,cy-r); ctx.lineTo(cx+r*0.8,cy); ctx.lineTo(cx,cy+r); ctx.lineTo(cx-r*0.8,cy); ctx.closePath(); }, i%2?'#3f6fa6':'#e9cd72'); }
  // dense field: staggered grid of medium flowers, leaves, seashells and plate chips covering most of the stucco
  const gx=11, gy=5; for(let yy=0;yy<gy;yy++) for(let xx=0;xx<gx;xx++){ const cx=((xx+0.5+(yy%2)*0.5)/gx)*S+R(-6,6)*k, cy=rowY[2]+(yy+0.5)/gy*(rowY[3]-rowY[2])+R(-6,6)*k; flower(cx,cy,S*R(0.03,0.038)); }
  for(let i=0;i<360;i++){ const cx=R(0,S), cy=R(rowY[2]+S*0.01, rowY[3]-S*0.01); shard(petal(cx,cy,S*R(0.012,0.022),S*0.006,R(0,6.28)), pick(['#86b89a','#5f9a72','#7fb08f','#9cc7a6'])); }
  for(let i=0;i<160;i++){ const cx=R(0,S), cy=R(rowY[2], rowY[3]); const r=S*R(0.008,0.013), a=R(0,6.28);
    shard(shell(cx,cy,r,a), pick(['#f5f1e6','#efe6d4','#f8f5ee'])); }
  for(let i=0;i<2600;i++){ const x=R(0,S), y=R(0,S), s=R(3,9)*k, a=R(0,6.28);
    shard(ctx=>{ ctx.beginPath(); ctx.moveTo(x+Math.cos(a)*s,y+Math.sin(a)*s); ctx.lineTo(x+Math.cos(a+2.1)*s,y+Math.sin(a+2.1)*s); ctx.lineTo(x+Math.cos(a+4.0)*s*0.8,y+Math.sin(a+4.0)*s*0.8); ctx.closePath(); }, pick(glazes), {rim:false}); }
  // scale border (overlapping shell scales)
  const nS = 64; for(let r2=0;r2<2;r2++) for(let i=0;i<nS;i++){ const cx=(i+0.5*r2+0.5)/nS*S, cy=rowY[3]+S*(0.035+r2*0.05), rr=S*0.014;
    shard(ctx=>{ ctx.beginPath(); ctx.arc(cx,cy,rr,Math.PI,0); ctx.lineTo(cx+rr,cy+rr*0.6); ctx.lineTo(cx-rr,cy+rr*0.6); ctx.closePath(); }, r2? '#f2efe6' : pick(['#9fc6d6','#86b89a','#f2efe6'])); }
  // fine grit / chips in stucco
  for(let i=0;i<5000*k*k;i++){ g.fillStyle='rgba('+(R(0,1)<0.5?'60,55,48':'255,255,250')+','+R(0.05,0.18)+')'; g.fillRect(R(0,S),R(0,S),R(1,3)*k,R(1,3)*k); }
  const rep=[1/MOSAIC_M, 1/MOSAIC_M];
  const map = tex(c,{repeat:rep}), rm = tex(cm,{srgb:false,repeat:rep}), nm = tex(heightToNormal(ch,S,2.2,ct),{srgb:false,repeat:rep});
  return { map, rm, nm };
}
// Weathering: rain streaks + blotches (multiplied into albedo at a 10 m scale)
function makeGrime(){
  const S=512; const [c,g] = noiseCanvas(S, 6, v=>{ const b = 255*(1-0.2*Math.pow(v,1.8)); return [b, b*0.985, b*0.955]; }, 5);
  for (let i=0;i<420;i++){ const x=R(0,S), y=R(-60,S), len=R(30,240), w=R(1,6); const gr = g.createLinearGradient(0,y,0,y+len);
    const a = R(0.04,0.22); gr.addColorStop(0,'rgba(45,42,34,'+a+')'); gr.addColorStop(0.3,'rgba(45,42,34,'+a*0.8+')'); gr.addColorStop(1,'rgba(45,42,34,0)'); g.fillStyle=gr;
    for (const ox of [-S,0,S]) g.fillRect(x+ox,y,w,len); }
  for (let i=0;i<40;i++){ const x=R(0,S), y=R(0,S), r=R(10,50); const gr=g.createRadialGradient(x,y,0,x,y,r); gr.addColorStop(0,'rgba(70,72,55,0.25)'); gr.addColorStop(1,'rgba(70,72,55,0)'); g.fillStyle=gr; g.fillRect(x-r,y-r,2*r,2*r); }
  return tex(c,{srgb:true});
}
const grimeTex = makeGrime();
function addGrime(mat, scale, key, extra=''){ mat.onBeforeCompile = sh => { sh.uniforms.grimeMap = { value: grimeTex };
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D grimeMap;')
      .replace('#include <map_fragment>', '#include <map_fragment>\n#ifdef USE_MAP\n diffuseColor.rgb *= texture2D(grimeMap, vMapUv*'+scale.toFixed(4)+').rgb;\n#endif\n'+extra); };
  mat.customProgramCacheKey = () => 'grime'+key; return mat; }
function cloneRep(t, r){ if(!t) return null; const c=t.clone(); c.repeat.set(r,r); c.needsUpdate=true; return c; }

function makeLeafCluster(seed, hueBase){ // RGBA leaf-spray card for broadleaf trees
  const r=mulberry32(seed); const S=512; const [c,g]=mkCanvas(S,S); g.clearRect(0,0,S,S);
  g.strokeStyle='rgba(70,55,35,0.9)'; g.lineWidth=4; g.beginPath(); g.moveTo(S*0.5,S); g.quadraticCurveTo(S*0.45,S*0.6,S*0.5,S*0.25); g.stroke();
  for(let i=0;i<150;i++){ const a=r()*Math.PI*2, d=Math.pow(r(),0.6)*S*0.42; const x=S*0.5+Math.cos(a)*d, y=S*0.47+Math.sin(a)*d*0.95; const L=S*(0.035+r()*0.03), W=L*0.42, ang=r()*Math.PI*2;
    const l=0.18+r()*0.2; g.fillStyle='hsl('+(hueBase+r()*18-9)+','+(38+r()*25)+'%,'+(l*100)+'%)';
    g.save(); g.translate(x,y); g.rotate(ang); g.beginPath(); g.ellipse(0,0,L,W,0,0,Math.PI*2); g.fill(); g.strokeStyle='rgba(255,255,220,0.08)'; g.lineWidth=1; g.beginPath(); g.moveTo(-L,0); g.lineTo(L,0); g.stroke(); g.restore(); }
  const t=tex(c); t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping; return t; }
function makeFrond(){ const S=512; const [c,g]=mkCanvas(S/2,S); g.clearRect(0,0,S/2,S); const W=S/2;
  g.strokeStyle='#6b6a33'; g.lineWidth=5; g.beginPath(); g.moveTo(W/2,S); g.lineTo(W/2,0); g.stroke();
  for(let i=0;i<70;i++){ const y=i/70*S; const len=W*0.48*Math.sin(Math.PI*(0.08+0.92*i/70)); for(const s of [-1,1]){ g.strokeStyle='hsl('+R(62,88)+','+R(30,50)+'%,'+R(18,32)+'%)'; g.lineWidth=R(3,5); g.beginPath(); g.moveTo(W/2,y); g.quadraticCurveTo(W/2+s*len*0.45,y+5,W/2+s*len,y+R(18,34)); g.stroke(); } }
  const t=tex(c); t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping; return t; }
function makeWaterNormals(){
  const S = 512; const h = new Float32Array(S*S); const waves=[]; const rr = mulberry32(99);
  for(let i=0;i<64;i++){ const ang=rr()*Math.PI*2; const f = Math.round(5+rr()*rr()*60); waves.push([Math.round(Math.cos(ang)*f), Math.round(Math.sin(ang)*f), rr()*6.28, 1/Math.pow(f,1.0)]); }
  for(let y=0;y<S;y++)for(let x=0;x<S;x++){ let s=0; for(const w of waves) s+= w[3]*Math.sin((w[0]*x+w[1]*y)/S*Math.PI*2+w[2]); h[y*S+x]=s; }
  const [c,g]=mkCanvas(S,S); const im=g.createImageData(S,S); const d=im.data; const str=9.0;
  for(let y=0;y<S;y++)for(let x=0;x<S;x++){ const dx=h[y*S+(x+1)%S]-h[y*S+(x-1+S)%S], dy=h[((y+1)%S)*S+x]-h[((y-1+S)%S)*S+x];
    let nx=-dx*str, ny=-dy*str, nz=1; const l=Math.hypot(nx,ny,nz); const i=(y*S+x)*4; d[i]=(nx/l*0.5+0.5)*255; d[i+1]=(ny/l*0.5+0.5)*255; d[i+2]=(nz/l*0.5+0.5)*255; d[i+3]=255; }
  g.putImageData(im,0,0); return tex(c,{srgb:false}); }
function makeFoam(){ const S=128; const [c,g]=mkCanvas(S,S*2); const im=g.createImageData(S,S*2); const d=im.data;
  for(let y=0;y<S*2;y++)for(let x=0;x<S;x++){ const v=y/(S*2); const u=(x/S-0.5)*2; const edge = Math.abs(Math.abs(u) - (0.12+v*0.85));
    const n=noise(x/S*10,y/S*10,16,4); let a = Math.max(0, 1-edge*6) * Math.pow(1-v,1.3) * (0.2+1.2*n*n) + Math.max(0,1-Math.abs(u)*4)*Math.pow(1-v,2.5)*0.9*n; a=Math.min(1,a);
    const i=(y*S+x)*4; d[i]=245;d[i+1]=240;d[i+2]=228;d[i+3]=a*255; }
  g.putImageData(im,0,0); return new THREE.CanvasTexture(c); }
function makeGablePanel(){ const S=256; const [c,g]=mkCanvas(S,S); g.fillStyle='#7e1d14'; g.fillRect(0,0,S,S);
  g.strokeStyle='rgba(222,175,80,0.95)'; g.lineWidth=3; for(let i=0;i<9;i++){ const x=R(20,S-20), y=R(20,S-20), r=R(14,34); g.beginPath(); for(let a=0;a<Math.PI*2;a+=Math.PI/4){ g.moveTo(x,y); g.quadraticCurveTo(x+Math.cos(a+0.4)*r*0.7,y+Math.sin(a+0.4)*r*0.7,x+Math.cos(a)*r,y+Math.sin(a)*r);} g.stroke(); }
  for(let i=0;i<600;i++){ g.fillStyle='rgba(240,200,110,'+R(0.2,0.6)+')'; g.fillRect(R(0,S),R(0,S),2,2); } return tex(c); }
function makeFacade(seed){ const r=mulberry32(seed); const S=256; const [c,g]=mkCanvas(S,S); const [ce,ge]=mkCanvas(S,S);
  const base=[[214,206,192],[196,190,180],[226,214,190],[180,184,186],[205,190,170]][Math.floor(r()*5)];
  const n=noiseCanvas(S,8,v=>{ const b=0.85+0.25*v; return base.map(x=>x*b); })[0]; g.drawImage(n,0,0); ge.fillStyle='#000'; ge.fillRect(0,0,S,S);
  const cols=4+Math.floor(r()*3), rows=6; for(let y=0;y<rows;y++) for(let x=0;x<cols;x++){ const w=S/cols*0.55, h=S/rows*0.5, px=(x+0.22)*S/cols, py=(y+0.25)*S/rows;
    g.fillStyle='rgba(40,46,54,0.92)'; g.fillRect(px,py,w,h); g.fillStyle='rgba(150,165,180,0.25)'; g.fillRect(px,py,w,h*0.35);
    if(r()<0.16){ ge.fillStyle='rgb('+Math.floor(200+r()*55)+','+Math.floor(150+r()*60)+','+Math.floor(80+r()*40)+')'; ge.fillRect(px+1,py+1,w-2,h-2); } }
  for(let i=0;i<30;i++){ g.fillStyle='rgba(40,35,30,'+R(0.05,0.15)+')'; g.fillRect(R(0,S),R(0,S),R(1,3),R(10,60)); }
  return { map: tex(c), em: tex(ce) }; }
function makeShophouse(seed){ const r=mulberry32(seed); const S=256; const [c,g]=mkCanvas(S,S);
  const base=[[206,186,140],[214,196,160],[180,190,170],[226,200,150],[200,170,150]][Math.floor(r()*5)];
  const n=noiseCanvas(S,10,v=>{ const b=0.82+0.28*v; return base.map(x=>x*b); })[0]; g.drawImage(n,0,0);
  const sh=['#4c6a5e','#7a3b2a','#3b4f6b','#6b4a2a','#2f5d55'][Math.floor(r()*5)];
  g.fillStyle=sh; g.fillRect(28,26,60,74); g.fillRect(168,26,60,74); g.fillStyle='rgba(0,0,0,0.25)'; for(let i=0;i<8;i++){ g.fillRect(28,30+i*9,60,2); g.fillRect(168,30+i*9,60,2); }
  g.fillStyle='rgba(0,0,0,0.3)'; g.fillRect(8,110,240,8); g.fillStyle='#2f2b27'; g.fillRect(14,140,228,116); for(let i=0;i<22;i++){ g.fillStyle='rgba(255,255,255,0.06)'; g.fillRect(14,142+i*5,228,1);}
  for(let i=0;i<40;i++){ g.fillStyle='rgba(40,35,25,'+R(0.05,0.2)+')'; g.fillRect(R(0,S),R(0,130),R(1,4),R(8,50)); }
  return tex(c); }
function makeCorrugated(){ const S=256; const [c,g]=mkCanvas(S,S); for(let x=0;x<S;x++){ const v=128+100*Math.sin(x/S*Math.PI*2*16); g.fillStyle='rgb('+v+','+v+','+v+')'; g.fillRect(x,0,1,S); } return heightToNormal(c,S,3.0); }

const mosaic = makeMosaic();
const waterNormals = makeWaterNormals();
const foamTex = makeFoam();
const leafTexA = makeLeafCluster(11, 95), leafTexB = makeLeafCluster(23, 80), leafTexC = makeLeafCluster(37, 105);
const frondTex = makeFrond();
const gableTex = makeGablePanel();
const corrN = tex(makeCorrugated(), {srgb:false, repeat:[1,1]});

// ------------------------------------------------------------------ materials
const M = {};
M.porcelain = addGrime(new THREE.MeshPhysicalMaterial({ map: mosaic.map, roughnessMap: mosaic.rm, clearcoatMap: mosaic.rm, normalMap: mosaic.nm, normalScale: new THREE.Vector2(1,1),
  roughness: 1.0, metalness: 0, clearcoat: 0.85, clearcoatRoughness: 0.07, specularIntensity: 0.9, envMapIntensity: 1.0, vertexColors: true }), MOSAIC_M/10, 'p');
M.porcelainNV = addGrime(M.porcelain.clone(), MOSAIC_M/10, 'pnv'); M.porcelainNV.vertexColors = false;
M.stucco = addGrime(new THREE.MeshStandardMaterial({ map: cloneRep(TX.plaster_c, 0.33), normalMap: cloneRep(TX.plaster_n, 0.33), roughnessMap: cloneRep(TX.plaster_r, 0.33), color: 0xf2ece0, roughness: 1 }), 0.3, 's');
M.stuccoAO = addGrime(M.stucco.clone(), 0.3, 'sao'); M.stuccoAO.vertexColors = true;
M.niche = new THREE.MeshStandardMaterial({ color: 0x23302a, roughness: 0.85 });
M.gold = new THREE.MeshPhysicalMaterial({ color: 0xd9a845, metalness: 1, roughness: 0.3, envMapIntensity: 1.2 });
M.bronze = new THREE.MeshPhysicalMaterial({ color: 0x8c7448, metalness: 1, roughness: 0.42 });
M.roofO = new THREE.MeshPhysicalMaterial({ map: cloneRep(TX.roof_c, 0.55), normalMap: cloneRep(TX.roof_n, 0.55), roughnessMap: cloneRep(TX.roof_r, 0.55), color: 0xffa060, roughness: 0.8, clearcoat: 0.5, clearcoatRoughness: 0.25, side: THREE.DoubleSide });
M.roofG = new THREE.MeshPhysicalMaterial({ map: cloneRep(TX.roof_c, 0.55), normalMap: cloneRep(TX.roof_n, 0.55), roughnessMap: cloneRep(TX.roof_r, 0.55), color: 0x6fb08a, roughness: 0.8, clearcoat: 0.5, clearcoatRoughness: 0.25, side: THREE.DoubleSide });
M.gable = new THREE.MeshStandardMaterial({ map: gableTex, roughness: 0.6, side: THREE.DoubleSide });
M.wood = addGrime(new THREE.MeshStandardMaterial({ map: cloneRep(TX.planks_c, 0.4), normalMap: cloneRep(TX.planks_n, 0.4), roughnessMap: cloneRep(TX.planks_r, 0.4), roughness: 1 }), 0.3, 'w');
M.deck = addGrime(new THREE.MeshStandardMaterial({ map: cloneRep(TX.planks_c, 0.3), normalMap: cloneRep(TX.planks_n, 0.3), roughnessMap: cloneRep(TX.planks_r, 0.3), color: 0xd8c8b0, roughness: 1 }), 0.15, 'dk');
M.pavers = addGrime(new THREE.MeshStandardMaterial({ map: cloneRep(TX.pavers_c, 0.4), normalMap: cloneRep(TX.pavers_n, 0.4), roughnessMap: cloneRep(TX.pavers_r, 0.4), color: 0xc9c6bd, roughness: 1 }), 0.12, 'pv');
M.concrete = addGrime(new THREE.MeshStandardMaterial({ map: cloneRep(TX.concrete_c, 0.25), normalMap: cloneRep(TX.concrete_n, 0.25), roughnessMap: cloneRep(TX.concrete_r, 0.25), color: 0xb8b0a2, roughness: 1 }), 0.2, 'c',
  ' { float wl = smoothstep(0.0, 1.6, vWPy); diffuseColor.rgb *= mix(vec3(0.42,0.40,0.32), vec3(1.0), wl); }');
M.ground = addGrime(new THREE.MeshStandardMaterial({ map: cloneRep(TX.ground_c, 0.12), normalMap: cloneRep(TX.ground_n, 0.12), roughnessMap: cloneRep(TX.ground_r, 0.12), color: 0xb0a890, roughness: 1 }), 0.1, 'g');
M.rail = new THREE.MeshStandardMaterial({ color: 0xdedbd0, roughness: 0.5, metalness: 0.3 });
M.steel = new THREE.MeshStandardMaterial({ color: 0x5d6266, roughness: 0.55, metalness: 0.7 });
M.redPost = new THREE.MeshStandardMaterial({ color: 0x8a2a1c, roughness: 0.55 });
M.bark = new THREE.MeshStandardMaterial({ map: cloneRep(TX.bark_c, 1), normalMap: cloneRep(TX.bark_n, 1), color: 0x9a8f80, roughness: 1 });
M.leafA = new THREE.MeshStandardMaterial({ map: leafTexA, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.75, vertexColors: true });
M.leafB = new THREE.MeshStandardMaterial({ map: leafTexB, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.75, vertexColors: true });
M.leafC = new THREE.MeshStandardMaterial({ map: leafTexC, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.75, vertexColors: true });
M.frond = new THREE.MeshStandardMaterial({ map: frondTex, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.7, vertexColors: true });
M.lamp = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffbf80, emissiveIntensity: 2.2 });
M.bulb = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffc890, emissiveIntensity: 0.45 });
M.rope = new THREE.MeshStandardMaterial({ color: 0x9c8a66, roughness: 0.9 });
M.rubber = new THREE.MeshStandardMaterial({ color: 0x1d1c1b, roughness: 0.85 });
M.corr = new THREE.MeshStandardMaterial({ color: 0x3d6f93, normalMap: corrN, roughness: 0.45, metalness: 0.5 });
// world-Y varying used by the concrete waterline stain
M.concrete.onBeforeCompile = (orig => sh => { orig(sh); sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vWPy;').replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vWPy = (modelMatrix * vec4(transformed,1.0)).y;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vWPy;'); })(M.concrete.onBeforeCompile);

// ------------------------------------------------------------------ geometry helpers
function redOutline(k, s){ const c = 1 - k*s; const q=[[1,-c],[1,c]]; let x=1,y=c;
  for(let i=1;i<=k;i++){ x-=s; q.push([x,y]); if(i<k){ y+=s; q.push([x,y]); } }
  const out=[]; for(let r=0;r<4;r++) for(const [a,b] of q){ let px=a,pz=b; for(let j=0;j<r;j++){ const t=px; px=-pz; pz=t; } out.push([px,pz]); }
  return out; }
function convexIdx(o){ const res=[]; const n=o.length; for(let i=0;i<n;i++){ const a=o[(i-1+n)%n], b=o[i], c=o[(i+1)%n];
  const cr=(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]); if(cr>1e-6) res.push(i); } return res; }
// ambient occlusion + water-stain factor per profile point (darker under overhangs and in the 2 m below every ledge)
function profileAO(profile){ const n=profile.length, out=new Float32Array(n);
  for(let j=0;j<n;j++){ const [r,y]=profile[j]; let over=0, stain=0;
    for(let k=j+1;k<n && profile[k][1] <= y+1.6;k++) over=Math.max(over, profile[k][0]-r);
    for(let k=j+1;k<n;k++){ const dy=profile[k][1]-y; if(dy>3) break; if(k>0 && profile[k-1][0]-profile[k][0] > 0.12*Math.max(1,r*0.05) && Math.abs(profile[k][1]-profile[k-1][1])<0.25){ stain=Math.max(stain, Math.exp(-dy/1.1)); } }
    out[j] = (1 - Math.min(1,Math.max(0,over)/0.5)*0.42) * (1 - 0.3*stain); }
  return out; }
// sweep a radial profile [[halfWidth,y],...] around an outline -> faceted geometry, UVs in metres, AO vertex colours
function sweep(profile, outline, ao=true){
  const n=outline.length; const cum=[0]; for(let i=0;i<n;i++){ const a=outline[i], b=outline[(i+1)%n]; cum.push(cum[i]+Math.hypot(b[0]-a[0],b[1]-a[1])); }
  const AO = ao ? profileAO(profile) : null; const P=[], N=[], U=[], C=[];
  for(let j=0;j<profile.length-1;j++){ const [r0,y0]=profile[j], [r1,y1]=profile[j+1]; const dr=r1-r0, dy=y1-y0; if (Math.abs(dr)<1e-6 && Math.abs(dy)<1e-6) continue;
    const a0 = AO?AO[j]:1, a1 = AO?AO[j+1]:1;
    for(let i=0;i<n;i++){ const a=outline[i], b=outline[(i+1)%n]; const ex=b[0]-a[0], ez=b[1]-a[1]; const el=Math.hypot(ex,ez); const nx=ez/el, nz=-ex/el; const d=a[0]*nx+a[1]*nz;
      let Nx=nx*dy, Ny=-dr*d, Nz=nz*dy; const l=Math.hypot(Nx,Ny,Nz)||1; Nx/=l;Ny/=l;Nz/=l;
      const up = Ny > 0.7 ? 0.86 : 1.0; const tintG = Ny > 0.7 ? 0.97 : 1.0;
      const A0=[r0*a[0],y0,r0*a[1]], B0=[r0*b[0],y0,r0*b[1]], A1=[r1*a[0],y1,r1*a[1]], B1=[r1*b[0],y1,r1*b[1]];
      const rm=(r0+r1)/2; const uA=cum[i]*rm, uB=cum[i+1]*rm; const horiz = Math.abs(dy) < 1e-6;
      const v0 = horiz ? r0 : y0, v1 = horiz ? r1 : y1;
      const col=(f)=>[f*up, f*up*tintG, f*up*0.97*tintG];
      const c0=col(a0), c1=col(a1);
      const tri=(p,q,w,tp,tq,tw,cp,cq,cw)=>{ P.push(...p,...q,...w); N.push(Nx,Ny,Nz,Nx,Ny,Nz,Nx,Ny,Nz); U.push(...tp,...tq,...tw); C.push(...cp,...cq,...cw); };
      tri(A0,B1,B0,[uA,v0],[uB,v1],[uB,v0],c0,c1,c0); tri(A0,A1,B1,[uA,v0],[uA,v1],[uB,v1],c0,c1,c1); } }
  const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); g.setAttribute('normal',new THREE.Float32BufferAttribute(N,3)); g.setAttribute('uv',new THREE.Float32BufferAttribute(U,2)); g.setAttribute('color',new THREE.Float32BufferAttribute(C,3)); return g; }
function mesh(geo, mat, {cast=true, recv=true}={}){ const m=new THREE.Mesh(geo,mat); m.castShadow=cast; m.receiveShadow=recv; return m; }
function instanced(geo, mat, mats, {cast=true, recv=true, colors=null}={}){ const im=new THREE.InstancedMesh(geo, mat, Math.max(1,mats.length)); mats.forEach((m,i)=>im.setMatrixAt(i,m)); im.count=mats.length; if(colors) colors.forEach((c,i)=>im.setColorAt(i,c)); im.castShadow=cast; im.receiveShadow=recv; im.instanceMatrix.needsUpdate=true; return im; }
function M4(x,y,z, rx=0,ry=0,rz=0, sx=1,sy=1,sz=1){ return new THREE.Matrix4().compose(new THREE.Vector3(x,y,z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx,ry,rz,'YXZ')), new THREE.Vector3(sx,sy,sz)); }
function boxUV(w,h,d, uvScale=1){ const g=new THREE.BoxGeometry(w,h,d); const uv=g.attributes.uv, p=g.attributes.position, n=g.attributes.normal;
  for(let i=0;i<uv.count;i++){ const ax=Math.abs(n.getX(i)), ay=Math.abs(n.getY(i)); let u,v; if(ay>0.5){u=p.getX(i);v=p.getZ(i);} else if(ax>0.5){u=p.getZ(i);v=p.getY(i);} else {u=p.getX(i);v=p.getY(i);} uv.setXY(i,u*uvScale,v*uvScale); }
  return g; }
const stripUV = g => { g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; };
function withColor(g, f=1){ const n=g.attributes.position.count; const c=new Float32Array(n*3).fill(f); g.setAttribute('color', new THREE.BufferAttribute(c,3)); return g; }

// ------------------------------------------------------------------ the temple (proportions from reference photos: ~72 m central prang)
const temple = new THREE.Group(); scene.add(temple);
const TEMPLE = new THREE.Vector3(0, 1.8, -186);
temple.position.copy(TEMPLE);
const OUT = redOutline(3, 0.085);
const CONVEX = convexIdx(OUT);
const finialMats=[], balMats=[], stepMats=[], stringerMats=[], lampDots=[], figMats=[], devaMats=[], parapetMats=[];
const finialGeo = (()=>{ const s=new THREE.Shape(); s.moveTo(-0.5,0); s.quadraticCurveTo(-0.55,0.55,0,1.0); s.quadraticCurveTo(0.55,0.55,0.5,0); s.lineTo(-0.5,0);
  const g=new THREE.ExtrudeGeometry(s,{depth:0.25,bevelEnabled:false}); g.translate(0,0,-0.125); return withColor(stripUV(g)); })();
// small "supporting figure" (yaksha / monkey / deva caryatid) — tiny, mosaic-clad, read as relief frieze
const figureGeo = (()=>{ // squatting yaksha / monkey caryatid with raised arms holding up the cornice (height 1)
  const C=(r0,r1,h,x0,y0,x1,y1,z=0)=>{ const g=new THREE.CylinderGeometry(r1,r0,h,7); const ang=Math.atan2(x1-x0,y1-y0); g.rotateZ(-ang); g.translate((x0+x1)/2,(y0+y1)/2,z); return g; };
  const parts=[ C(0.07,0.06,0.3,-0.2,0.02,-0.26,0.3), C(0.07,0.06,0.3,0.2,0.02,0.26,0.3), C(0.08,0.07,0.26,-0.26,0.3,-0.1,0.42), C(0.08,0.07,0.26,0.26,0.3,0.1,0.42),
    new THREE.CylinderGeometry(0.17,0.13,0.36,8).scale(1,1,0.72).translate(0,0.6,0), new THREE.SphereGeometry(0.17,8,6).scale(1,0.55,0.72).translate(0,0.78,0),
    new THREE.SphereGeometry(0.105,9,7).translate(0,0.9,0.02), new THREE.ConeGeometry(0.075,0.16,7).translate(0,1.02,0.0),
    C(0.05,0.045,0.24,-0.17,0.76,-0.24,0.98), C(0.05,0.045,0.24,0.17,0.76,0.24,0.98) ];
  return withColor(mergeGeometries(parts.map(stripUV)), 0.92); })();

function towerProfile(S){ // S scales the whole tower; tiers follow the slender corn-cob silhouette of the real prang
  const p=[]; const add=(r,y)=>p.push([r*S,y*S]); const tiers=[];
  add(10.2,0);add(10.6,0.5);add(10.6,1.0);add(9.9,1.5);add(9.9,3.2);add(10.3,3.6);add(10.3,4.0);add(9.5,4.6);add(9.2,6.0);
  add(9.0,6.2); add(8.8,14.5); add(9.4,14.9); add(9.4,15.6); add(8.7,16.2);
  const n=12, y0=16.2, y1=43.6, h=(y1-y0)/n;
  for(let i=0;i<n;i++){ const t=(i+0.5)/n; const rE=1.8+7.0*Math.pow(1-Math.pow(t,1.75),0.8); const yb=y0+i*h;
    add(rE*0.93,yb); add(rE*1.07,yb+0.12*h); add(rE*1.07,yb+0.26*h); add(rE*0.95,yb+0.36*h); add(rE*0.97,yb+0.86*h); add(rE*0.9,yb+h);
    tiers.push({ r: rE*1.07*S, y: (yb+0.26*h)*S, rE: rE*S, band: [ (yb+0.38*h)*S, (yb+0.84*h)*S, rE*0.96*S ] }); }
  add(2.1,43.6); add(2.35,43.9); add(1.65,44.6); add(1.85,45.2); add(1.25,46.0); add(1.4,46.6); add(0.9,47.4); add(1.0,47.9); add(0.55,48.6); add(0,48.8);
  return { p, tiers, top: 48.8*S };
}
function spireGeo(S){ // Phra Phai trident (Vajra) on a ringed metal mast
  const pts=[[0.34,0],[0.34,1.6],[0.55,1.8],[0.25,2.1],[0.25,3.4],[0.44,3.6],[0.2,3.9],[0.2,5.0],[0.36,5.2],[0.14,5.5],[0.12,6.6]].map(([r,y])=>new THREE.Vector2(r*S,y*S));
  const g=new THREE.LatheGeometry(pts, 12); const parts=[g];
  const prong=(ang,len)=>{ const c=new THREE.CylinderGeometry(0.035*S,0.06*S,len*S,6); c.translate(0,len*S/2,0); c.rotateZ(ang); c.translate(0,6.5*S,0); return c; };
  parts.push(prong(0,2.4), prong(-0.32,1.5), prong(0.32,1.5));
  for(const a of [-0.32,0.32]){ const b=new THREE.SphereGeometry(0.09*S,8,6); b.translate(Math.sin(-a)*1.5*S, 6.5*S+Math.cos(a)*1.5*S, 0); parts.push(b); }
  const tip=new THREE.ConeGeometry(0.07*S,0.4*S,6); tip.translate(0,8.9*S+0.2*S,0); parts.push(tip);
  return mergeGeometries(parts.map(stripUV)); }
function erawanGeo(S){ // Indra on the three-headed elephant Erawan, mosaic-clad relief in each niche
  const p=[ new THREE.SphereGeometry(1,14,10).scale(1.25,0.85,0.75).translate(0,1.4,0) ];
  for(const x of [-0.7,0,0.7]){ p.push(new THREE.SphereGeometry(0.42,10,8).translate(x,2.05,0.55)); p.push(new THREE.CylinderGeometry(0.1,0.16,1.1,6).translate(x,1.45,0.85));
    p.push(new THREE.SphereGeometry(0.3,8,6).scale(1,1.2,0.3).translate(x+(x<0?-0.32:0.32)*0.6,2.05,0.42)); }
  for(const x of [-0.6,0.6]) for(const z of [-0.3,0.3]) p.push(new THREE.CylinderGeometry(0.2,0.22,0.9,8).translate(x,0.45,z));
  p.push(new THREE.CapsuleGeometry(0.3,0.6,4,8).translate(0,2.75,-0.1)); p.push(new THREE.SphereGeometry(0.2,8,6).translate(0,3.35,-0.1)); p.push(new THREE.ConeGeometry(0.16,0.5,8).translate(0,3.75,-0.1));
  const g=mergeGeometries(p.map(stripUV)); g.scale(S,S,S); return withColor(g,0.9); }
function niche(S, parent, y0, r, side){ // tall pointed-arch portico with dark recess + Erawan relief
  const g=new THREE.Group(); const w=5.4*S, h=7.2*S, d=1.5*S;
  const body=mesh(withColor(boxUV(w,h,d,1),0.95), M.porcelain); body.position.set(0,h/2,0); g.add(body);
  for(const layer of [0,1]){ const sc=1-layer*0.12; const shape=new THREE.Shape(); shape.moveTo(-w*0.56*sc,0); shape.quadraticCurveTo(-w*0.5*sc,h*0.5*sc,0,h*0.72*sc); shape.quadraticCurveTo(w*0.5*sc,h*0.5*sc,w*0.56*sc,0); shape.lineTo(-w*0.56*sc,0);
    const ped=mesh(withColor(new THREE.ExtrudeGeometry(shape,{depth:d*(1.1+layer*0.25),bevelEnabled:false}),0.95), M.porcelain); ped.position.set(0,h+layer*0.25*S,-d*0.55); g.add(ped); }
  const rec=mesh(new THREE.BoxGeometry(w*0.64,h*0.78,0.2*S), M.niche); rec.position.set(0,h*0.45,d/2+0.02*S); g.add(rec);
  const fig=mesh(erawanGeo(S*0.95), M.porcelain); fig.position.set(0,0.15*S,d/2+0.25*S); g.add(fig);
  for(const sx of [-1,1]){ const col=mesh(withColor(boxUV(0.5*S,h*0.9,0.5*S,1),0.9), M.porcelain); col.position.set(sx*w*0.36,h*0.45,d/2+0.2*S); g.add(col); }
  g.rotation.y = side*Math.PI/2; const dir=new THREE.Vector3(Math.sin(side*Math.PI/2),0,Math.cos(side*Math.PI/2));
  g.position.copy(dir.multiplyScalar(r+d*0.25)).setY(y0); parent.add(g); }
function alongOutline(hw, spacing, fn, skipStairs=0){ // walk the outline edges, calling fn(x,z,angle) every 'spacing' m
  const n=OUT.length; for(let i=0;i<n;i++){ const a=OUT[i], b=OUT[(i+1)%n]; const len=Math.hypot(b[0]-a[0],b[1]-a[1])*hw; const cnt=Math.max(1,Math.floor(len/spacing));
    const ex=(b[0]-a[0]), ez=(b[1]-a[1]); const ang=Math.atan2(ez, -ex) ; // facing outward
    for(let j=0;j<cnt;j++){ const t=(j+0.5)/cnt; const x=(a[0]+ex*t)*hw, z=(a[1]+ez*t)*hw;
      if(skipStairs){ const lat = Math.abs(Math.abs(a[0])>0.99 && Math.abs(b[0])>0.99 ? z : (Math.abs(a[1])>0.99 && Math.abs(b[1])>0.99 ? x : 99)); if(lat < skipStairs) continue; }
      fn(x,z,Math.atan2(ez,-ex)+Math.PI/2*0, ex, ez); } } }
function stairs(off, hwFrom, run, y0, y1, width){ // steep porcelain stairs on 4 sides
  const rise=y1-y0; const nSteps=Math.max(3,Math.round(rise/0.3)); const tr=run/nSteps, rs=rise/nSteps;
  for(let s4=0;s4<4;s4++){ const ang=s4*Math.PI/2; const dx=Math.sin(ang), dz=Math.cos(ang);
    for(let i=0;i<nSteps;i++){ const depth=run-i*tr; const dist=hwFrom+depth/2; const yy=y0+(i+0.5)*rs;
      stepMats.push(M4(off.x+dx*dist, off.y+yy, off.z+dz*dist, 0,ang,0, width, rs, depth)); }
    const L=Math.hypot(rise,run), slope=Math.atan2(rise,run);
    for(const sd of [-1,1]){ const px=dz*sd*(width/2+0.3), pz=-dx*sd*(width/2+0.3); const dist=hwFrom+run/2;
      stringerMats.push(M4(off.x+dx*dist+px, off.y+y0+rise/2+0.5, off.z+dz*dist+pz, slope,ang,0, 0.6, 1.0, L+0.4)); } } }

function buildPrang(off, S, terraces, opts={}){
  const grp = new THREE.Group(); grp.position.copy(off); temple.add(grp);
  let baseY = 0; const stairW=(opts.stairW||3.2)*S;
  terraces.forEach((t,ti)=>{ const {hw,y0,y1} = t; const H=y1-y0; const fb = Math.min(1.6*S, H*0.28);
    const prof=[[hw+0.7*S,y0],[hw+0.7*S,y0+0.6*S],[hw+0.25*S,y0+0.9*S],[hw+0.25*S,y1-fb-0.5*S],[hw,y1-fb-0.4*S],[hw-0.3*S,y1-fb-0.3*S],[hw-0.3*S,y1-0.5*S],[hw+0.35*S,y1-0.4*S],[hw+0.5*S,y1-0.1*S],[hw+0.5*S,y1],[0,y1]];
    grp.add(mesh(sweep(prof, OUT), M.porcelain));
    // frieze of supporting figures in the recessed band under each terrace cornice
    if (TQ.figs) alongOutline(hw-0.15*S, 1.25*S, (x,z,_a,ex,ez)=>{ const yaw=Math.atan2(ez,-ex)-Math.PI/2; figMats.push(M4(off.x+x, off.y+y1-fb-0.3*S, off.z+z, 0, Math.atan2(-ez, ex)+Math.PI/2*0, 0, fb*0.95, fb*0.95, fb*0.95)); });
    // parapet with gaps for the stairs, balusters on top
    alongOutline(hw+0.25*S, 0.9*S, (x,z,_a,ex,ez)=>{ parapetMats.push(M4(off.x+x, off.y+y1+0.5*S, off.z+z, 0, Math.atan2(ex,ez), 0, 0.42*S, 1.0*S, 0.96*S)); }, stairW/2+0.5*S);
    alongOutline(hw+0.25*S, 1.8*S, (x,z)=>{ balMats.push(M4(off.x+x, off.y+y1+1.0*S, off.z+z, 0,0,0, S,S,S)); }, stairW/2+0.5*S);
    const run = H*0.58; stairs(off, hw+0.25*S, run, y0, y1+0.15, stairW*(ti===0?1.15:1));
    for (const c of CONVEX) lampDots.push(new THREE.Vector3(off.x+OUT[c][0]*(hw+0.4*S), off.y+y1+1.2*S, off.z+OUT[c][1]*(hw+0.4*S)));
    baseY = y1; });
  const tp = towerProfile(S*(opts.towerS||1)); const tw = mesh(sweep(tp.p, OUT), M.porcelain); tw.position.y = baseY; grp.add(tw);
  tp.tiers.forEach((tr,i)=>{ for(const c of CONVEX){ const o=OUT[c]; const ang=Math.atan2(o[0],o[1]); const s=tr.rE*0.16;
      finialMats.push(M4(off.x+o[0]*tr.r, off.y+baseY+tr.y, off.z+o[1]*tr.r, 0, ang, 0, s, s*1.6, s)); }
    if (TQ.figs){ const [ya,yb2,rr]=tr.band; const fh=(yb2-ya)*0.95; alongOutline(rr, Math.max(fh*0.9, 0.5), (x,z,_a,ex,ez)=>{ devaMats.push(M4(off.x+x, off.y+baseY+ya, off.z+z, 0, Math.atan2(-ez, ex), 0, fh, fh, fh)); }); } });
  const ts = S*(opts.towerS||1);
  const sp = mesh(spireGeo(ts), M.bronze); sp.position.y = baseY + tp.top - 0.3*ts; grp.add(sp);
  for(let s=0;s<4;s++) niche(ts, grp, baseY + 6.2*ts, 8.9*ts, s);
  return { top: baseY + tp.top + 9.3*ts, baseY };
}
// central prang: 3 terraces (to 22 m), tower scaled 0.92 -> ~72 m with the Phra Phai
const central = buildPrang(new THREE.Vector3(0,0,0), 1, [ {hw:27,y0:0,y1:6.5}, {hw:21,y0:6.5,y1:14}, {hw:15.5,y0:14,y1:22} ], { towerS: 0.92 });
for (const [sx,sz] of [[-1,-1],[1,-1],[-1,1],[1,1]]) buildPrang(new THREE.Vector3(sx*40, 0, sz*40), 0.44, [ {hw:10,y0:0,y1:4.5}, {hw:8,y0:4.5,y1:9} ], { towerS: 0.95, stairW: 4 });

// Mondops (square pavilions with stepped spires) at the cardinal points
const OUT2 = redOutline(2, 0.12);
function mondop(x,z,rotY){
  const g=new THREE.Group(); g.position.set(x,0,z); g.rotation.y=rotY; temple.add(g);
  const prof=[[4.8,0],[4.8,0.5],[4.4,0.8],[4.4,1.8],[4.6,2.0],[3.7,2.2],[3.7,7.2],[4.8,7.5],[4.6,7.9],[3.5,8.1],[3.5,8.9],[4.0,9.1],[3.0,9.4],[3.0,10.1],[3.4,10.3],[2.5,10.6],[2.5,11.2],[2.8,11.4],[1.9,11.7],[1.9,12.3],[2.1,12.5],[1.2,12.9],[1.2,13.6],[0.75,14.1],[0.55,15.8],[0.3,17.0],[0,18.6]];
  g.add(mesh(sweep(prof, OUT2), M.porcelain));
  for(let s=0;s<4;s++) niche(0.46, g, 2.2, 3.7, s);
  const st=mesh(withColor(boxUV(2.6,1.6,2.6,0.5),0.9), M.porcelain); st.position.set(0,0.8,5.6); g.add(st);
}
mondop(0,-40,Math.PI); mondop(0,40,0); mondop(-40,0,-Math.PI/2); mondop(40,0,Math.PI/2);

// courtyard paving, low enclosure wall, kinnari/guardian bases
{ const pv = mesh(boxUV(124,0.6,124,1), M.pavers, {cast:false}); pv.position.set(0,-0.25,0); temple.add(pv);
  const encl = mesh(sweep([[60,0],[60,1.3],[59.5,1.3],[59.5,0]], OUT, false), M.stucco); temple.add(encl);
  alongOutline(60, 2.6, (x,z)=>{ balMats.push(M4(x, 1.3, z, 0,0,0, 0.8,0.8,0.8)); }); }

// instanced decorative elements (world-space matrices)
{ const parGeo = withColor(boxUV(1,1,1,1), 0.93);
  temple.add(instanced(finialGeo, M.porcelain, finialMats));
  const balGeo = withColor(mergeGeometries([new THREE.CylinderGeometry(0.16,0.2,0.5,6).translate(0,0.25,0), new THREE.SphereGeometry(0.2,8,6).scale(1,1.4,1).translate(0,0.65,0)].map(stripUV)), 0.95);
  temple.add(instanced(balGeo, M.porcelain, balMats, {cast:false}));
  temple.add(instanced(withColor(boxUV(1,1,1,1),0.97), M.porcelain, stepMats));
  temple.add(instanced(withColor(new THREE.BoxGeometry(1,1,1),0.92), M.porcelain, stringerMats));
  temple.add(instanced(parGeo, M.porcelain, parapetMats));
  if (TQ.figs){ temple.add(instanced(figureGeo, M.porcelain, figMats, {cast:false})); temple.add(instanced(figureGeo, M.porcelain, devaMats, {cast:false})); }
  const dots = instanced(new THREE.SphereGeometry(0.16,8,6), M.bulb, lampDots.map(p=>M4(p.x,p.y,p.z)), {cast:false, recv:false}); temple.add(dots);
}

// ------------------------------------------------------------------ Thai roofs (layered, glazed tiles, gilded bargeboards, chofa, bai raka)
function prismGeo(L,W,H){ const P=[],U=[]; const w=W/2, l=L/2; const sl=Math.hypot(w,H);
  const quad=(a,b,c,d,ua,ub,uc,ud)=>{ P.push(...a,...b,...c,...a,...c,...d); U.push(...ua,...ub,...uc,...ua,...uc,...ud); };
  quad([-w,0,-l],[-w,0,l],[0,H,l],[0,H,-l],[-l,0],[l,0],[l,sl],[-l,sl]);
  quad([w,0,l],[w,0,-l],[0,H,-l],[0,H,l],[-l,0],[l,0],[l,sl],[-l,sl]);
  const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); g.setAttribute('uv',new THREE.Float32BufferAttribute(U,2)); g.computeVertexNormals(); return g; }
function gableGeo(W,H){ const s=new THREE.Shape(); s.moveTo(-W/2,0); s.lineTo(W/2,0); s.lineTo(0,H); s.lineTo(-W/2,0); const g=new THREE.ShapeGeometry(s); const uv=g.attributes.uv, p=g.attributes.position; for(let i=0;i<uv.count;i++) uv.setXY(i,p.getX(i)/4,p.getY(i)/4); return g; }
const chofaGeo = (()=>{ const c=new THREE.CatmullRomCurve3([new THREE.Vector3(0,0,0),new THREE.Vector3(0,0.35,0.05),new THREE.Vector3(0,0.7,-0.05),new THREE.Vector3(0,0.95,-0.32),new THREE.Vector3(0,0.9,-0.55)]);
  const g=new THREE.TubeGeometry(c, 16, 0.07, 6); const p=g.attributes.position; for(let i=0;i<p.count;i++){ const t=Math.min(1,Math.max(0,p.getY(i)/0.95)); p.setX(i,p.getX(i)*(1.2-0.7*t)); } g.computeVertexNormals(); return g; })();
const hanghongGeo = (()=>{ const c=new THREE.CatmullRomCurve3([new THREE.Vector3(0,0,0),new THREE.Vector3(0,0.15,0.2),new THREE.Vector3(0,0.42,0.2),new THREE.Vector3(0,0.5,0.0)]); return new THREE.TubeGeometry(c,10,0.05,5); })();
const baiRakaMats = [];
function thaiRoof(L,W,H,roofMat,tiers=3){
  const g=new THREE.Group();
  // stacked layers stepping down toward the gable ends (lod chan); each layer slightly lower and wider
  const layers=[]; for(let k=0;k<tiers;k++){ layers.push({ len: L*(1-0.0*k) - k*0, drop: k*0.2*H, w: W*(1+0.06*k), hh: H*(1-0.04*k), endOff: k*L*0.075 }); }
  layers.forEach((ly,k)=>{
    const Lk = k===0 ? L : L*0.09; const zs = k===0 ? [0] : [-(L/2+ly.endOff - Lk/2), (L/2+ly.endOff - Lk/2)];
    for(const zc of zs){ const pr=mesh(prismGeo(Lk, ly.w, ly.hh), roofMat); pr.position.set(0,-ly.drop,zc); g.add(pr); }
    for(const sd of [-1,1]){ const zz = k===0 ? sd*L/2 : sd*(L/2+ly.endOff);
      const gb=mesh(gableGeo(ly.w*0.94,ly.hh*0.94), M.gable); gb.position.set(0,-ly.drop+0.02,zz - sd*0.05); g.add(gb);
      for(const sx of [-1,1]){ const len=Math.hypot(ly.w/2,ly.hh); const r=mesh(new THREE.BoxGeometry(0.2,len,0.12), M.gold); r.position.set(sx*ly.w/4,-ly.drop+ly.hh/2+0.06,zz); r.rotation.z=sx*Math.atan2(ly.w/2,ly.hh); g.add(r);
        const nb=Math.floor(len/0.42); for(let i=1;i<nb;i++){ const t=i/nb; baiRakaMats.push({ grp:g, m: M4(sx*ly.w/2*(1-t), -ly.drop+ly.hh*t+0.2, zz, 0, 0, sx*(Math.atan2(ly.w/2,ly.hh)-0.9), 0.16,0.36,0.16) }); }
        const hh=mesh(hanghongGeo, M.gold); hh.position.set(sx*ly.w/2,-ly.drop+0.02,zz); hh.rotation.y=sx>0?Math.PI:0; g.add(hh); }
      const cf=mesh(chofaGeo, M.gold); cf.position.set(0,-ly.drop+ly.hh-0.02,zz); cf.rotation.y = sd>0 ? 0 : Math.PI; g.add(cf); } });
  // eave skirts on the long sides (second, gentler roof plane)
  for(const sx of [-1,1]){ const sk=mesh(prismGeo(L*1.02, W*0.42, 0.0001), roofMat); sk.geometry = (()=>{ const P=[],U=[]; const l=L*0.51; const x0=sx*W/2, x1=sx*(W/2+W*0.2), y0=0, y1=-H*0.16;
      P.push(x0,y0,-l, x0,y0,l, x1,y1,l, x0,y0,-l, x1,y1,l, x1,y1,-l); U.push(-l,1,l,1,l,0,-l,1,l,0,-l,0); const gg=new THREE.BufferGeometry(); gg.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); gg.setAttribute('uv',new THREE.Float32BufferAttribute(U,2)); gg.computeVertexNormals(); return gg; })(); g.add(sk); }
  return g; }
function flushBaiRaka(){ const byGrp=new Map(); for(const b of baiRakaMats){ if(!byGrp.has(b.grp)) byGrp.set(b.grp,[]); byGrp.get(b.grp).push(b.m); }
  const geo=new THREE.ConeGeometry(0.5,1,4); for(const [grp,mats] of byGrp) grp.add(instanced(geo, M.gold, mats, {cast:false})); baiRakaMats.length=0; }
function hall(x,z,rotY,L,W,wallH,roofMat){ const g=new THREE.Group(); g.position.set(x,TEMPLE.y,z); g.rotation.y=rotY; scene.add(g);
  const base=mesh(boxUV(W+4,1.4,L+4,1), M.stucco); base.position.y=0.7; g.add(base);
  const body=mesh(boxUV(W,wallH,L,1), M.stucco); body.position.y=1.4+wallH/2; g.add(body);
  for(let i=0;i<7;i++) for(const sx of [-1,1]){ const wdw=mesh(new THREE.BoxGeometry(0.22,2.6,1.3), M.redPost); wdw.position.set(sx*W/2,1.4+wallH*0.45,-L/2+L*(i+0.5)/7); g.add(wdw);
    const fr=mesh(new THREE.BoxGeometry(0.26,0.5,1.7), M.gold); fr.position.set(sx*W/2,1.4+wallH*0.45+1.6,-L/2+L*(i+0.5)/7); g.add(fr); }
  for(let i=0;i<9;i++) for(const sx of [-1,1]){ const c=mesh(new THREE.CylinderGeometry(0.32,0.36,wallH,10), M.stucco); c.position.set(sx*(W/2+1.3),1.4+wallH/2,-L/2+L*i/8); g.add(c); }
  const roof=thaiRoof(L*1.02, W*1.3, W*0.78, roofMat, 3); roof.position.y=1.4+wallH; g.add(roof); return g; }
hall(-86, -196, 0, 36, 15, 8, M.roofO);   // ordination hall (ubosot)
hall(92, -214, 0, 30, 12, 7, M.roofG);     // viharn
function sala(x,y,z,L,W,colH,roofMat,rotY=0){ const g=new THREE.Group(); g.position.set(x,y,z); g.rotation.y=rotY; scene.add(g);
  const fl=mesh(boxUV(W+0.8,0.45,L+0.8,1), M.stucco); fl.position.y=0.22; g.add(fl);
  for(const sx of [-1,1]) for(let i=0;i<4;i++){ const c=mesh(new THREE.CylinderGeometry(0.2,0.24,colH,10), M.stucco); c.position.set(sx*W/2*0.86, 0.45+colH/2, -L/2*0.86+L*0.86*i/3); g.add(c); }
  const beam=mesh(new THREE.BoxGeometry(W*0.95,0.4,L*0.95), M.redPost); beam.position.y=0.45+colH; g.add(beam);
  const roof=thaiRoof(L*0.92,W*1.3,W*0.82,roofMat,2); roof.position.y=0.65+colH; g.add(roof); return g; }

// ------------------------------------------------------------------ banks, walls, pier
const BANK_W = -116, BANK_E = 98, DECK_Y = 2.2;
{ const gw = mesh(new THREE.PlaneGeometry(4000, 2000), M.ground, {cast:false}); gw.rotation.x=-Math.PI/2; gw.position.set(0, TEMPLE.y-0.02, BANK_W-1000); gw.geometry.attributes.uv.array.forEach((v,i,a)=>a[i]=v*400); scene.add(gw);
  const emb = mesh(boxUV(4000, 6, 4, 1), M.concrete); emb.position.set(0, TEMPLE.y-3, BANK_W-2); scene.add(emb);
  const prom = mesh(boxUV(440, 0.3, 9, 1), M.pavers, {cast:false}); prom.position.set(0, TEMPLE.y+0.15, BANK_W-4.5); scene.add(prom);
  const wall = mesh(boxUV(440, 1.5, 0.7, 1), M.stucco); wall.position.set(0, TEMPLE.y+0.75, BANK_W-9.5); scene.add(wall);
  const mer=[]; for(let x=-219;x<=219;x+=1.8) if(Math.abs(x)>7) mer.push(M4(x, TEMPLE.y+1.5, BANK_W-9.5));
  const merGeo = (()=>{ const s=new THREE.Shape(); s.moveTo(-0.45,0); s.lineTo(0.45,0); s.lineTo(0.45,0.5); s.quadraticCurveTo(0.2,0.6,0,1.0); s.quadraticCurveTo(-0.2,0.6,-0.45,0.5); s.lineTo(-0.45,0); const g=new THREE.ExtrudeGeometry(s,{depth:0.55,bevelEnabled:false}); g.translate(0,0,-0.27); const uv=g.attributes.uv; for(let i=0;i<uv.count;i++) uv.setXY(i,uv.getX(i)*0.3,uv.getY(i)*0.3); return g; })();
  scene.add(instanced(merGeo, M.stucco, mer));
  sala(-24, TEMPLE.y+0.3, BANK_W-4.5, 12, 6, 3.4, M.roofO);
  sala(24, TEMPLE.y+0.3, BANK_W-4.5, 12, 6, 3.4, M.roofO);
  sala(-112, TEMPLE.y+0.3, BANK_W-4.5, 9, 5, 3.0, M.roofG);
  sala(112, TEMPLE.y+0.3, BANK_W-4.5, 9, 5, 3.0, M.roofG);
  // long white gallery buildings with orange roofs along the riverfront (as in photos from Tha Tien)
  for(const [x,L] of [[-62,30],[64,34],[-160,26],[165,28]]){ const g=new THREE.Group(); g.position.set(x,TEMPLE.y,BANK_W-17); scene.add(g);
    const b=mesh(boxUV(L,4.2,7,1), M.stucco); b.position.y=2.1; g.add(b); const rf=thaiRoof(7.4,L*0+7.6,3.4,M.roofO,2); rf.rotation.y=Math.PI/2; rf.position.y=4.2; rf.scale.set(1,1,L/7.4); g.add(rf); }
  const gate=thaiRoof(5,6,3.2,M.roofG,2); gate.position.set(0,TEMPLE.y+3.9,BANK_W-9.5); gate.rotation.y=Math.PI/2; scene.add(gate);
  for(const sx of [-1,1]){ const p=mesh(boxUV(1,3.9,1,1),M.stucco); p.position.set(sx*3,TEMPLE.y+1.95,BANK_W-9.5); scene.add(p); }
  const wp = mesh(boxUV(16,0.8,6,0.5), M.wood); wp.position.set(-40, 0.5, BANK_W+5); scene.add(wp);
  const wpr = thaiRoof(14,6.6,2.6,M.roofO,2); wpr.position.set(-40,3.6,BANK_W+5); wpr.rotation.y=Math.PI/2; scene.add(wpr);
  for(const sx of [-6,6]) for(const sz of [-2.6,2.6]){ const c=mesh(new THREE.CylinderGeometry(0.12,0.12,2.8,6), M.rail); c.position.set(-40+sx,2.2,BANK_W+5+sz); scene.add(c); }
}
const lampPositions = [];
{ const ge = mesh(new THREE.PlaneGeometry(4000, 1600), M.ground, {cast:false}); ge.rotation.x=-Math.PI/2; ge.position.set(0, DECK_Y-0.05, BANK_E+800); ge.geometry.attributes.uv.array.forEach((v,i,a)=>a[i]=v*300); scene.add(ge);
  const emb = mesh(boxUV(4000, 6, 4, 1), M.concrete); emb.position.set(0, DECK_Y-3.1, BANK_E+2); scene.add(emb);
  const deck = mesh(boxUV(150, 0.5, 24, 1), M.deck); deck.position.set(0, DECK_Y-0.25, BANK_E+12); scene.add(deck);
  const posts=[], rails=[];
  for(let x=-74;x<=74;x+=2){ if(Math.abs(x)<2.5) continue; posts.push(M4(x, DECK_Y+0.55, BANK_E+0.3)); }
  for(const [x0,x1] of [[-75,-2.5],[2.5,75]]) for(const h of [0.45,0.8,1.1]) rails.push(M4((x0+x1)/2, DECK_Y+h, BANK_E+0.3, 0,0,0, x1-x0, h>1?0.07:0.04, h>1?0.1:0.04));
  scene.add(instanced(new THREE.BoxGeometry(0.07,1.1,0.07), M.rail, posts));
  scene.add(instanced(new THREE.BoxGeometry(1,1,1), M.rail, rails));
  const poles=[], heads=[];
  for(let x=-66;x<=66;x+=12){ poles.push(M4(x, DECK_Y+2.0, BANK_E+0.9)); heads.push(M4(x, DECK_Y+4.05, BANK_E+0.9)); lampPositions.push(new THREE.Vector3(x,DECK_Y+4.05,BANK_E+0.9)); }
  scene.add(instanced(new THREE.CylinderGeometry(0.06,0.1,4.0,8), M.steel, poles));
  scene.add(instanced(new THREE.SphereGeometry(0.17,12,8), M.lamp, heads, {cast:false, recv:false}));
  const gw = mesh(boxUV(3.2, 0.25, 9.4, 1), M.deck); gw.position.set(0, (DECK_Y+1.0)/2-0.12, BANK_E-4.5); gw.rotation.x = Math.atan2(DECK_Y-1.0, 9.4); scene.add(gw);
  const pont = mesh(boxUV(20, 1.2, 9, 1), M.concrete); pont.position.set(0, 0.4, BANK_E-13.5); scene.add(pont);
  const pdeck = mesh(boxUV(19.6, 0.1, 8.6, 1), M.deck); pdeck.position.set(0, 1.03, BANK_E-13.5); scene.add(pdeck);
  const pr=[]; for(let x=-9.6;x<=9.6;x+=1.6) pr.push(M4(x,1.6,BANK_E-17.8)); scene.add(instanced(new THREE.BoxGeometry(0.06,1.1,0.06), M.rail, pr));
  const ptop = mesh(new THREE.BoxGeometry(19.6,0.06,0.1), M.rail); ptop.position.set(0,2.12,BANK_E-17.8); scene.add(ptop);
  const shelter = mesh(boxUV(20.5,0.12,8,1), M.corr); shelter.position.set(0,4.1,BANK_E-13.5); shelter.rotation.z=0.02; scene.add(shelter);
  for(const sx of [-9,9]) for(const sz of [-3.5,3.5]){ const c=mesh(new THREE.CylinderGeometry(0.09,0.09,3.1,8), M.steel); c.position.set(sx,2.6,BANK_E-13.5+sz); scene.add(c); }
  // rubber-tyre fenders and bollards on the pontoon; mooring ropes to the moored long-tail
  const tyres=[]; for(let x=-9;x<=9;x+=2.2) tyres.push(M4(x,0.55,BANK_E-18.05, 0,0,0, 1,1,1)); for(let z=-17;z<=-10;z+=2.3) for(const sx of [-1,1]) tyres.push(M4(sx*10.05,0.55,BANK_E+z,0,Math.PI/2,0));
  scene.add(instanced(new THREE.TorusGeometry(0.38,0.15,8,16), M.rubber, tyres));
  const boll=[]; for(const x of [-8,-3,3,8]) boll.push(M4(x,1.3,BANK_E-17.3)); for(let x=-70;x<=70;x+=10) boll.push(M4(x+5,DECK_Y+0.3,BANK_E+1.4));
  scene.add(instanced(mergeGeometries([new THREE.CylinderGeometry(0.16,0.2,0.5,10).translate(0,0,0), new THREE.CylinderGeometry(0.22,0.22,0.08,10).translate(0,0.27,0)]), M.steel, boll));
  const [sc,sg]=mkCanvas(512,128); sg.fillStyle='#1d4f7a'; sg.fillRect(0,0,512,128); sg.fillStyle='#fff'; sg.font='bold 54px sans-serif'; sg.textAlign='center'; sg.fillText('ท่าเตียน  Tha Tien',256,84);
  const sign = mesh(new THREE.PlaneGeometry(6,1.5), new THREE.MeshStandardMaterial({map:tex(sc), roughness:0.6}), {cast:false}); sign.position.set(0,4.95,BANK_E-17.4); sign.rotation.y=Math.PI; scene.add(sign);
  const sb = mesh(new THREE.BoxGeometry(6.2,1.6,0.1), M.rail); sb.position.set(0,4.95,BANK_E-17.33); scene.add(sb);
  sala(-28, DECK_Y, BANK_E+12, 10, 6, 3.2, M.roofO);
  const benches=[]; for(const x of [-52,-40,14,26,38,50]) benches.push(M4(x,DECK_Y+0.25,BANK_E+3)); scene.add(instanced(boxUV(2.4,0.12,0.6,1), M.wood, benches));
  const legs=[]; for(const x of [-52,-40,14,26,38,50]) for(const dx of [-1,1]) legs.push(M4(x+dx,DECK_Y+0.12,BANK_E+3)); scene.add(instanced(new THREE.BoxGeometry(0.08,0.25,0.5), M.steel, legs));
  // potted plants & bins along the deck (set dressing)
  const pots=[], bins=[]; for(let x=-68;x<=68;x+=17){ pots.push(M4(x+2.5,DECK_Y+0.35,BANK_E+20)); } for(const x of [-46,-8,33]) bins.push(M4(x,DECK_Y+0.45,BANK_E+2.2));
  scene.add(instanced(new THREE.CylinderGeometry(0.42,0.32,0.7,12), new THREE.MeshStandardMaterial({color:0x8a5a3a, roughness:0.8}), pots));
  scene.add(instanced(new THREE.CylinderGeometry(0.28,0.26,0.9,12), new THREE.MeshStandardMaterial({color:0x2f5d3a, roughness:0.6, metalness:0.2}), bins));
  // old shophouses behind the pier
  for(let i=0;i<30;i++){ const x=-72+i*4.8; const h=R(8,11.5); const mat=new THREE.MeshStandardMaterial({map:makeShophouse(i*7+3), roughness:0.9}); const b=mesh(new THREE.BoxGeometry(4.6,h,10), mat); b.position.set(x,DECK_Y+h/2,BANK_E+30); scene.add(b);
    const rf=mesh(boxUV(4.8,0.4,10.6,1), M.concrete); rf.position.set(x,DECK_Y+h+0.2,BANK_E+30); scene.add(rf);
    const aw=mesh(new THREE.BoxGeometry(4.4,0.06,1.4), new THREE.MeshStandardMaterial({color:pick([0x8a3a2a,0x3a5a7a,0x6a6a5a,0x9a7a3a]), roughness:0.7})); aw.position.set(x,DECK_Y+3.2,BANK_E+24.4); aw.rotation.x=0.25; scene.add(aw); }
}

// ================================================================== PART 3: vegetation, skyline, river, boats, sky, light, post, camera
flushBaiRaka();
M.porcelain.color.setRGB(1.22,1.18,1.1); M.porcelainNV.color.setRGB(1.22,1.18,1.1);
// evening floodlights: warm up-lights in the courtyard wash the river-facing side of the prangs (as at Wat Arun after sunset)
for (const [x,z,tx,ty,inten] of [[-34,-118,0,26,1.6],[30,-116,0,30,1.6],[0,-121,0,46,1.2],[-58,-132,-40,14,0.9],[54,-132,40,14,0.9]]){
  const sl=new THREE.SpotLight(0xffdcb4, inten*0.5, 0, 0.62, 0.9, 0); sl.position.set(x, TEMPLE.y+1.0, z); sl.target.position.set(tx, TEMPLE.y+ty, TEMPLE.z+(Math.abs(tx)>20?40:0)); scene.add(sl); scene.add(sl.target); }
rand = mulberry32(777);
const _v = new THREE.Vector3();
function taperTube(curve, r0, r1, segs, radial=7){ const g=new THREE.TubeGeometry(curve, segs, 1, radial, false); const p=g.attributes.position; const ring=radial+1;
  for(let i=0;i<=segs;i++){ const t=i/segs; const c=curve.getPointAt(t); const rr=r0+(r1-r0)*t; for(let j=0;j<ring;j++){ const k=i*ring+j; _v.fromBufferAttribute(p,k).sub(c).multiplyScalar(rr).add(c); p.setXYZ(k,_v.x,_v.y,_v.z); } }
  g.computeVertexNormals(); return g; }
function cardGeo(P,N,U,C){ const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); g.setAttribute('normal',new THREE.Float32BufferAttribute(N,3)); g.setAttribute('uv',new THREE.Float32BufferAttribute(U,2)); g.setAttribute('color',new THREE.Float32BufferAttribute(C,3)); return g; }
// broadleaf tree: real branch skeleton + a few hundred leaf-spray cards on an irregular crown; normals point out of the crown for soft volume shading
function broadleaf(seed, kind){
  const r=mulberry32(seed);
  const K = { rain:{H:5.5+r()*2, Rx:8.5+r()*3, Ry:3.4+r()*1.2, n:320, card:[2.4,3.4], br:7, tr:0.5},
              mango:{H:3.2+r()*1.2, Rx:4.2+r()*1.2, Ry:3.8+r()*0.8, n:220, card:[1.7,2.5], br:5, tr:0.32},
              frangi:{H:2.0+r()*0.6, Rx:2.6+r()*0.8, Ry:1.6+r()*0.4, n:90, card:[1.1,1.6], br:6, tr:0.17} }[kind];
  const wood=[]; const top=new THREE.Vector3((r()-0.5)*1.2, K.H, (r()-0.5)*1.2);
  wood.push(taperTube(new THREE.CatmullRomCurve3([new THREE.Vector3(0,-0.6,0), new THREE.Vector3((r()-0.5)*0.7, K.H*0.5, (r()-0.5)*0.7), top]), K.tr, K.tr*0.6, 10));
  const hc = K.H + K.Ry*0.5; const lobes=[];
  for(let i=0;i<K.br;i++){ const a=i/K.br*Math.PI*2 + r()*0.7; const end=new THREE.Vector3(Math.cos(a)*K.Rx*(0.45+r()*0.3), hc+(r()-0.3)*K.Ry*0.6, Math.sin(a)*K.Rx*(0.45+r()*0.3));
    const mid=top.clone().lerp(end,0.5); mid.y+=K.Ry*0.2; wood.push(taperTube(new THREE.CatmullRomCurve3([top.clone(), mid, end]), K.tr*0.5, K.tr*0.1, 6, 5)); lobes.push(end); }
  const P=[],N=[],U=[],C=[];
  for(let i=0;i<K.n;i++){
    const lobe = lobes[i%lobes.length]; const d=new THREE.Vector3(r()*2-1,r()*2-1,r()*2-1); if(d.lengthSq()>1||d.lengthSq()<0.02){ i--; continue; } d.normalize();
    const lr = K.Rx*0.55; const c = lobe.clone().add(new THREE.Vector3(d.x*lr, d.y*K.Ry*0.6, d.z*lr));
    // squash into crown envelope (flat-bottomed umbrella for rain trees)
    const cd = new THREE.Vector3(c.x/K.Rx, (c.y-hc)/K.Ry, c.z/K.Rx); if(kind==='rain' && cd.y<-0.25){ c.y = hc - K.Ry*0.25 - (-(cd.y)-0.25)*K.Ry*0.25; }
    const out = new THREE.Vector3(c.x/K.Rx, (c.y-hc)/K.Ry*1.2+0.15, c.z/K.Rx).normalize(); const depth = Math.min(1, Math.hypot(cd.x,cd.y,cd.z));
    const s = K.card[0]+r()*(K.card[1]-K.card[0]);
    const n = out.clone().multiplyScalar(0.7).add(new THREE.Vector3(r()-0.5,r()-0.5,r()-0.5)).normalize();
    const u = new THREE.Vector3().crossVectors(n, Math.abs(n.y)<0.95?new THREE.Vector3(0,1,0):new THREE.Vector3(1,0,0)).normalize(); const v=new THREE.Vector3().crossVectors(u,n);
    const ro=r()*Math.PI*2, cu=Math.cos(ro), su=Math.sin(ro); const uu=u.clone().multiplyScalar(cu).addScaledVector(v,su), vv=v.clone().multiplyScalar(cu).addScaledVector(u,-su);
    const shade = (0.42+0.58*(out.y*0.5+0.5)) * (0.5+0.5*depth) * (0.85+0.3*r());
    const cr=[[-1,-1,0,0],[1,-1,1,0],[1,1,1,1],[-1,1,0,1]]; const vs=cr.map(([a,b])=>c.clone().addScaledVector(uu,a*s/2).addScaledVector(vv,b*s/2));
    for(const k of [0,1,2,0,2,3]){ const p=vs[k]; P.push(p.x,p.y,p.z); N.push(out.x,out.y,out.z); U.push(cr[k][2],cr[k][3]); C.push(shade,shade*1.02,shade*0.95); } }
  return { wood: mergeGeometries(wood), leaves: cardGeo(P,N,U,C) }; }
// coconut palm: curved leaning trunk, 14-19 drooping V-folded fronds, a couple of dead brown ones
function palm(seed){
  const r=mulberry32(seed); const H=8+r()*8; const la=r()*Math.PI*2, lm=H*(0.04+r()*0.14);
  const top=new THREE.Vector3(Math.cos(la)*lm, H, Math.sin(la)*lm);
  const tc=new THREE.CatmullRomCurve3([new THREE.Vector3(0,-0.4,0), new THREE.Vector3(top.x*0.15, H*0.5, top.z*0.15), top]);
  const trunk=taperTube(tc, 0.25, 0.15, 18); const uv=trunk.attributes.uv; for(let i=0;i<uv.count;i++) uv.setX(i, uv.getX(i)*H/1.4);
  const P=[],U=[],C=[]; const nF=14+Math.floor(r()*6);
  for(let f=0;f<nF;f++){ const a=f/nF*Math.PI*2+r()*0.35; const dead = f<2 && r()<0.8; const up = dead ? -0.9-r()*0.4 : 0.55-r()*0.95; const len=(dead?3.6:4.2)+r()*1.6;
    const dir=new THREE.Vector3(Math.cos(a)*Math.cos(up), Math.sin(up), Math.sin(a)*Math.cos(up)); const side=new THREE.Vector3(-Math.sin(a),0,Math.cos(a));
    const tint = dead ? [0.95,0.72,0.45] : [0.85+r()*0.2, 0.9+r()*0.15, 0.8+r()*0.15]; const SEG=10; let prev=null; const sag=0.35+r()*0.35;
    for(let i=0;i<=SEG;i++){ const t=i/SEG; const c=top.clone().addScaledVector(dir,t*len); c.y-=t*t*len*sag; const w=0.9*Math.sin(Math.PI*Math.min(1,0.08+t*0.95))*(1-0.25*t); const fold=new THREE.Vector3(0,-w*0.32,0);
      const Lp=c.clone().addScaledVector(side,-w).add(fold), Rp=c.clone().addScaledVector(side,w).add(fold); const cur={L:Lp,R:Rp,C:c,t};
      if(prev){ const q=[[prev.L,0,prev.t],[prev.C,0.5,prev.t],[cur.C,0.5,t],[cur.L,0,t],[prev.C,0.5,prev.t],[prev.R,1,prev.t],[cur.R,1,t],[cur.C,0.5,t]];
        for(const quad of [q.slice(0,4), q.slice(4,8)]) for(const k of [0,1,2,0,2,3]){ const [p,uu,vv]=quad[k]; P.push(p.x,p.y,p.z); U.push(uu,vv); const sh=0.65+0.35*vv; C.push(tint[0]*sh,tint[1]*sh,tint[2]*sh); } }
      prev=cur; } }
  const fg=new THREE.BufferGeometry(); fg.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); fg.setAttribute('uv',new THREE.Float32BufferAttribute(U,2)); fg.setAttribute('color',new THREE.Float32BufferAttribute(C,3)); fg.computeVertexNormals();
  // nuts + frond bases as small dark spheres merged into the trunk
  const nuts=[]; for(let i=0;i<6;i++){ const a=r()*6.28; nuts.push(new THREE.SphereGeometry(0.17,8,6).translate(top.x+Math.cos(a)*0.32, H-0.35-r()*0.3, top.z+Math.sin(a)*0.32)); }
  nuts.push(new THREE.CylinderGeometry(0.34,0.2,0.9,8).translate(top.x,H-0.2,top.z));
  return { wood: mergeGeometries([trunk, ...nuts.map(g=>{ g.deleteAttribute('uv'); g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count*2),2)); return g.index?g:g; })]), leaves: fg }; }
const depthOf = map => new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: 0.42 });
const VARIANTS = [
  ...[1,2,3].map(i=>({ ...broadleaf(100+i,'rain'), mat:M.leafA, kind:'rain' })),
  ...[1,2,3].map(i=>({ ...broadleaf(200+i,'mango'), mat:M.leafB, kind:'mango' })),
  ...[1,2].map(i=>({ ...broadleaf(300+i,'frangi'), mat:M.leafC, kind:'frangi' })),
  ...[1,2,3,4].map(i=>({ ...palm(400+i), mat:M.frond, kind:'palm' })) ];
VARIANTS.forEach(v=>v.list=[]);
const byKind = k => VARIANTS.filter(v=>v.kind===k);
function plant(kind, x, y, z, s=1){ const vs=byKind(kind); const v=vs[Math.floor(rand()*vs.length)]; v.list.push({ m: M4(x,y,z, 0, rand()*6.283, 0, s*(0.85+rand()*0.3), s*(0.85+rand()*0.3), s*(0.85+rand()*0.3)), tint: rand() }); }
function freeWest(x,z){ // keep trees out of the courtyard, halls, riverfront buildings and the river
  if (z > BANK_W-12) return false;
  if (Math.abs(x-TEMPLE.x)<68 && Math.abs(z-TEMPLE.z)<68) return false;
  if (Math.hypot(x+86, z+196)<24 || Math.hypot(x-92, z+214)<26) return false;
  if (z > BANK_W-24 && [[-62,30],[64,34],[-160,26],[165,28]].some(([gx,L])=>Math.abs(x-gx)<L/2+3)) return false;
  return true; }
{ const NT = TQ.trees;
  // riverfront: palms and frangipani along the wall, rain trees behind the galleries
  for(let i=0;i<120*NT;i++){ const x=R(-280,280), z=R(BANK_W-13, BANK_W-30); if(freeWest(x,z)) plant(rand()<0.6?'palm':'frangi', x, TEMPLE.y, z); }
  for(let i=0;i<260*NT;i++){ const x=R(-320,320), z=R(BANK_W-30, BANK_W-260); if(!freeWest(x,z)) continue; const k=rand(); plant(k<0.4?'rain':k<0.7?'mango':k<0.9?'palm':'frangi', x, TEMPLE.y, z, k<0.4?R(0.9,1.3):1); }
  // inside the temple grounds: a few frangipani and palms between the halls and the courtyard wall
  for(const [x,z] of [[-70,-150],[-74,-232],[72,-150],[76,-240],[-104,-170],[110,-186],[-66,-262],[70,-266]]) plant(rand()<0.5?'frangi':'palm', x+R(-3,3), TEMPLE.y, z+R(-3,3));
  // distant tree belt on the Thonburi side
  for(let i=0;i<420*NT;i++){ const x=R(-700,700), z=R(-450,-900); plant(rand()<0.55?'rain':'mango', x, TEMPLE.y, z, R(1.0,1.6)); }
  for(let i=0;i<60*NT;i++){ const x=R(-700,700), z=R(-300,-700); plant('palm', x, TEMPLE.y, z, R(1,1.3)); }
  // Tha Tien side: behind the shophouses and at the deck ends
  for(let i=0;i<80*NT;i++){ const x=R(-260,260), z=R(BANK_E+42, BANK_E+160); plant(rand()<0.5?'rain':'mango', x, DECK_Y, z); }
  for(const x of [-79,-84,-90,80,86]) plant(rand()<0.5?'frangi':'palm', x, DECK_Y, BANK_E+R(3,14));
  for(const v of VARIANTS){ if(!v.list.length) continue; const n=v.list.length;
    const wood=new THREE.InstancedMesh(v.wood, M.bark, n), leaves=new THREE.InstancedMesh(v.leaves, v.mat, n); const col=new THREE.Color();
    v.list.forEach((it,i)=>{ wood.setMatrixAt(i,it.m); leaves.setMatrixAt(i,it.m); col.setHSL(0.0, 0.0, 1); const t=it.tint; col.setRGB(0.82+0.3*t, 0.86+0.22*(1-t), 0.75+0.2*t*(1-t)); leaves.setColorAt(i,col); });
    wood.castShadow=leaves.castShadow=true; wood.receiveShadow=leaves.receiveShadow=true; leaves.customDepthMaterial=depthOf(v.mat.map); wood.frustumCulled=leaves.frustumCulled=false;
    scene.add(wood); scene.add(leaves); } }

// ------------------------------------------------------------------ distant Bangkok skyline (hazy, sparse; nothing tall directly behind the prang)
{ const facades=[1,2,3,4,5].map(s=>makeFacade(s*31)); const parts=facades.map(()=>[]); const r=mulberry32(4242);
  const N = Math.floor(320*TQ.city);
  for(let i=0;i<N;i++){ const x=(r()*2-1)*1100, z=-340-r()*1100; const tall=r()<0.06 && Math.abs(x)>380; let h=tall? 35+r()*55 : 7+r()*14; const w=12+r()*26, d=12+r()*20;
    
    const g=new THREE.BoxGeometry(w,h,d); const uv=g.attributes.uv, nrm=g.attributes.normal; for(let k=0;k<uv.count;k++){ const ax=Math.abs(nrm.getX(k))>0.5; const face = ax? d : w; uv.setXY(k, uv.getX(k)*face/14, uv.getY(k)*h/16); }
    g.translate(x, TEMPLE.y+h/2-0.5, z); parts[Math.floor(r()*5)].push(g); }
  facades.forEach((f,i)=>{ if(!parts[i].length) return; const m=new THREE.MeshStandardMaterial({ map:f.map, emissiveMap:f.em, emissive:0xffffff, emissiveIntensity:0.35, roughness:0.85 }); const ms=mesh(mergeGeometries(parts[i]), m, {cast:false}); scene.add(ms); });
  // east bank: a few mid-rise blocks far behind Tha Tien for the reel's reverse angles
}

// ------------------------------------------------------------------ the river: planar reflections, choppy brown-green Chao Phraya water
const water = new Water(new THREE.PlaneGeometry(5000, BANK_E-BANK_W+40, 1, 1), {
  textureWidth: TQ.refl, textureHeight: TQ.refl, waterNormals, sunDirection: sunDir.clone(), sunColor: 0xffc890,
  waterColor: 0x3a3925, distortionScale: 0.3, fog: true, alpha: 1.0 });
water.rotation.x = -Math.PI/2; water.position.set(0, 0, (BANK_E+BANK_W)/2); water.material.uniforms.size.value = 10.0;
{ let fs = water.material.fragmentShader;
  const swap=(a,b)=>{ if(!fs.includes(a)) console.warn('water patch miss', a.slice(0,40)); fs=fs.replace(a,b); };
  swap('vec3 surfaceNormal = normalize( noise.xzy * vec3( 1.5, 1.0, 1.5 ) );',
       'float wDist = length( eye - worldPosition.xyz ); vec3 surfaceNormal = normalize( noise.xzy * vec3( 1.25, 1.0, 1.25 ) ); surfaceNormal = normalize( mix( surfaceNormal, vec3(0.0,1.0,0.0), smoothstep(220.0, 1600.0, wDist)*0.6 ) );');
  swap('sunLight( surfaceNormal, eyeDirection, 100.0, 2.0, 0.5, diffuseLight, specularLight );',
       'sunLight( surfaceNormal, eyeDirection, 420.0, 4.0, 0.45, diffuseLight, specularLight ); sunLight( surfaceNormal, eyeDirection, 36.0, 0.25, 0.0, diffuseLight, specularLight );');
  swap('float reflectance = rf0 + ( 1.0 - rf0 ) * pow( ( 1.0 - theta ), 5.0 );', 'float reflectance = ( rf0 + ( 1.0 - rf0 ) * pow( ( 1.0 - theta ), 5.0 ) ) * 0.86;');
  swap('vec3 scatter = max( 0.0, dot( surfaceNormal, eyeDirection ) ) * waterColor;', 'vec3 scatter = ( 0.6 + 0.4*max( 0.0, dot( surfaceNormal, eyeDirection ) ) ) * waterColor;');
  water.material.fragmentShader = fs; }
water.receiveShadow = false; scene.add(water);
// river bed under the shallows so the walls don't float
{ const bed = mesh(new THREE.PlaneGeometry(5000, 400), new THREE.MeshStandardMaterial({color:0x2a2618, roughness:1}), {cast:false}); bed.rotation.x=-Math.PI/2; bed.position.set(0,-3,0); scene.add(bed); }

// water hyacinth rafts drifting downstream (towards -X)
const hyGeo = (()=>{ const parts=[]; const r=mulberry32(5); for(let i=0;i<9;i++){ const a=i/9*6.283+r(); const d=0.25+r()*0.5; const g=new THREE.PlaneGeometry(0.9+r()*0.5, 0.9+r()*0.5); g.rotateX(-Math.PI/2+0.35+r()*0.5); g.rotateY(a); g.translate(Math.cos(a)*d, 0.12+r()*0.15, Math.sin(a)*d); parts.push(g); }
  const g=mergeGeometries(parts); const n=g.attributes.position.count; const c=new Float32Array(n*3); for(let i=0;i<n;i++){ c[i*3]=0.75; c[i*3+1]=1.05; c[i*3+2]=0.7; } g.setAttribute('color', new THREE.BufferAttribute(c,3)); return g; })();
const hyMat = M.leafB.clone(); hyMat.color = new THREE.Color(0.9,1.05,0.7);
const HY = []; { const r=mulberry32(77); const n = LOW?16:40; for(let i=0;i<n;i++){ const cl = r()<0.3 ? 3+Math.floor(r()*5) : 1; const x0=(r()*2-1)*420, z0=BANK_W+8+r()*(BANK_E-BANK_W-20); for(let j=0;j<cl;j++) HY.push({ x0: x0+(r()-0.5)*5, z0: z0+(r()-0.5)*4, s: 0.6+r()*1.4, ry: r()*6.28, ph: r()*6.28 }); } }
const hyMesh = new THREE.InstancedMesh(hyGeo, hyMat, HY.length); hyMesh.frustumCulled=false; hyMesh.receiveShadow=true; scene.add(hyMesh);
function updateHyacinth(t){ HY.forEach((h,i)=>{ const x = ((h.x0 - 0.45*t + 420) % 840 + 840) % 840 - 420; hyMesh.setMatrixAt(i, M4(x, 0.02+0.04*Math.sin(t*1.3+h.ph), h.z0, 0.04*Math.sin(t+h.ph), h.ry+0.05*t, 0, h.s,h.s,h.s)); }); hyMesh.instanceMatrix.needsUpdate=true; }

// ------------------------------------------------------------------ boats
function hullGeo(L, Wd, Hd, bowRise=0.6, sternRise=0.25, N=24){
  const P=[], C=[], I=[]; const ring=[[-1,1],[-0.92,0.45],[-0.55,0.08],[0,0],[0.55,0.08],[0.92,0.45],[1,1]];
  for(let i=0;i<=N;i++){ const t=i/N; const x=(t-0.5)*L; const taperB = t>0.7 ? Math.cos((t-0.7)/0.3*Math.PI/2) : 1; const taperS = t<0.12 ? 0.55+0.45*Math.sin(t/0.12*Math.PI/2) : 1;
    const w = Wd/2*Math.max(0.02, taperB)*taperS; const sheer = Hd + (t>0.6 ? Math.pow((t-0.6)/0.4,2)*bowRise : 0) + (t<0.15 ? Math.pow((0.15-t)/0.15,2)*sternRise : 0); const keel = t>0.85 ? (t-0.85)/0.15*Hd*0.6 : 0;
    for(const [a,b] of ring){ P.push(x, keel + b*(sheer-keel), a*w); const band = b>0.8 ? 1.0 : b>0.6 ? 0.25 : 0.6; C.push(band,band,band); } }
  const n=ring.length; for(let i=0;i<N;i++) for(let j=0;j<n-1;j++){ const a=i*n+j, b=a+1, c=a+n, d=c+1; I.push(a,c,b, b,c,d); }
  // flat deck
  const g=new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P,3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C,3)); g.setIndex(I); g.computeVertexNormals(); return g; }
const boatMat = c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.45, metalness: 0.0, vertexColors: true, side: THREE.DoubleSide });
const wakeMat = new THREE.MeshBasicMaterial({ map: foamTex, transparent: true, depthWrite: false, opacity: 0.85, color: 0xb8b0a0, polygonOffset: true, polygonOffsetFactor: -2 });
const deckMatB = new THREE.MeshStandardMaterial({ color: 0x6a4a30, roughness: 0.8 });
function longtail(color, canopy=true){ const g=new THREE.Group(); const L=14, Wd=1.9;
  const h=mesh(hullGeo(L,Wd,0.75,0.9,0.3), boatMat(color), {cast:false}); g.add(h);
  const dk=mesh(new THREE.BoxGeometry(L*0.78,0.06,Wd*0.86), deckMatB, {cast:false}); dk.position.set(-0.3,0.55,0); g.add(dk);
  for(let i=0;i<7;i++){ const s=mesh(new THREE.BoxGeometry(0.35,0.08,Wd*0.8), M.wood, {cast:false}); s.position.set(-4.5+i*1.35,0.82,0); g.add(s); }
  if(canopy){ const roof=mesh(new THREE.BoxGeometry(9.5,0.06,2.0), new THREE.MeshStandardMaterial({color:0x2f4a6a, roughness:0.7}), {cast:false}); roof.position.set(-0.6,2.45,0); g.add(roof);
    for(const x of [-5,-1.7,1.6,3.9]) for(const z of [-0.85,0.85]){ const p=mesh(new THREE.CylinderGeometry(0.03,0.03,1.7,5), M.steel, {cast:false}); p.position.set(x,1.6,z); g.add(p); } }
  const eng=mesh(new THREE.BoxGeometry(0.9,0.55,0.55), M.steel, {cast:false}); eng.position.set(-L/2-0.2,1.2,0); g.add(eng);
  const shaft=mesh(new THREE.CylinderGeometry(0.04,0.04,4.6,6), M.steel, {cast:false}); shaft.rotation.z=Math.PI/2-0.16; shaft.position.set(-L/2-2.3,0.75,0); g.add(shaft);
  // garlands on the bow post
  for(let i=0;i<5;i++){ const rb=mesh(new THREE.TorusGeometry(0.11,0.035,5,10), new THREE.MeshStandardMaterial({color:[0xd23a2a,0xf0c040,0xe86fa0,0x30a050,0xffffff][i], roughness:0.8}), {cast:false}); rb.position.set(L/2-0.35, 1.25+i*0.06, 0); rb.rotation.y=Math.PI/2; g.add(rb); }
  return g; }
function expressBoat(){ const g=new THREE.Group(); const L=26, Wd=3.6;
  g.add(mesh(hullGeo(L,Wd,1.1,0.8,0.2), boatMat(0xe8e2d4), {cast:false}));
  const [cc,cg]=mkCanvas(512,64); cg.fillStyle='#e6e0d2'; cg.fillRect(0,0,512,64); for(let i=0;i<16;i++){ cg.fillStyle='#2a3036'; cg.fillRect(8+i*31,14,24,26); } cg.fillStyle='#d47a1e'; cg.fillRect(0,52,512,8);
  const cab=mesh(new THREE.BoxGeometry(18,1.6,Wd*0.82), new THREE.MeshStandardMaterial({map:tex(cc), roughness:0.6}), {cast:false}); cab.position.set(-0.5,1.9,0); g.add(cab);
  const roof=mesh(new THREE.BoxGeometry(19,0.12,Wd*0.95), new THREE.MeshStandardMaterial({color:0xd8d0c0, roughness:0.7}), {cast:false}); roof.position.set(-0.5,2.75,0); g.add(roof);
  const flag=mesh(new THREE.PlaneGeometry(0.9,0.55), new THREE.MeshStandardMaterial({color:0xe07a10, side:THREE.DoubleSide}), {cast:false}); flag.position.set(-9.5,3.8,0); g.add(flag);
  const fp=mesh(new THREE.CylinderGeometry(0.03,0.03,1.4,5), M.steel, {cast:false}); fp.position.set(-9.95,3.4,0); g.add(fp); return g; }
function ferry(){ const g=new THREE.Group(); g.add(mesh(hullGeo(12,3.6,1.0,0.4,0.4), boatMat(0xd2cbbb), {cast:false}));
  const roof=mesh(new THREE.BoxGeometry(10,0.1,3.4), new THREE.MeshStandardMaterial({color:0xc9c2b0, roughness:0.7}), {cast:false}); roof.position.set(0,2.6,0); g.add(roof);
  for(const x of [-4.5,-1.5,1.5,4.5]) for(const z of [-1.55,1.55]){ const p=mesh(new THREE.CylinderGeometry(0.05,0.05,1.7,6), M.steel, {cast:false}); p.position.set(x,1.75,z); g.add(p); } return g; }
function wake(len, wid){ const m=new THREE.Mesh(new THREE.PlaneGeometry(wid, len), wakeMat); m.rotation.x=-Math.PI/2; m.renderOrder=2; scene.add(m); return m; }
const BOATS = [
  { g: longtail(0x9c2f22), x0: -233, v: 6.0, z: 30, len: 50, wid: 10 },
  { g: longtail(0x2e5b8a), x0: 74,  v: -5.2, z: 18, len: 44, wid: 9 },
  { g: longtail(0x3f6b3a, false), x0: 150, v: -7.0, z: -60, len: 55, wid: 10 },
  { g: expressBoat(), x0: 260, v: -6.5, z: -12, len: 80, wid: 16 },
  { g: expressBoat(), x0: -300, v: 5.5, z: 62, len: 80, wid: 16 } ];
for(const b of BOATS){ scene.add(b.g); b.w = wake(b.len, b.wid); b.w.material = wakeMat; }
const FERRY = ferry(); scene.add(FERRY); const ferryWake = wake(30, 10);
const MOORED = longtail(0xb58a2a); MOORED.position.set(16, 0.1, BANK_E-21.6); scene.add(MOORED);
{ const ropeG=new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(9.5,1.25,BANK_E-17.4), new THREE.Vector3(12.2,0.55,BANK_E-19.6), new THREE.Vector3(14.6,0.95,BANK_E-21.3)]), 12, 0.03, 5); scene.add(mesh(ropeG, M.rope, {cast:false})); }
function updateBoats(t){
  for(const b of BOATS){ const x=((b.x0 + b.v*t + 500) % 1000 + 1000) % 1000 - 500; const dir=Math.sign(b.v);
    b.g.position.set(x, 0.05+0.05*Math.sin(t*2.1+b.z), b.z); b.g.rotation.set(0.02*Math.sin(t*1.7+b.x0), dir>0?0:Math.PI, 0.025*Math.sin(t*1.3+b.z)-0.02);
    b.w.position.set(x - dir*(b.len/2 - 5), 0.035, b.z); b.w.rotation.z = dir>0 ? -Math.PI/2 : Math.PI/2; }
  const T=80, u=(t%T)/T, s=u<0.5? u*2 : 2-u*2; const zz = BANK_W+16 + (BANK_E-BANK_W-34)*(s*s*(3-2*s)); const heading = u<0.5 ? 1 : -1;
  FERRY.position.set(38, 0.06+0.04*Math.sin(t*1.6), zz); FERRY.rotation.set(0.015*Math.sin(t*1.2), Math.PI/2, 0);
  ferryWake.position.set(38, 0.035, zz - heading*11); ferryWake.rotation.z = heading>0 ? Math.PI : 0;
  MOORED.position.y = 0.08+0.06*Math.sin(t*1.1); MOORED.rotation.set(0.02*Math.sin(t*0.9), 0.03*Math.sin(t*0.4), 0.03*Math.sin(t*1.3)); }

// ------------------------------------------------------------------ sky dome from the CC0 HDRI (display: tonemapped 8k JPG; lighting: 1k HDR)
const SKY_FRAG = 'uniform sampler2D uSky; uniform float uGain, uRot, uShift, uIsHDR, uFlip, uFrac, uSunI; uniform vec3 uSun, uHaze, uGround; varying vec3 vDir;\n'+
 'void main(){ vec3 d=normalize(vDir); float el=asin(clamp(d.y,-1.0,1.0)); float elS = el - uShift*(1.0-clamp(el/1.5707963,0.0,1.0));\n'+
 ' float u=fract(atan(d.z,d.x)/6.2831853+0.5+uRot); vec3 col;\n'+
 ' if(uIsHDR>0.5){ float v=(1.5707963-elS)/3.14159265; if(uFlip>0.5) v=1.0-v; col=min(texture2D(uSky,vec2(u,v)).rgb, vec3(60.0))*mix(vec3(1.05,0.86,0.66), vec3(0.96,0.97,1.0), smoothstep(0.0,0.6,d.y)); col=mix(col, uGround, smoothstep(0.0,-0.06,d.y)); }\n'+
 ' else { float vi=clamp((1.5707963-max(elS,-0.09))/3.14159265/uFrac, 0.0, 1.0); col=texture2D(uSky,vec2(u,1.0-vi)).rgb*uGain; float csw=max(dot(d,uSun),0.0); col*=mix(vec3(1.06,0.8,0.58), vec3(0.97,0.97,1.0), smoothstep(0.0,0.45,d.y)); col+=vec3(0.35,0.16,0.04)*pow(csw,6.0);\n'+
 '   col=mix(col, uHaze, (1.0-smoothstep(-0.03,0.12,d.y))*0.6); float cs=dot(d,uSun); col += vec3(1.0,0.72,0.42)*(uSunI*smoothstep(0.99994,0.99998,cs) + pow(max(cs,0.0),700.0)*1.5 + pow(max(cs,0.0),40.0)*0.12); }\n'+
 ' gl_FragColor=vec4(col,1.0); }';
const SKY_VERT = 'varying vec3 vDir; void main(){ vec4 wp=modelMatrix*vec4(position,1.0); vDir=wp.xyz-cameraPosition; gl_Position=projectionMatrix*viewMatrix*wp; gl_Position.z=gl_Position.w*0.99999; }';
function skyMaterial(texIn, isHDR){ return new THREE.ShaderMaterial({ vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { uSky:{value:texIn}, uGain:{value:1.55}, uRot:{value:SKY_ROT}, uShift:{value:SKY_SHIFT}, uIsHDR:{value:isHDR?1:0}, uFlip:{value:HDR.flipped?1:0}, uFrac:{value:0.53}, uSunI:{value:60}, uSun:{value:sunDir}, uHaze:{value:new THREE.Color(0.95,0.72,0.52)}, uGround:{value:new THREE.Color(0.10,0.085,0.065)} } }); }
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(6000, 64, 32), skyMaterial(skyTex, false)); skyDome.frustumCulled=false; skyDome.renderOrder=-1; scene.add(skyDome);
scene.fog.color.setRGB(0.66, 0.48, 0.34);
{ envHDR.mapping = THREE.EquirectangularReflectionMapping; envHDR.wrapS = THREE.RepeatWrapping;
  const envScene = new THREE.Scene(); envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 64, 32), skyMaterial(envHDR, true)));
  const pmrem = new THREE.PMREMGenerator(renderer); scene.environment = pmrem.fromScene(envScene, 0.0, 1, 1000).texture; scene.environmentIntensity = 0.9; }

// sun + shadows (static, rendered once)
const sun = new THREE.DirectionalLight(0xff9c5a, 3.6);
sun.target.position.set(0, 0, -50); sun.position.copy(sun.target.position).addScaledVector(sunDir, 700);
sun.castShadow = true; sun.shadow.mapSize.set(TQ.sm, TQ.sm);
Object.assign(sun.shadow.camera, { left: -270, right: 270, top: 160, bottom: -160, near: 100, far: 1400 }); sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.06; scene.add(sun); scene.add(sun.target);

// ------------------------------------------------------------------ post: (GTAO) -> bloom -> ACES output -> film (grain, vignette, slight CA/barrel)
const FilmShader = { uniforms: { tDiffuse:{value:null}, time:{value:0}, res:{value:new THREE.Vector2(1920,1080)}, grain:{value:CAPTURE?0.028:0.02}, vignette:{value:0.32}, ca:{value:0.0011}, dist:{value:0.03} },
  vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
  fragmentShader: 'uniform sampler2D tDiffuse; uniform float time, grain, vignette, ca, dist; uniform vec2 res; varying vec2 vUv;\n'+
  'float hash(vec3 p){ p=fract(p*0.3183099+0.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }\n'+
  'void main(){ vec2 c=vUv-0.5; float r2=dot(c,c); vec2 uv=0.5+c*(1.0+dist*r2)/(1.0+dist*0.5); vec2 dir=c*ca*2.0;\n'+
  ' vec3 col=vec3(texture2D(tDiffuse,uv+dir).r, texture2D(tDiffuse,uv).g, texture2D(tDiffuse,uv-dir).b);\n'+
  ' float vig=smoothstep(1.05,0.2,length(c*vec2(1.0,0.85))*1.3); col*=mix(1.0,vig,vignette);\n'+
  ' float n=hash(vec3(gl_FragCoord.xy, floor(time*30.0)+1.0))-0.5; float lum=dot(col,vec3(.299,.587,.114)); col+=n*grain*(0.5+0.8*(1.0-lum));\n'+
  ' col*=vec3(1.05,1.0,0.9); float L2=dot(col,vec3(.299,.587,.114)); col=mix(vec3(L2),col,1.1); col=clamp((col-0.5)*1.07+0.5,0.0,1.0);\n'+
  ' gl_FragColor=vec4(col,1.0); }' };
let composer, bloom, film, gtao=null;
function setupComposer(w,h){
  const rt = new THREE.WebGLRenderTarget(w,h,{ type: THREE.HalfFloatType, samples: TQ.msaa });
  composer = new EffectComposer(renderer, rt); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w,h);
  composer.addPass(new RenderPass(scene, camera));
  if (TQ.ao){ gtao = new GTAOPass(scene, camera, w, h); gtao.blendIntensity = 0.75; gtao.updateGtaoMaterial({ radius: 1.6, distanceExponent: 2.0, thickness: 2.5, scale: 1.0, samples: 16 }); gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 }); composer.addPass(gtao); }
  bloom = new UnrealBloomPass(new THREE.Vector2(w,h), 0.14, 0.45, 2.6); composer.addPass(bloom);
  composer.addPass(new OutputPass());
  film = new ShaderPass(FilmShader); film.uniforms.res.value.set(w*renderer.getPixelRatio(),h*renderer.getPixelRatio()); composer.addPass(film); }

// ------------------------------------------------------------------ camera rig: walk / fly / tour
const EYE = 1.65;
const rig = { pos: new THREE.Vector3(-62, DECK_Y+EYE, BANK_E+8), yaw: 0.2, pitch: 0.06, vel: new THREE.Vector3(), bob: 0, mode: CAPTURE?'script':(isTouch?'tour':'tour'), fly:false };
function groundAt(x,z){
  if (z>=BANK_E-0.2 && z<=BANK_E+24 && Math.abs(x)<=75) return DECK_Y;
  if (Math.abs(x)<=1.6 && z<BANK_E && z>=BANK_E-9.2) return 1.0 + (DECK_Y-1.0)*((z-(BANK_E-9.2))/9.2);
  if (Math.abs(x)<=9.7 && z<BANK_E-9 && z>=BANK_E-17.7) return 1.08;
  if (z<=BANK_W-1 && z>=BANK_W-9 && Math.abs(x)<=215) return TEMPLE.y+0.3;
  if (z<BANK_W-10 && z>BANK_W-260 && Math.abs(x)<300){ const tx=x-TEMPLE.x, tz=z-TEMPLE.z; if(Math.max(Math.abs(tx),Math.abs(tz))<31) return null; return TEMPLE.y; }
  return null; }
const keys = {};
addEventListener('keydown', e=>{ keys[e.code]=true; if(e.code==='KeyF'){ rig.fly=!rig.fly; toast(rig.fly?'Fly mode':'Walk mode'); } if(e.code==='KeyT'){ setMode(rig.mode==='tour'?'walk':'tour'); } if(e.code==='KeyH'){ document.getElementById('help')?.classList.toggle('hidden'); } });
addEventListener('keyup', e=>{ keys[e.code]=false; });
canvasEl.addEventListener('click', ()=>{ if(!isTouch && !CAPTURE){ if(rig.mode==='tour') setMode('walk'); canvasEl.requestPointerLock?.(); } });
document.addEventListener('mousemove', e=>{ if(document.pointerLockElement===canvasEl){ rig.yaw-=e.movementX*0.0022; rig.pitch=THREE.MathUtils.clamp(rig.pitch-e.movementY*0.0022,-1.3,1.3); } });
const touch = { move:null, look:null, mx:0, my:0 };
canvasEl.addEventListener('touchstart', e=>{ for(const t of e.changedTouches){ if(rig.mode==='tour') setMode('walk'); if(t.clientX<innerWidth/2 && !touch.move) touch.move={id:t.identifier,x:t.clientX,y:t.clientY}; else if(!touch.look) touch.look={id:t.identifier,x:t.clientX,y:t.clientY}; } e.preventDefault(); }, {passive:false});
canvasEl.addEventListener('touchmove', e=>{ for(const t of e.changedTouches){ if(touch.move&&t.identifier===touch.move.id){ touch.mx=THREE.MathUtils.clamp((t.clientX-touch.move.x)/60,-1,1); touch.my=THREE.MathUtils.clamp((t.clientY-touch.move.y)/60,-1,1); }
  if(touch.look&&t.identifier===touch.look.id){ rig.yaw-=(t.clientX-touch.look.x)*0.005; rig.pitch=THREE.MathUtils.clamp(rig.pitch-(t.clientY-touch.look.y)*0.005,-1.2,1.2); touch.look.x=t.clientX; touch.look.y=t.clientY; } } e.preventDefault(); }, {passive:false});
canvasEl.addEventListener('touchend', e=>{ for(const t of e.changedTouches){ if(touch.move&&t.identifier===touch.move.id){ touch.move=null; touch.mx=touch.my=0; } if(touch.look&&t.identifier===touch.look.id) touch.look=null; } });
function stepWalk(dt){
  let f=0,s=0; if(keys.KeyW||keys.ArrowUp)f+=1; if(keys.KeyS||keys.ArrowDown)f-=1; if(keys.KeyD||keys.ArrowRight)s+=1; if(keys.KeyA||keys.ArrowLeft)s-=1; f-=touch.my; s+=touch.mx;
  const run = keys.ShiftLeft||keys.ShiftRight; const spd = (rig.fly? (run?60:22) : (run?5.5:2.6));
  const fw = new THREE.Vector3(-Math.sin(rig.yaw),0,-Math.cos(rig.yaw)), rt = new THREE.Vector3(Math.cos(rig.yaw),0,-Math.sin(rig.yaw));
  const want = fw.multiplyScalar(f).add(rt.multiplyScalar(s)); if(want.lengthSq()>1) want.normalize(); want.multiplyScalar(spd);
  if(rig.fly){ want.y = ((keys.KeyE||keys.Space)?1:0) - ((keys.KeyQ||keys.KeyC)?1:0); want.y*=spd*0.6; }
  rig.vel.lerp(want, 1-Math.exp(-dt*8)); const np = rig.pos.clone().addScaledVector(rig.vel, dt);
  if(rig.fly){ np.y=Math.max(np.y,0.8); rig.pos.copy(np); }
  else { const gNew = groundAt(np.x, np.z); if(gNew!==null){ rig.pos.x=np.x; rig.pos.z=np.z; } else { const gx=groundAt(np.x,rig.pos.z); if(gx!==null) rig.pos.x=np.x; else { const gz=groundAt(rig.pos.x,np.z); if(gz!==null) rig.pos.z=np.z; } }
    const g = groundAt(rig.pos.x,rig.pos.z); if(g!==null) rig.pos.y += (g+EYE - rig.pos.y)*(1-Math.exp(-dt*10)); }
  const hs = Math.hypot(rig.vel.x, rig.vel.z); rig.bob += dt*hs*2.1; rig.bobAmp = THREE.MathUtils.lerp(rig.bobAmp||0, rig.fly?0:Math.min(1,hs/2.6), 1-Math.exp(-dt*6)); }
function lookYawPitch(from, to){ const d=to.clone().sub(from); return [Math.atan2(-d.x,-d.z), Math.atan2(d.y, Math.hypot(d.x,d.z))]; }
function applyRig(cam, pos, yaw, pitch, bob=0, bobAmp=0, roll=0){
  cam.position.copy(pos); const by = Math.abs(Math.sin(bob))*0.05*bobAmp - 0.025*bobAmp, bx = Math.sin(bob)*0.025*bobAmp;
  cam.position.y += by; cam.position.x += Math.cos(yaw)*bx; cam.position.z += -Math.sin(yaw)*bx;
  cam.rotation.set(pitch + Math.sin(bob*2)*0.004*bobAmp, yaw, Math.sin(bob)*0.006*bobAmp + roll); }

// ---- deterministic camera paths (time-parametrised Hermite through keyframes; zero velocity at both ends)
// The low sun sits 18 deg south of west; every path stays on the -X side so the sun is at or beyond the left frame edge.
const TY = TEMPLE.y, TZ = TEMPLE.z;
const PATHS = {
  landscape: { dur: 25, keys: [ // t, pos, look, vfov, exposure
    [0.0,  [-63, DECK_Y+EYE, BANK_E+7.5],  [9, 25+TY, TZ],  44, 0.95],
    [3.5,  [-60.8, DECK_Y+EYE+0.05, BANK_E+2.2], [8, 26+TY, TZ], 41, 0.95],
    [6.5,  [-60.5, 4.6, BANK_E-7],         [7, 28+TY, TZ],  39, 0.97],
    [10.5, [-62, 2.5, 44],                 [6, 29+TY, TZ],  37, 1.0],
    [14.5, [-64, 2.9, -6],                 [5, 31+TY, TZ],  36, 1.02],
    [18.5, [-57, 5.6, -72],                [3, 35+TY, TZ],  38, 1.05],
    [22.0, [-38, 9.5, -113],               [1, 44+TY, TZ],  45, 1.08],
    [25.0, [-30, 8.2, -125],               [-2, 50+TY, TZ],  49, 1.1] ] },
  reel: { dur: 15, keys: [
    [0.0,  [-42, 1.6, 34],   [-6, 22+TY, TZ], 58, 1.0],
    [5.0,  [-38, 2.3, -16],  [-3, 26+TY, TZ], 56, 1.02],
    [10.0, [-17, 5.2, -92],  [0, 42+TY, TZ],  60, 1.06],
    [13.0, [-12.5, 6.4, -120], [0, 60+TY, TZ],  64, 1.1],
    [15.0, [-12, 6.5, -121.5], [0, 63+TY, TZ], 64.5, 1.1] ] } };
function hermite(keys, t, get){ const n=keys.length; if(t<=keys[0][0]) return get(keys[0]); if(t>=keys[n-1][0]) return get(keys[n-1]);
  let i=0; while(t>keys[i+1][0]) i++; const t0=keys[i][0], t1=keys[i+1][0], dt=t1-t0, s=(t-t0)/dt;
  const p0=get(keys[i]), p1=get(keys[i+1]);
  const tan = j => (j<=0||j>=n-1) ? p0.map(()=>0) : get(keys[j+1]).map((v,k)=>(v-get(keys[j-1])[k])/(keys[j+1][0]-keys[j-1][0]));
  const m0=tan(i), m1=tan(i+1); const h00=2*s*s*s-3*s*s+1, h10=s*s*s-2*s*s+s, h01=-2*s*s*s+3*s*s, h11=s*s*s-s*s;
  return p0.map((v,k)=>h00*v + h10*dt*m0[k] + h01*p1[k] + h11*dt*m1[k]); }
function pathAt(name, t){ const P=PATHS[name]; const k=P.keys;
  const pos=new THREE.Vector3(...hermite(k,t,e=>e[1])), look=new THREE.Vector3(...hermite(k,t,e=>e[2])); const [fov,exp]=hermite(k,t,e=>[e[3],e[4]]);
  // gentle "operator" drift so it doesn't feel like a game camera
  pos.x += 0.06*Math.sin(t*0.71)+0.03*Math.sin(t*1.93); pos.y += 0.04*Math.sin(t*0.53+1)+0.02*Math.sin(t*1.37); look.x += 0.12*Math.sin(t*0.41); look.y += 0.08*Math.sin(t*0.6+2);
  const [yaw,pitch]=lookYawPitch(pos,look); return { pos, yaw, pitch, fov, exp, roll: 0.002*Math.sin(t*0.37) }; }
const TOUR_SPEED = 0.55; let tourTime = 0;
function setMode(m){ rig.mode=m; if(m!=='tour'){ camera.fov=62; camera.updateProjectionMatrix(); renderer.toneMappingExposure=1.0; } document.body.dataset.mode=m;
  if(m==='walk'){ const g=groundAt(rig.pos.x,rig.pos.z); if(g===null && !rig.fly){ rig.fly=true; toast('Fly mode (F to toggle) – the tour left you above the river'); } } else { document.exitPointerLock?.(); } updateButtons(); }
function stepTour(dt){ const D=PATHS.landscape.dur; tourTime=(tourTime+dt*TOUR_SPEED)%(D+4); const p=pathAt('landscape', Math.min(tourTime, D));
  camera.fov=p.fov; camera.updateProjectionMatrix(); rig.pos.copy(p.pos); rig.yaw=p.yaw; rig.pitch=p.pitch; rig.bobAmp=0; renderer.toneMappingExposure=p.exp; }

// ------------------------------------------------------------------ resize, UI, loop
let W=innerWidth, H=innerHeight;
function resize(w=innerWidth,h=innerHeight){ W=w; H=h; renderer.setSize(w,h,!CAPTURE); camera.aspect=w/h; camera.updateProjectionMatrix(); if(composer){ composer.setSize(w,h); bloom.resolution.set(w,h); film.uniforms.res.value.set(w*renderer.getPixelRatio(),h*renderer.getPixelRatio()); } }
function toast(msg){ const t=document.getElementById('toast'); if(!t) return; t.textContent=msg; t.classList.add('show'); clearTimeout(toast._t); toast._t=setTimeout(()=>t.classList.remove('show'),1800); }
function updateButtons(){ const b=document.getElementById('btnTour'); if(b) b.textContent = rig.mode==='tour' ? '■ Stop tour' : '▶ Auto tour'; }
if(!CAPTURE){ addEventListener('resize', ()=>resize());
  document.getElementById('btnTour')?.addEventListener('click', e=>{ e.stopPropagation(); setMode(rig.mode==='tour'?'walk':'tour'); });
  document.getElementById('btnFly')?.addEventListener('click', e=>{ e.stopPropagation(); rig.fly=!rig.fly; toast(rig.fly?'Fly mode':'Walk mode'); });
  document.getElementById('btnHelp')?.addEventListener('click', e=>{ e.stopPropagation(); document.getElementById('help')?.classList.toggle('hidden'); }); }
let simTime = 0;
const WORLD_T0 = 20; // boats/water phase offset so frame 0 already has traffic in view
function updateWorld(t){ const tt = WORLD_T0 + t; water.material.uniforms.time.value = tt*0.5; updateBoats(tt); updateHyacinth(tt); film.uniforms.time.value = t; }
resize(CAPTURE ? CW : innerWidth, CAPTURE ? CH : innerHeight);
setupComposer(W,H);
renderer.shadowMap.needsUpdate = true;
const clock = new THREE.Timer(); let fpsAcc=0, fpsN=0;
function frame(){
  clock.update(); const dt = Math.min(clock.getDelta(), 0.1); simTime += dt;
  if(rig.mode==='tour') stepTour(dt); else stepWalk(dt);
  applyRig(camera, rig.pos, rig.yaw, rig.pitch, rig.bob, rig.bobAmp||0);
  updateWorld(simTime); composer.render(dt);
  fpsAcc+=dt; fpsN++; if(fpsAcc>1){ const el=document.getElementById('fps'); if(el) el.textContent=Math.round(fpsN/fpsAcc)+' fps · '+QUALITY; fpsAcc=0; fpsN=0; }
  requestAnimationFrame(frame); }
// deterministic capture API: window.__scene.renderAt(t) for video frames, window.__wa.shot(view) for stills
let warmed = false;
function renderPath(name, t){ const p=pathAt(name, t); camera.fov=p.fov; camera.updateProjectionMatrix(); applyRig(camera, p.pos, p.yaw, p.pitch, 0, 0, p.roll); renderer.toneMappingExposure=p.exp; updateWorld(t);
  if(!warmed){ for(let i=0;i<3;i++) composer.render(1/30); warmed=true; } composer.render(1/30); }
window.__scene = { renderAt(t){ renderPath(PATH_NAME, t); return true; }, duration: PATHS[PATH_NAME].dur, path: PATH_NAME, quality: QUALITY };
window.__wa = {
  shot({pos, look, fov=60, t=8, exp=1.0}){ camera.fov=fov; camera.updateProjectionMatrix(); const p=new THREE.Vector3(...pos); const [y,pi]=lookYawPitch(p,new THREE.Vector3(...look));
    applyRig(camera,p,y,pi); renderer.toneMappingExposure=exp; updateWorld(t); if(!warmed){ for(let i=0;i<3;i++) composer.render(1/30); warmed=true; } composer.render(1/30); },
  walkFrame(i, fps=30){ renderPath(PATH_NAME, i/fps); },
  info(){ return { calls: renderer.info.render.calls, tris: renderer.info.render.triangles, hdr: HDR, sunEl: SUN_EL/D2R, skyShift: SKY_SHIFT/D2R }; },
  ready: true };
window.__ready = true;
document.getElementById('loading')?.remove();
if(!CAPTURE){ document.body.dataset.mode = rig.mode; updateButtons(); requestAnimationFrame(frame); }
