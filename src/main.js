import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { Water } from 'three/addons/objects/Water.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
const mergeVerts = g => { g.deleteAttribute('uv'); g.deleteAttribute('normal'); return mergeVertices(g); };

// ------------------------------------------------------------------ setup
const Q = new URLSearchParams(location.search);
const CAPTURE = Q.has('capture');
const isTouch = matchMedia('(pointer: coarse)').matches;
const QUALITY = Q.get('q') || (CAPTURE ? 'high' : (isTouch ? 'low' : 'med'));
const LOW = QUALITY === 'low';

function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;}}
let rand = mulberry32(20261215);
const R = (a,b)=>a+(b-a)*rand();
const pick = arr => arr[Math.floor(rand()*arr.length)];
const D2R = Math.PI/180;

// Sun: December sunset in Bangkok sets ~25 deg south of west. -Z = west, -X = south.
const SUN_EL = 5.5*D2R, SUN_AZ = 18*D2R;
const sunDir = new THREE.Vector3(-Math.sin(SUN_AZ)*Math.cos(SUN_EL), Math.sin(SUN_EL), -Math.cos(SUN_AZ)*Math.cos(SUN_EL)).normalize();
const f3 = v => 'vec3('+v.map(x=>x.toFixed(5)).join(',')+')';

// ---- atmospheric haze: height fog + sun in-scattering (patched into every material)
const HAZE = { falloff: 1/40, sun: [0.55, 0.30, 0.12] };
THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\nvarying float vFogDepth; varying vec3 vFogDir;\n#endif';
THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\nvFogDepth = - mvPosition.z;\nvFogDir = (vec4(mvPosition.xyz,0.0) * viewMatrix).xyz;\n#endif';
THREE.ShaderChunk.fog_pars_fragment = '#ifdef USE_FOG\nuniform vec3 fogColor; varying float vFogDepth; varying vec3 vFogDir;\n#ifdef FOG_EXP2\nuniform float fogDensity;\n#else\nuniform float fogNear; uniform float fogFar;\n#endif\n#endif';
THREE.ShaderChunk.fog_fragment = '#ifdef USE_FOG\n{\n#ifdef FOG_EXP2\nfloat fD = fogDensity;\n#else\nfloat fD = 1.0/fogFar;\n#endif\n'+
 'float fdist = length(vFogDir); vec3 fdir = vFogDir / max(fdist,1e-4);\n'+
 'float hb = '+HAZE.falloff.toFixed(5)+'; float cy = max(cameraPosition.y,0.0); float dy = vFogDir.y;\n'+
 'float ht = abs(dy) > 0.05 ? (exp(-hb*cy) - exp(-hb*max(cy+dy,0.0))) / (hb*dy) : exp(-hb*cy);\n'+
 'float fogAmt = clamp(1.0 - exp(-fD * fdist * ht), 0.0, 1.0);\n'+
 'float sa = max(dot(fdir, '+f3(sunDir.toArray())+'), 0.0);\n'+
 'vec3 fc = fogColor + '+f3(HAZE.sun)+' * (0.35*pow(sa, 6.0) + pow(sa, 48.0));\n'+
 'gl_FragColor.rgb = mix(gl_FragColor.rgb, fc, fogAmt);\n}\n#endif';

const canvasEl = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: CAPTURE });
renderer.setPixelRatio(CAPTURE ? 1 : Math.min(devicePixelRatio, LOW ? 1 : 1.5));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(new THREE.Color(0.50, 0.38, 0.30), 1/950);
const camera = new THREE.PerspectiveCamera(72, 16/9, 0.3, 7000);
camera.rotation.order = 'YXZ';

// ------------------------------------------------------------------ procedural textures
function mkCanvas(w,h){ const c=document.createElement('canvas'); c.width=w; c.height=h; return [c, c.getContext('2d')]; }
const ANISO = renderer.capabilities.getMaxAnisotropy();
function tex(c, {srgb=true, repeat=[1,1]}={}){ const t=new THREE.CanvasTexture(c); t.wrapS=t.wrapT=THREE.RepeatWrapping; t.repeat.set(repeat[0],repeat[1]); if(srgb) t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=Math.min(8,ANISO); return t; }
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
  for(let y=0;y<S;y++)for(let x=0;x<S;x++){ const v=noise(x/S*cells,y/S*cells,cells,oct); const col=fn(v,x,y); const i=(y*S+x)*4; d[i]=col[0];d[i+1]=col[1];d[i+2]=col[2];d[i+3]=255; }
  g.putImageData(im,0,0); return [c,g]; }

// Porcelain mosaic (Wat Arun's broken-china flower motifs). 1 tile = 2.4 m
const MOSAIC_M = 2.4;
function makeMosaic(){
  const S = LOW ? 512 : 1024; const k = S/1024;
  const [c,g] = noiseCanvas(S, 24, v=>{ const b=0.86+0.22*v; return [232*b,224*b,206*b]; });
  const [cr,gr] = noiseCanvas(S, 24, v=>{ const b=200+40*v; return [b,b,b]; });
  const [cn,gn] = mkCanvas(S,S); gn.fillStyle='rgb(128,128,255)'; gn.fillRect(0,0,S,S);
  const pal = ['#f4f1e8','#f4f1e8','#a9cfdc','#8cbca3','#e9b0a6','#ecd27a','#4d7db5','#d0674c','#79a86e','#f0e6c8'];
  const shard = (draw, col) => {
    const rough = Math.floor(R(18,95)); const tx = R(-0.45,0.45), ty = R(-0.45,0.45); const nz = Math.sqrt(1-tx*tx-ty*ty);
    const ncol = 'rgb('+Math.floor((tx*0.5+0.5)*255)+','+Math.floor((ty*0.5+0.5)*255)+','+Math.floor((nz*0.5+0.5)*255)+')';
    for (const [ctx, fill] of [[g,col],[gr,'rgb('+rough+','+rough+','+rough+')'],[gn,ncol]]) {
      ctx.fillStyle = fill; for(const ox of [-S,0,S]) for(const oy of [-S,0,S]) { ctx.save(); ctx.translate(ox,oy); draw(ctx); ctx.restore(); }
    }
    g.strokeStyle='rgba(120,105,85,0.35)'; g.lineWidth=1.2*k;
  };
  const grid = 8, cell = S/grid;
  for (let gy=0; gy<grid; gy++) for (let gx=0; gx<grid; gx++) {
    const cx = (gx + (gy%2)*0.5 + 0.5)*cell, cy = (gy+0.5)*cell;
    const petals = pick([6,8,8,10]); const pc = pick(pal), cc = pick(pal), rad = cell*R(0.30,0.40);
    for (let p=0;p<petals;p++){ const a = p/petals*Math.PI*2 + R(-0.05,0.05);
      shard(ctx=>{ ctx.beginPath(); ctx.ellipse(cx+Math.cos(a)*rad*0.55, cy+Math.sin(a)*rad*0.55, rad*0.42, rad*0.17, a, 0, Math.PI*2); ctx.fill(); }, pc); }
    shard(ctx=>{ ctx.beginPath(); ctx.arc(cx,cy,rad*0.2,0,Math.PI*2); ctx.fill(); }, cc);
    for (let l=0;l<4;l++){ const a = l/4*Math.PI*2+Math.PI/4; const lx=cx+Math.cos(a)*cell*0.5, ly=cy+Math.sin(a)*cell*0.5;
      shard(ctx=>{ ctx.beginPath(); ctx.ellipse(lx,ly,cell*0.09,cell*0.045,a+Math.PI/2,0,Math.PI*2); ctx.fill(); }, pick(['#7fb08f','#8cbca3','#5f9a7a'])); }
  }
  for (let i=0;i<900*k*k*4;i++){ const x=R(0,S), y=R(0,S), s=R(2,7)*k, a=R(0,6.28); const col = pick(pal);
    shard(ctx=>{ ctx.beginPath(); ctx.moveTo(x+Math.cos(a)*s,y+Math.sin(a)*s); ctx.lineTo(x+Math.cos(a+2.1)*s,y+Math.sin(a+2.1)*s); ctx.lineTo(x+Math.cos(a+4.0)*s*0.8,y+Math.sin(a+4.0)*s*0.8); ctx.fill(); }, col); }
  const rep = [1/MOSAIC_M, 1/MOSAIC_M];
  return { map: tex(c,{repeat:rep}), rough: tex(cr,{srgb:false,repeat:rep}), normal: tex(cn,{srgb:false,repeat:rep}) };
}
// Weathering: rain streaks + blotches, multiplied into albedo at a 12 m scale
function makeGrime(){
  const S=512; const [c,g] = noiseCanvas(S, 8, v=>{ const b = 255*(1-0.2*Math.pow(v,2.2)); return [b, b*0.985, b*0.96]; }, 5);
  for (let i=0;i<260;i++){ const x=R(0,S), y=R(-50,S), len=R(30,200), w=R(1,7); const gr = g.createLinearGradient(0,y,0,y+len);
    const a = R(0.03,0.18); gr.addColorStop(0,'rgba(70,60,45,'+a+')'); gr.addColorStop(1,'rgba(70,60,45,0)'); g.fillStyle=gr;
    for (const ox of [-S,0,S]) g.fillRect(x+ox,y,w,len); }
  return tex(c,{srgb:true});
}
const grimeTex = makeGrime();
function addGrime(mat, scale, key){ mat.onBeforeCompile = sh => { sh.uniforms.grimeMap = { value: grimeTex };
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D grimeMap;')
      .replace('#include <map_fragment>', '#include <map_fragment>\n#ifdef USE_MAP\n diffuseColor.rgb *= texture2D(grimeMap, vMapUv*'+scale.toFixed(4)+').rgb;\n#endif'); };
  mat.customProgramCacheKey = () => 'grime'+key; return mat; }

function makeStucco(base=[236,230,216], cells=20){ const [c] = noiseCanvas(256, cells, v=>{ const b=0.9+0.16*v; return base.map(x=>x*b); }); return c; }
function makeRoofTiles(main, edge){
  const S=256; const [c,g]=mkCanvas(S,S); g.fillStyle=edge; g.fillRect(0,0,S,S);
  const rows=8, cols=8; for(let r=0;r<rows;r++) for(let q=0;q<cols;q++){ const x=q*S/cols + (r%2)*S/cols/2, y=r*S/rows;
    const gr=g.createLinearGradient(0,y,0,y+S/rows); gr.addColorStop(0,main[0]); gr.addColorStop(1,main[1]); g.fillStyle=gr;
    for(const ox of [-S,0]) { g.beginPath(); g.roundRect(x+ox+1,y+1,S/cols-2,S/rows-1,[0,0,8,8]); g.fill(); } }
  return c; }
function makeWood(){ const S=512; const [c,g] = noiseCanvas(S, 6, v=>{ const b=0.75+0.3*v; return [128*b,92*b,62*b]; });
  const n=8; for(let i=0;i<n;i++){ g.fillStyle='rgba(30,20,12,0.6)'; g.fillRect(0, i*S/n, S, 3); g.fillStyle='rgba(255,230,200,'+R(0,0.08)+')'; g.fillRect(0,i*S/n+3,S,S/n-3);
    for(let j=0;j<30;j++){ g.strokeStyle='rgba(60,40,25,'+R(0.05,0.2)+')'; g.lineWidth=1; g.beginPath(); const y=i*S/n+R(4,S/n); g.moveTo(0,y); g.bezierCurveTo(S*0.3,y+R(-3,3),S*0.6,y+R(-3,3),S,y); g.stroke(); } }
  return c; }
function makePavers(){ const S=512; const [c,g] = noiseCanvas(S, 16, v=>{ const b=0.78+0.3*v; return [170*b,162*b,150*b]; });
  g.strokeStyle='rgba(60,55,50,0.55)'; g.lineWidth=3; const n=8; for(let i=0;i<=n;i++){ g.beginPath(); g.moveTo(0,i*S/n); g.lineTo(S,i*S/n); g.stroke(); }
  for(let r=0;r<n;r++) for(let q=0;q<=n/2;q++){ const x=q*S/(n/2)+(r%2)*S/n; g.beginPath(); g.moveTo(x,r*S/n); g.lineTo(x,(r+1)*S/n); g.stroke(); }
  return c; }
function makeFacade(wall, win){ const S=256; const [c,g]=noiseCanvas(S, 12, v=>{ const b=0.88+0.2*v; return wall.map(x=>x*b); });
  for(let r=0;r<4;r++) for(let q=0;q<3;q++){ g.fillStyle=win; g.fillRect(20+q*80, 22+r*60, 50, 36); g.fillStyle='rgba(255,255,255,0.15)'; g.fillRect(20+q*80, 22+r*60, 50, 3); }
  return c; }
function makeShophouse(wall, shutter){ const S=256; const [c,g]=noiseCanvas(S, 12, v=>{ const b=0.86+0.22*v; return wall.map(x=>x*b); });
  g.fillStyle=shutter; g.fillRect(28,30,60,70); g.fillRect(168,30,60,70); g.fillStyle='rgba(0,0,0,0.25)'; g.fillRect(10,112,236,8);
  g.fillStyle='#3a3530'; g.fillRect(16,150,224,106); for(let i=0;i<22;i++){ g.fillStyle='rgba(255,255,255,0.07)'; g.fillRect(16,152+i*5,224,1);} return c; }
function makeLeaf(){ const S=256; const [c,g]=mkCanvas(S,S); g.clearRect(0,0,S,S); g.strokeStyle='#5a6b2a'; g.lineWidth=5; g.beginPath(); g.moveTo(S/2,0); g.lineTo(S/2,S); g.stroke();
  for(let i=0;i<46;i++){ const y=i/46*S; const len=S*0.48*Math.sin(Math.PI*(0.15+0.85*i/46)); for(const s of [-1,1]){ g.strokeStyle='hsl('+R(70,95)+','+R(35,55)+'%,'+R(22,34)+'%)'; g.lineWidth=R(3,6); g.beginPath(); g.moveTo(S/2,y); g.quadraticCurveTo(S/2+s*len*0.5,y+6,S/2+s*len,y+R(14,26)); g.stroke(); } }
  return c; }
function makeWaterNormals(){
  const S = 512; const h = new Float32Array(S*S); const waves=[]; const rr = mulberry32(99);
  for(let i=0;i<40;i++){ const ang=rr()*Math.PI*2; const f = Math.round(2+rr()*rr()*28); waves.push([Math.round(Math.cos(ang)*f), Math.round(Math.sin(ang)*f), rr()*6.28, 1/Math.pow(f,1.1)]); }
  for(let y=0;y<S;y++)for(let x=0;x<S;x++){ let s=0; for(const w of waves) s+= w[3]*Math.sin((w[0]*x+w[1]*y)/S*Math.PI*2+w[2]); h[y*S+x]=s; }
  const [c,g]=mkCanvas(S,S); const im=g.createImageData(S,S); const d=im.data; const str=6.0;
  for(let y=0;y<S;y++)for(let x=0;x<S;x++){ const dx=h[y*S+(x+1)%S]-h[y*S+(x-1+S)%S], dy=h[((y+1)%S)*S+x]-h[((y-1+S)%S)*S+x];
    let nx=-dx*str*1.4, ny=-dy*str*1.4, nz=1; const l=Math.hypot(nx,ny,nz); const i=(y*S+x)*4; d[i]=(nx/l*0.5+0.5)*255; d[i+1]=(ny/l*0.5+0.5)*255; d[i+2]=(nz/l*0.5+0.5)*255; d[i+3]=255; }
  g.putImageData(im,0,0); const t=tex(c,{srgb:false}); return t; }
function makeFoam(){ const S=128; const [c,g]=mkCanvas(S,S*2); const im=g.createImageData(S,S*2); const d=im.data;
  for(let y=0;y<S*2;y++)for(let x=0;x<S;x++){ const v=y/(S*2); const u=(x/S-0.5)*2; const edge = Math.abs(Math.abs(u) - v*0.9);
    const n=noise(x/S*8,y/S*8,16,3); let a = Math.max(0, 1-edge*5) * (1-v) * (0.4+n) + Math.max(0,1-Math.abs(u)*6)*(1-v)*0.6*n; a=Math.min(1,a);
    const i=(y*S+x)*4; d[i]=255;d[i+1]=250;d[i+2]=240;d[i+3]=a*255; }
  g.putImageData(im,0,0); return new THREE.CanvasTexture(c); }

const mosaic = makeMosaic();
const stuccoTex = tex(makeStucco(), {repeat:[0.25,0.25]});
const roofOrange = tex(makeRoofTiles(['#d8692a','#a3421b'],'#40562e'), {repeat:[0.6,0.6]});
const roofGreen  = tex(makeRoofTiles(['#3f7a4a','#28553a'],'#b8862e'), {repeat:[0.6,0.6]});
const woodTex = tex(makeWood(), {repeat:[0.35,0.35]});
const paverTex = tex(makePavers(), {repeat:[0.25,0.25]});
const leafTex = tex(makeLeaf()); leafTex.wrapS = leafTex.wrapT = THREE.ClampToEdgeWrapping;
const waterNormals = makeWaterNormals();
const foamTex = makeFoam();

// ------------------------------------------------------------------ materials
const M = {};
M.porcelain = addGrime(new THREE.MeshPhysicalMaterial({ map: mosaic.map, roughnessMap: mosaic.rough, normalMap: mosaic.normal, normalScale: new THREE.Vector2(0.9,0.9),
  roughness: 1.0, metalness: 0, clearcoat: 0.18, clearcoatRoughness: 0.3, specularIntensity: 1.0, envMapIntensity: 1.0 }), MOSAIC_M/12, 'p');
M.stucco = addGrime(new THREE.MeshStandardMaterial({ map: stuccoTex, roughness: 0.92 }), 0.33, 's');
M.stuccoWarm = addGrime(new THREE.MeshStandardMaterial({ map: stuccoTex, color: 0xf3dcc0, roughness: 0.9 }), 0.33, 'sw');
M.niche = new THREE.MeshStandardMaterial({ color: 0x2c2018, roughness: 0.8 });
M.gold = new THREE.MeshPhysicalMaterial({ color: 0xd6a548, metalness: 1, roughness: 0.28, envMapIntensity: 1.3 });
M.bronze = new THREE.MeshPhysicalMaterial({ color: 0x9a7a4a, metalness: 1, roughness: 0.4 });
M.roofO = new THREE.MeshStandardMaterial({ map: roofOrange, roughness: 0.55, side: THREE.DoubleSide });
M.roofG = new THREE.MeshStandardMaterial({ map: roofGreen, roughness: 0.55, side: THREE.DoubleSide });
M.gable = new THREE.MeshPhysicalMaterial({ color: 0x8a1f17, roughness: 0.5, side: THREE.DoubleSide });
M.wood = addGrime(new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.85 }), 0.4, 'w');
M.pavers = addGrime(new THREE.MeshStandardMaterial({ map: paverTex, roughness: 0.88 }), 0.25, 'pv');
M.concrete = addGrime(new THREE.MeshStandardMaterial({ map: tex(makeStucco([150,145,138],32),{repeat:[0.2,0.2]}), roughness: 0.95 }), 0.25, 'c');
M.rail = new THREE.MeshStandardMaterial({ color: 0xe9e6dc, roughness: 0.45, metalness: 0.1 });
M.redPost = new THREE.MeshStandardMaterial({ color: 0x8e2a1c, roughness: 0.55 });
M.ground = addGrime(new THREE.MeshStandardMaterial({ map: tex(makeStucco([118,112,84],24),{repeat:[0.05,0.05]}), roughness: 1 }), 0.3, 'g');
M.foliage = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
M.trunk = new THREE.MeshStandardMaterial({ color: 0x5a4a3a, roughness: 0.95 });
M.leaf = new THREE.MeshStandardMaterial({ map: leafTex, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.8 });
M.city = new THREE.MeshStandardMaterial({ roughness: 0.85 });
M.lampOn = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffb36b, emissiveIntensity: 6 });
M.bulb = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffc27a, emissiveIntensity: 2.5 });

// ------------------------------------------------------------------ geometry helpers
// Redented ("ย่อมุมไม้สิบสอง") square outline, half-size 1, CCW in x-z.
function redOutline(k, s){ const c = 1 - k*s; const q=[[1,-c],[1,c]]; let x=1,y=c;
  for(let i=1;i<=k;i++){ x-=s; q.push([x,y]); if(i<k){ y+=s; q.push([x,y]); } }
  const out=[]; for(let r=0;r<4;r++) for(const [a,b] of q){ let px=a,pz=b; for(let j=0;j<r;j++){ const t=px; px=-pz; pz=t; } out.push([px,pz]); }
  return out; }
function convexIdx(o){ const res=[]; const n=o.length; for(let i=0;i<n;i++){ const a=o[(i-1+n)%n], b=o[i], c=o[(i+1)%n];
  const cr=(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]); if(cr>1e-6) res.push(i); } return res; }
// sweep a radial profile [[halfWidth,y],...] around an outline -> faceted geometry, UVs in metres
function sweep(profile, outline){
  const n=outline.length; const cum=[0]; for(let i=0;i<n;i++){ const a=outline[i], b=outline[(i+1)%n]; cum.push(cum[i]+Math.hypot(b[0]-a[0],b[1]-a[1])); }
  const P=[], N=[], U=[];
  for(let j=0;j<profile.length-1;j++){ const [r0,y0]=profile[j], [r1,y1]=profile[j+1]; const dr=r1-r0, dy=y1-y0; if (Math.abs(dr)<1e-6 && Math.abs(dy)<1e-6) continue;
    for(let i=0;i<n;i++){ const a=outline[i], b=outline[(i+1)%n]; const ex=b[0]-a[0], ez=b[1]-a[1]; const el=Math.hypot(ex,ez); const nx=ez/el, nz=-ex/el; const d=a[0]*nx+a[1]*nz;
      let Nx=nx*dy, Ny=-dr*d, Nz=nz*dy; const l=Math.hypot(Nx,Ny,Nz)||1; Nx/=l;Ny/=l;Nz/=l;
      const A0=[r0*a[0],y0,r0*a[1]], B0=[r0*b[0],y0,r0*b[1]], A1=[r1*a[0],y1,r1*a[1]], B1=[r1*b[0],y1,r1*b[1]];
      const rm=(r0+r1)/2; const uA=cum[i]*rm, uB=cum[i+1]*rm; const vs = Math.abs(dy) < 1e-6 ? null : 1;
      const v0 = vs ? y0 : r0, v1 = vs ? y1 : r1;
      const tri=(p,q,w,tp,tq,tw)=>{ P.push(...p,...q,...w); N.push(Nx,Ny,Nz,Nx,Ny,Nz,Nx,Ny,Nz); U.push(...tp,...tq,...tw); };
      tri(A0,B1,B0,[uA,v0],[uB,v1],[uB,v0]); tri(A0,A1,B1,[uA,v0],[uA,v1],[uB,v1]); } }
  const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); g.setAttribute('normal',new THREE.Float32BufferAttribute(N,3)); g.setAttribute('uv',new THREE.Float32BufferAttribute(U,2)); return g; }
function mesh(geo, mat, {cast=true, recv=true}={}){ const m=new THREE.Mesh(geo,mat); m.castShadow=cast; m.receiveShadow=recv; return m; }
function instanced(geo, mat, mats, {cast=true, recv=true, colors=null}={}){ const im=new THREE.InstancedMesh(geo, mat, mats.length); mats.forEach((m,i)=>im.setMatrixAt(i,m)); if(colors) colors.forEach((c,i)=>im.setColorAt(i,c)); im.castShadow=cast; im.receiveShadow=recv; im.instanceMatrix.needsUpdate=true; return im; }
const _m4=new THREE.Matrix4(), _q=new THREE.Quaternion(), _e=new THREE.Euler(), _v=new THREE.Vector3(), _s=new THREE.Vector3();
function M4(x,y,z, rx=0,ry=0,rz=0, sx=1,sy=1,sz=1){ return new THREE.Matrix4().compose(new THREE.Vector3(x,y,z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx,ry,rz,'YXZ')), new THREE.Vector3(sx,sy,sz)); }
function boxUV(w,h,d, uvScale=1){ const g=new THREE.BoxGeometry(w,h,d); const uv=g.attributes.uv, p=g.attributes.position, n=g.attributes.normal;
  for(let i=0;i<uv.count;i++){ const ax=Math.abs(n.getX(i)), ay=Math.abs(n.getY(i)); let u,v; if(ay>0.5){u=p.getX(i);v=p.getZ(i);} else if(ax>0.5){u=p.getZ(i);v=p.getY(i);} else {u=p.getX(i);v=p.getY(i);} uv.setXY(i,u*uvScale,v*uvScale); }
  return g; }

// ------------------------------------------------------------------ the temple
const temple = new THREE.Group(); scene.add(temple);
const TEMPLE = new THREE.Vector3(0, 1.8, -186);   // centre of the complex on the west bank
temple.position.copy(TEMPLE);
const OUT = redOutline(3, 0.085);
const CONVEX = convexIdx(OUT);
const finialMats = [], balMats = [], stepMats = [], stringerMats = [], lampDots = [];
const finialGeo = (()=>{ const g=new THREE.ConeGeometry(0.5,1,4,1); g.translate(0,0.5,0); g.scale(1,1,0.45); return g; })();

function towerProfile(S){
  const p=[]; const add=(r,y)=>p.push([r*S,y*S]); const tiers=[];
  add(11,0);add(11.5,0.5);add(11.5,0.9);add(10.7,1.4);add(10.7,3.0);add(11.15,3.4);add(11.15,3.8);add(10.3,4.4);add(9.8,6);
  add(9.6,6.2); add(9.5,13.5); add(10.15,13.9); add(10.15,14.6); add(9.3,15.3);
  const n=7, y0=15.3, y1=43, h=(y1-y0)/n;
  for(let i=0;i<n;i++){ const t=(i+0.5)/n; const rE=1.45+7.9*Math.pow(Math.cos(t*Math.PI/2),1.1); const yb=y0+i*h;
    add(rE*0.92,yb); add(rE*1.08,yb+0.1*h); add(rE*1.08,yb+0.2*h); add(rE*0.95,yb+0.3*h); add(rE*1.0,yb+0.8*h); add(rE*0.88,yb+h);
    tiers.push([rE*1.08*S, (yb+0.2*h)*S, rE*S]); }
  add(1.7,43); add(2.0,43.4); add(1.4,44.2); add(1.6,44.8); add(1.05,45.6); add(1.25,46.2); add(0.75,47); add(0.85,47.6); add(0.45,48.4); add(0,48.6);
  return { p, tiers, top: 48.6*S };
}
function spireGeo(S){ const pts=[[0.32,0],[0.32,2.4],[0.55,2.6],[0.22,2.9],[0.22,5.2],[0.42,5.4],[0.16,5.7],[0.13,7.6],[0.25,7.8],[0.06,8.3],[0.0,9.4]].map(([r,y])=>new THREE.Vector2(r*S,y*S));
  const g=new THREE.LatheGeometry(pts, 10); const parts=[g];
  for(const a of [-0.45,0,0.45]){ const c=new THREE.CylinderGeometry(0.03*S,0.05*S,1.6*S,5); c.translate(0,0.8*S,0); c.rotateZ(a); c.translate(0,7.0*S,0); parts.push(c); }
  return mergeGeometries(parts.map(x=>x.index?x.toNonIndexed():x).map(x=>{ x.deleteAttribute('uv'); return x; })); }
function niche(S, parent, y0, r, side){ // arched portico with dark recess on each face of the tower body
  const g=new THREE.Group(); const w=5.2*S, h=6.6*S, d=1.4*S;
  const body=mesh(boxUV(w,h,d,1), M.porcelain); body.position.set(0,h/2,0); g.add(body);
  const shape=new THREE.Shape(); shape.moveTo(-w*0.55,0); shape.quadraticCurveTo(-w*0.5,h*0.45,0,h*0.62); shape.quadraticCurveTo(w*0.5,h*0.45,w*0.55,0); shape.lineTo(-w*0.55,0);
  const ped=mesh(new THREE.ExtrudeGeometry(shape,{depth:d*1.1,bevelEnabled:false}), M.porcelain); ped.position.set(0,h,-d*0.55); g.add(ped);
  const rec=mesh(new THREE.BoxGeometry(w*0.62,h*0.72,0.2*S), M.niche); rec.position.set(0,h*0.42,d/2+0.02*S); g.add(rec);
  const fig=mesh(new THREE.CapsuleGeometry(0.75*S,1.6*S,4,8), M.stuccoWarm); fig.position.set(0,h*0.38,d/2+0.3*S); g.add(fig);
  g.rotation.y = side*Math.PI/2; const dir=new THREE.Vector3(Math.sin(side*Math.PI/2),0,Math.cos(side*Math.PI/2));
  g.position.copy(dir.multiplyScalar(r+d*0.3)).setY(y0); parent.add(g); }
function addRing(list, hw, y, spacing, geoScale, offsetPos, rotY=0){ // instances along outline edges
  const n=OUT.length; for(let i=0;i<n;i++){ const a=OUT[i], b=OUT[(i+1)%n]; const len=Math.hypot(b[0]-a[0],b[1]-a[1])*hw; const cnt=Math.max(1,Math.floor(len/spacing));
    for(let j=0;j<cnt;j++){ const t=(j+0.5)/cnt; list.push(M4(offsetPos.x+(a[0]+(b[0]-a[0])*t)*hw, offsetPos.y+y, offsetPos.z+(a[1]+(b[1]-a[1])*t)*hw, 0,rotY,0, geoScale,geoScale,geoScale)); } } }
function stairs(off, hwFrom, run, y0, y1, width){ // steep stairs on 4 sides (run outward from hwFrom)
  const rise=y1-y0; const nSteps=Math.max(3,Math.round(rise/0.32)); const tr=run/nSteps, rs=rise/nSteps;
  for(let s4=0;s4<4;s4++){ const ang=s4*Math.PI/2; const dx=Math.sin(ang), dz=Math.cos(ang);
    for(let i=0;i<nSteps;i++){ const depth=run-i*tr; const dist=hwFrom+depth/2; const yy=y0+(i+0.5)*rs;
      stepMats.push(M4(off.x+dx*dist, off.y+yy, off.z+dz*dist, 0,ang,0, width, rs, depth)); }
    const L=Math.hypot(rise,run), slope=Math.atan2(rise,run);
    for(const sd of [-1,1]){ const px=dz*sd*(width/2+0.25), pz=-dx*sd*(width/2+0.25); const dist=hwFrom+run/2;
      stringerMats.push(M4(off.x+dx*dist+px, off.y+y0+rise/2+0.45, off.z+dz*dist+pz, slope,ang,0, 0.5, 0.9, L)); } } }
// note: stringer rotation uses YXZ euler: yaw ang then pitch 'slope' around local x -> box along local z tilts up toward the wall

function buildPrang(off, S, terraces, nicheY){
  const grp = new THREE.Group(); grp.position.copy(off); temple.add(grp);
  let baseY = 0;
  terraces.forEach((t,ti)=>{ const {hw,y0,y1} = t; const nx = terraces[ti+1];
    const prof=[[hw+0.6*S,y0],[hw+0.6*S,y0+0.7*S],[hw,y0+1.1*S],[hw,y1-0.8*S],[hw+0.45*S,y1-0.45*S],[hw+0.45*S,y1],[0,y1]];
    grp.add(mesh(sweep(prof, OUT), M.porcelain));
    grp.add(mesh(sweep([[hw+0.25*S,y1],[hw+0.25*S,y1+1.1*S],[hw-0.2*S,y1+1.1*S],[hw-0.2*S,y1]], OUT), M.porcelain));
    addRing(balMats, hw, y1+1.1*S, 1.6*S, S, off);
    const run = (y1-y0)*0.55; stairs(off, hw, run, y0, y1+0.2, (ti===0?3.0:2.4)*S);
    for (const c of CONVEX) lampDots.push(new THREE.Vector3(off.x+OUT[c][0]*(hw+0.3*S), off.y+y1+1.3*S, off.z+OUT[c][1]*(hw+0.3*S)));
    baseY = y1; });
  const tp = towerProfile(S); const tw = mesh(sweep(tp.p, OUT), M.porcelain); tw.position.y = baseY; grp.add(tw);
  tp.tiers.forEach(([r,y,rE],i)=>{ for(const c of CONVEX){ const o=OUT[c]; const ang=Math.atan2(o[0],o[1]); const s=rE*0.17;
      finialMats.push(M4(off.x+o[0]*r, off.y+baseY+y, off.z+o[1]*r, 0, ang, 0, s, s*1.7, s)); } });
  const sp = mesh(spireGeo(S), M.bronze); sp.position.y = baseY + tp.top - 0.3*S; grp.add(sp);
  for(let s=0;s<4;s++) niche(S, grp, baseY + 6.2*S, 9.5*S, s);
  return { top: baseY + tp.top + 9.4*S };
}
const central = buildPrang(new THREE.Vector3(0,0,0), 1, [ {hw:24,y0:0,y1:5.5}, {hw:18.5,y0:5.5,y1:12}, {hw:14,y0:12,y1:19.5} ]);
const SAT_S = 0.46;
for (const [sx,sz] of [[-1,-1],[1,-1],[-1,1],[1,1]]) buildPrang(new THREE.Vector3(sx*33, 0, sz*33), SAT_S, [ {hw:8.5,y0:0,y1:2.6}, {hw:6.6,y0:2.6,y1:5.4} ]);

// Mondops (square pavilions with stepped spires) at the cardinal points
const OUT2 = redOutline(2, 0.12);
function mondop(x,z,rotY){
  const g=new THREE.Group(); g.position.set(x,0,z); g.rotation.y=rotY; temple.add(g);
  const prof=[[4.6,0],[4.6,0.5],[4.2,0.8],[4.2,1.6],[4.4,1.8],[3.6,2.0],[3.6,6.6],[4.7,6.9],[4.5,7.3],[3.4,7.5],[3.4,8.3],[3.9,8.5],[2.9,8.8],[2.9,9.5],[3.3,9.7],[2.4,10.0],[2.4,10.6],[2.7,10.8],[1.8,11.1],[1.8,11.7],[2.0,11.9],[1.1,12.3],[1.1,13.0],[0.7,13.5],[0.5,15.0],[0.28,16.2],[0,17.6]];
  g.add(mesh(sweep(prof, OUT2), M.porcelain));
  for(let s=0;s<4;s++){ const a=s*Math.PI/2; const d=mesh(new THREE.BoxGeometry(1.8,3.4,0.3), M.niche); d.position.set(Math.sin(a)*3.62,3.7,Math.cos(a)*3.62); d.rotation.y=a; g.add(d);
    const fr=mesh(new THREE.BoxGeometry(2.3,0.35,0.35), M.gold); fr.position.set(Math.sin(a)*3.7,5.55,Math.cos(a)*3.7); fr.rotation.y=a; g.add(fr); }
  // little stair up to the door facing outward
  const st=mesh(boxUV(2.4,1.2,2.2,0.5), M.porcelain); st.position.set(0,0.6,4.9); g.add(st);
}
mondop(0,-36,Math.PI); mondop(0,36,0); mondop(-36,0,-Math.PI/2); mondop(36,0,Math.PI/2);

// Temple courtyard paving + low balustrade enclosure
{ const pv = mesh(boxUV(110,0.6,110,1), M.pavers, {cast:false}); pv.position.set(0,-0.3+0.05,0); temple.add(pv);
  const encl = mesh(sweep([[52,0],[52,1.2],[51.5,1.2],[51.5,0]], OUT), M.stucco); temple.add(encl);
  addRing(balMats, 52, 1.2, 2.4, 0.8, new THREE.Vector3()); }

// instanced decorative elements of the temple
{ temple.updateMatrixWorld(true);
  temple.add(instanced(finialGeo, M.porcelain, finialMats));
  const balGeo = mergeGeometries([new THREE.CylinderGeometry(0.16,0.2,0.5,6).translate(0,0.25,0), new THREE.SphereGeometry(0.2,8,6).scale(1,1.4,1).translate(0,0.65,0)].map(g=>{ g.deleteAttribute('uv'); return g.index?g.toNonIndexed():g; }));
  temple.add(instanced(balGeo, M.porcelain, balMats, {cast:false}));
  temple.add(instanced(boxUV(1,1,1,1), M.porcelain, stepMats));
  temple.add(instanced(new THREE.BoxGeometry(1,1,1), M.porcelain, stringerMats));
  // warm floodlight bulbs starting to switch on along the terraces
  temple.add(instanced(new THREE.SphereGeometry(0.22,8,6), M.bulb, lampDots.map(p=>M4(p.x,p.y,p.z)), {cast:false, recv:false}));
}

// ------------------------------------------------------------------ Thai roofs, halls, pavilions
function prismGeo(L,W,H){ const P=[],U=[]; const w=W/2, l=L/2; const sl=Math.hypot(w,H);
  const quad=(a,b,c,d,ua,ub,uc,ud)=>{ P.push(...a,...b,...c,...a,...c,...d); U.push(...ua,...ub,...uc,...ua,...uc,...ud); };
  quad([-w,0,-l],[-w,0,l],[0,H,l],[0,H,-l],[-l,0],[l,0],[l,sl],[-l,sl]);
  quad([w,0,l],[w,0,-l],[0,H,-l],[0,H,l],[-l,0],[l,0],[l,sl],[-l,sl]);
  const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); g.setAttribute('uv',new THREE.Float32BufferAttribute(U,2)); g.computeVertexNormals(); return g; }
function gableGeo(W,H){ const s=new THREE.Shape(); s.moveTo(-W/2,0); s.lineTo(W/2,0); s.lineTo(0,H); s.lineTo(-W/2,0); return new THREE.ShapeGeometry(s); }
function thaiRoof(L,W,H,roofMat){
  const g=new THREE.Group(); const tiers=[[0,L,W,H],[-0.24*H,L*0.13,W*1.02,H*0.98]];
  const top = mesh(prismGeo(L,W,H), roofMat); g.add(top);
  for(const sd of [-1,1]){ const gb=mesh(gableGeo(W*0.94,H*0.94), M.gable); gb.position.set(0,0.02,sd*(L/2-0.05)); g.add(gb);
    const lower=mesh(prismGeo(L*0.14,W*1.04,H*0.96), roofMat); lower.position.set(0,-0.22*H,sd*(L/2+L*0.05)); g.add(lower);
    const gb2=mesh(gableGeo(W*0.98,H*0.92), M.gable); gb2.position.set(0,-0.22*H+0.02,sd*(L/2+L*0.12-0.05)); g.add(gb2);
    for(const zz of [sd*L/2, sd*(L/2+L*0.12)]){ const yb = zz===sd*L/2?0:-0.22*H; const hh = zz===sd*L/2?H:H*0.96; const ww = zz===sd*L/2?W:W*1.04;
      for(const sx of [-1,1]){ const len=Math.hypot(ww/2,hh); const r=mesh(new THREE.BoxGeometry(0.18,len,0.16), M.gold); r.position.set(sx*ww/4,yb+hh/2,zz); r.rotation.z=sx*Math.atan2(ww/2,hh); g.add(r);
        const hang=mesh(new THREE.ConeGeometry(0.15,0.8,4), M.gold); hang.position.set(sx*ww/2,yb+0.2,zz); hang.rotation.z=sx*0.6; g.add(hang); }
      const chofa=mesh(new THREE.TorusGeometry(0.45,0.09,5,10,Math.PI*0.9), M.gold); chofa.position.set(0,yb+hh+0.2,zz); chofa.rotation.set(0,Math.PI/2,0.4*sd); g.add(chofa); } }
  for(const sx of [-1,1]){ const skirt=mesh(new THREE.PlaneGeometry(L*1.0, W*0.32), roofMat); skirt.position.set(sx*(W/2+W*0.13),-0.12*H,0); skirt.rotation.set(-Math.PI/2,0,0); skirt.rotateOnAxis(new THREE.Vector3(0,0,1),Math.PI/2); skirt.rotateOnAxis(new THREE.Vector3(1,0,0), -sx*0.42); g.add(skirt); }
  return g; }
function hall(x,z,rotY,L,W,wallH,roofMat){ const g=new THREE.Group(); g.position.set(x,TEMPLE.y,z); g.rotation.y=rotY; scene.add(g);
  const base=mesh(boxUV(W+3,1.2,L+3,1), M.stucco); base.position.y=0.6; g.add(base);
  const body=mesh(boxUV(W,wallH,L,1), M.stucco); body.position.y=1.2+wallH/2; g.add(body);
  for(let i=0;i<6;i++) for(const sx of [-1,1]){ const wdw=mesh(new THREE.BoxGeometry(0.2,2.4,1.4), M.niche); wdw.position.set(sx*W/2,1.2+wallH*0.45,-L/2+L*(i+0.5)/6); g.add(wdw); }
  const roof=thaiRoof(L*0.98, W*1.15, W*0.75, roofMat); roof.position.y=1.2+wallH; g.add(roof); return g; }
hall(-82, -232, 0, 34, 14, 7.5, M.roofO);         // ordination hall (ubosot)
hall(86, -250, 0, 30, 12, 6.5, M.roofG);           // viharn
function sala(x,y,z,L,W,colH,roofMat){ const g=new THREE.Group(); g.position.set(x,y,z); scene.add(g);
  const fl=mesh(boxUV(W+0.6,0.4,L+0.6,1), M.stucco); fl.position.y=0.2; g.add(fl);
  for(const sx of [-1,1]) for(let i=0;i<4;i++){ const c=mesh(new THREE.CylinderGeometry(0.2,0.24,colH,8), M.stucco); c.position.set(sx*W/2*0.86, 0.4+colH/2, -L/2*0.86+L*0.86*i/3); g.add(c); }
  const beam=mesh(new THREE.BoxGeometry(W*0.95,0.4,L*0.95), M.redPost); beam.position.y=0.4+colH; g.add(beam);
  const roof=thaiRoof(L*0.9,W*1.25,W*0.8,roofMat); roof.position.y=0.6+colH; g.add(roof); return g; }

// ------------------------------------------------------------------ banks, walls, river
const BANK_W = -116, BANK_E = 98, DECK_Y = 2.2;
// west bank ground + embankment + crenellated white wall
{ const gw = mesh(new THREE.PlaneGeometry(3000, 1500), M.ground, {cast:false}); gw.rotation.x=-Math.PI/2; gw.position.set(0, TEMPLE.y-0.02, BANK_W-750); scene.add(gw);
  const emb = mesh(boxUV(3000, 5, 4, 0.5), M.concrete); emb.position.set(0, TEMPLE.y-2.5, BANK_W-2); scene.add(emb);
  const prom = mesh(boxUV(420, 0.3, 9, 1), M.pavers, {cast:false}); prom.position.set(0, TEMPLE.y+0.15, BANK_W-4.5); scene.add(prom);
  const wall = mesh(boxUV(420, 1.4, 0.6, 1), M.stucco); wall.position.set(0, TEMPLE.y+0.7, BANK_W-9.5); scene.add(wall);
  const mer=[]; for(let x=-209;x<=209;x+=1.8) if(Math.abs(x)>7) mer.push(M4(x, TEMPLE.y+1.4, BANK_W-9.5));
  const merGeo = (()=>{ const s=new THREE.Shape(); s.moveTo(-0.45,0); s.lineTo(0.45,0); s.lineTo(0.45,0.5); s.quadraticCurveTo(0.2,0.6,0,1.0); s.quadraticCurveTo(-0.2,0.6,-0.45,0.5); s.lineTo(-0.45,0); const g=new THREE.ExtrudeGeometry(s,{depth:0.5,bevelEnabled:false}); g.translate(0,0,-0.25); return g; })();
  scene.add(instanced(merGeo, M.stucco, mer));
  // riverfront pavilions + a gate + the west pier
  sala(-24, TEMPLE.y+0.3, BANK_W-4.5, 12, 6, 3.4, M.roofO);
  sala(24, TEMPLE.y+0.3, BANK_W-4.5, 12, 6, 3.4, M.roofO);
  sala(-110, TEMPLE.y+0.3, BANK_W-4.5, 9, 5, 3.0, M.roofG);
  sala(110, TEMPLE.y+0.3, BANK_W-4.5, 9, 5, 3.0, M.roofG);
  const gate=thaiRoof(5,6,3.2,M.roofG); gate.position.set(0,TEMPLE.y+3.8,BANK_W-9.5); gate.rotation.y=Math.PI/2; scene.add(gate);
  for(const sx of [-1,1]){ const p=mesh(boxUV(1,3.8,1,1),M.stucco); p.position.set(sx*3,TEMPLE.y+1.9,BANK_W-9.5); scene.add(p); }
  const wp = mesh(boxUV(16,0.8,6,0.5), M.wood); wp.position.set(-40, 0.5, BANK_W+5); scene.add(wp);
  const wpr = thaiRoof(14,6.6,2.6,M.roofO); wpr.position.set(-40,3.6,BANK_W+5); wpr.rotation.y=Math.PI/2; scene.add(wpr);
  for(const sx of [-6,6]) for(const sz of [-2.6,2.6]){ const c=mesh(new THREE.CylinderGeometry(0.12,0.12,2.8,6), M.rail); c.position.set(-40+sx,2.2,BANK_W+5+sz); scene.add(c); }
}
// east bank (Tha Tien): ground, embankment, pier deck, railing, lamps, pontoon
const lampPositions = [];
{ const ge = mesh(new THREE.PlaneGeometry(3000, 1200), M.ground, {cast:false}); ge.rotation.x=-Math.PI/2; ge.position.set(0, DECK_Y-0.05, BANK_E+600); scene.add(ge);
  const emb = mesh(boxUV(3000, 5, 4, 0.5), M.concrete); emb.position.set(0, DECK_Y-2.6, BANK_E+2); scene.add(emb);
  const deck = mesh(boxUV(150, 0.5, 24, 1), M.wood); deck.position.set(0, DECK_Y-0.25, BANK_E+12); scene.add(deck);
  const posts=[], rails=[];
  for(let x=-74;x<=74;x+=2){ if(Math.abs(x)<2.5) continue; posts.push(M4(x, DECK_Y+0.55, BANK_E+0.3)); }
  for(const [x0,x1] of [[-75,-2.5],[2.5,75]]) for(const h of [0.45,0.8,1.1]) rails.push(M4((x0+x1)/2, DECK_Y+h, BANK_E+0.3, 0,0,0, x1-x0, h>1?0.09:0.05, h>1?0.12:0.05));
  scene.add(instanced(new THREE.BoxGeometry(0.09,1.1,0.09), M.rail, posts));
  scene.add(instanced(new THREE.BoxGeometry(1,1,1), M.rail, rails));
  const poles=[], heads=[];
  for(let x=-66;x<=66;x+=12){ poles.push(M4(x, DECK_Y+2.1, BANK_E+0.9)); heads.push(M4(x, DECK_Y+4.25, BANK_E+0.9)); lampPositions.push(new THREE.Vector3(x,DECK_Y+4.25,BANK_E+0.9)); }
  scene.add(instanced(new THREE.CylinderGeometry(0.07,0.11,4.2,8), M.bronze, poles));
  scene.add(instanced(new THREE.SphereGeometry(0.24,12,8), M.lampOn, heads, {cast:false, recv:false}));
  // gangway + pontoon (walkable)
  const gw = mesh(boxUV(3.2, 0.25, 9.4, 1), M.wood); gw.position.set(0, (DECK_Y+1.0)/2-0.12, BANK_E-4.5); gw.rotation.x = Math.atan2(DECK_Y-1.0, 9.4); scene.add(gw);
  const pont = mesh(boxUV(20, 1.2, 9, 1), M.concrete); pont.position.set(0, 0.4, BANK_E-13.5); scene.add(pont);
  const pdeck = mesh(boxUV(19.6, 0.1, 8.6, 1), M.wood); pdeck.position.set(0, 1.03, BANK_E-13.5); scene.add(pdeck);
  const pr=[]; for(let x=-9.6;x<=9.6;x+=1.6) pr.push(M4(x,1.6,BANK_E-17.8)); scene.add(instanced(new THREE.BoxGeometry(0.08,1.1,0.08), M.rail, pr));
  const ptop = mesh(new THREE.BoxGeometry(19.6,0.06,0.1), M.rail); ptop.position.set(0,2.12,BANK_E-17.8); scene.add(ptop);
  const shelter = mesh(new THREE.BoxGeometry(20.5,0.15,8), new THREE.MeshStandardMaterial({color:0x2f5d8a, roughness:0.5, metalness:0.3})); shelter.position.set(0,4.1,BANK_E-13.5); scene.add(shelter);
  for(const sx of [-9,9]) for(const sz of [-3.5,3.5]){ const c=mesh(new THREE.CylinderGeometry(0.1,0.1,3.1,8), M.rail); c.position.set(sx,2.6,BANK_E-13.5+sz); scene.add(c); }
  // sign "ท่าเตียน Tha Tien"
  const [sc,sg]=mkCanvas(512,128); sg.fillStyle='#1d4f7a'; sg.fillRect(0,0,512,128); sg.fillStyle='#fff'; sg.font='bold 54px sans-serif'; sg.textAlign='center'; sg.fillText('ท่าเตียน  Tha Tien',256,84);
  const sign = mesh(new THREE.PlaneGeometry(6,1.5), new THREE.MeshStandardMaterial({map:tex(sc), roughness:0.6, emissive:0x223344, emissiveIntensity:0.2}), {cast:false}); sign.position.set(0,4.95,BANK_E-17.4); sign.rotation.y=Math.PI; scene.add(sign);
  const sb = mesh(new THREE.BoxGeometry(6.2,1.6,0.1), M.rail); sb.position.set(0,4.95,BANK_E-17.33); scene.add(sb);
  // pavilion on the deck + benches
  sala(-28, DECK_Y, BANK_E+12, 10, 6, 3.2, M.roofO);
  const benches=[]; for(const x of [-52,-40,14,26,38,50]) benches.push(M4(x,DECK_Y+0.25,BANK_E+3));
  scene.add(instanced(boxUV(2.4,0.5,0.7,1), M.wood, benches));
  // old shophouses behind the pier
  const facades=[[[200,170,120],'#4c6a5e'],[[214,196,160],'#7a3b2a'],[[180,190,170],'#3b4f6b'],[[226,200,150],'#6b4a2a']].map(([w,s])=>new THREE.MeshStandardMaterial({map:tex(makeShophouse(w,s)), roughness:0.85}));
  for(let i=0;i<30;i++){ const x=-72+i*4.8; const h=R(8,11); const b=mesh(new THREE.BoxGeometry(4.6,h,10), facades[i%4]); b.position.set(x,DECK_Y+h/2,BANK_E+30); scene.add(b);
    const rf=mesh(new THREE.BoxGeometry(4.8,0.4,10.6), M.concrete); rf.position.set(x,DECK_Y+h+0.2,BANK_E+30); scene.add(rf); }
}

// ------------------------------------------------------------------ vegetation
function canopyGeo(seed){ const r=mulberry32(seed); const parts=[];
  for(let i=0;i<8;i++){ const g=mergeVerts(new THREE.IcosahedronGeometry(0.5+r()*0.35, 3)); g.translate((r()-0.5)*1.2, 0.2+r()*0.6, (r()-0.5)*1.2); parts.push(g); }
  const g=mergeGeometries(parts); const p=g.attributes.position; const col=[];
  for(let i=0;i<p.count;i++){ const y=p.getY(i); const n=noise(p.getX(i)*3+7,p.getZ(i)*3+y*2,16,2); const lf=0.92+0.16*noise(p.getX(i)*19+3,p.getZ(i)*19+y*17,16,2); p.setXYZ(i,p.getX(i)*(0.9+0.25*n)*lf,y*(0.9+0.2*n)*lf,p.getZ(i)*(0.9+0.25*n)*lf);
    const sh=0.55+0.45*Math.min(1,Math.max(0,y)); const hue=0.5+0.5*r(); col.push((0.10+0.06*hue)*sh,(0.20+0.08*hue)*sh,(0.06+0.03*hue)*sh); }
  g.setAttribute('color',new THREE.Float32BufferAttribute(col,3)); g.computeVertexNormals(); return g; }
const canopyGeos=[canopyGeo(1),canopyGeo(2),canopyGeo(3)];
function palmCrownGeo(){ const parts=[]; const n=14; for(let i=0;i<n;i++){ const g=new THREE.PlaneGeometry(1.1,4.2,1,8); g.translate(0,2.1,0); const p=g.attributes.position;
    for(let j=0;j<p.count;j++){ const y=p.getY(j); const t=y/4.2; p.setXYZ(j,p.getX(j)*(1-t*0.6), y*0.82, -Math.pow(t,1.8)*2.2 ); }
    g.rotateX(-Math.PI/2 + 0.35 + (i%3)*0.2); g.rotateY(i/n*Math.PI*2 + (i%2)*0.2); parts.push(g); }
  const g=mergeGeometries(parts); g.computeVertexNormals(); return g; }
const treeMats=[[],[],[]], trunkMats=[], palmMats=[], palmTrunk=[];
function okTree(x,z){ const tx=x-TEMPLE.x, tz=z-TEMPLE.z; if(Math.abs(tx)<58 && Math.abs(tz)<58) return false;
  if(Math.abs(x+82)<16 && Math.abs(z+232)<24) return false; if(Math.abs(x-86)<14 && Math.abs(z+250)<22) return false; return true; }
for(let i=0;i<420;i++){ const x=R(-420,420), z=R(BANK_W-16, BANK_W-480); if(!okTree(x,z)) continue; const s=R(4.5,10)*(1+Math.max(0,(BANK_W-60-z))/500);
  treeMats[i%3].push(M4(x,TEMPLE.y+s*0.55,z, 0,R(0,6),0, s,s*R(0.75,1.0),s)); trunkMats.push(M4(x,TEMPLE.y+s*0.3,z,0,0,0,s*0.12,s*0.6,s*0.12)); }
for(let i=0;i<70;i++){ const x=R(-160,160), z=R(BANK_W-12, BANK_W-110); if(!okTree(x,z)) continue; const h=R(9,15); palmMats.push(M4(x+0.6,TEMPLE.y+h,z,0,R(0,6),0,1,1,1)); palmTrunk.push(M4(x,TEMPLE.y+h/2,z,0,0,0.04,1,h,1)); }
for(const x of [-70,-56,-44,-14,12,40,58,70]){ const h=R(9,12); palmMats.push(M4(x+0.5,DECK_Y+h,BANK_E+21,0,R(0,6),0,1,1,1)); palmTrunk.push(M4(x,DECK_Y+h/2,BANK_E+21,0,0,0.05,1,h,1)); }
for(let i=0;i<40;i++){ const x=R(-300,300), z=R(BANK_E+40,BANK_E+160); const s=R(6,11); treeMats[i%3].push(M4(x,DECK_Y+s*0.6,z,0,R(0,6),0,s,s*0.85,s)); }
canopyGeos.forEach((g,i)=>scene.add(instanced(g, M.foliage, treeMats[i])));
scene.add(instanced(new THREE.CylinderGeometry(0.5,0.8,1,6), M.trunk, trunkMats));
scene.add(instanced(palmCrownGeo(), M.leaf, palmMats, {cast:false}));
scene.add(instanced(new THREE.CylinderGeometry(0.16,0.25,1,7), M.trunk, palmTrunk));

// distant Thonburi / Bangkok skyline
{ const mats=[], cols=[]; for(let i=0;i<900;i++){ const far = rand(); const z = BANK_W - 260 - far*1600; const x=R(-1800,1800); if(Math.abs(x)<120 && z>-700) continue;
    if(Math.abs(x) < 0.5*Math.abs(z)) continue; const tall = rand()<0.05 && Math.abs(x)>0.6*Math.abs(z); const h = tall ? R(50,140) : R(5,16); const w=R(12,40), d=R(12,40);
    mats.push(M4(x, TEMPLE.y+h/2, z, 0, R(-0.2,0.2), 0, w, h, d)); const c=new THREE.Color().setHSL(R(0.05,0.12), R(0.05,0.2), R(0.55,0.8)); cols.push(c); }
  for(let i=0;i<260;i++){ const x=R(-1500,1500), z=BANK_E+200+R(0,1200); const h=rand()<0.08?R(50,140):R(8,26); mats.push(M4(x,DECK_Y+h/2,z,0,0,0,R(15,40),h,R(15,40))); cols.push(new THREE.Color().setHSL(0.08,0.1,R(0.5,0.75))); }
  const cityMesh = instanced(new THREE.BoxGeometry(1,1,1), M.city, mats, {cast:false, colors:cols}); scene.add(cityMesh); }

// ------------------------------------------------------------------ water
const water = new Water(new THREE.PlaneGeometry(5000, BANK_E-BANK_W+4), {
  textureWidth: LOW?256:(CAPTURE?1024:512), textureHeight: LOW?256:(CAPTURE?1024:512), waterNormals, sunDirection: sunDir.clone(), sunColor: 0xffc58c,
  waterColor: 0x2f2b1d, distortionScale: 1.3, fog: true });
water.rotation.x = -Math.PI/2; water.position.set(0, 0, (BANK_E+BANK_W)/2); water.material.uniforms.size.value = 8.0; scene.add(water);

// ------------------------------------------------------------------ boats
function hullGeo(L,W,H,bowRise){ const g=new THREE.BoxGeometry(1,1,1,28,3,4); const p=g.attributes.position;
  for(let i=0;i<p.count;i++){ let x=p.getX(i), y=p.getY(i), z=p.getZ(i); const t=x+0.5;
    let w = t<0.08 ? 0.82+t*2.2 : (t>0.72 ? Math.max(0.03,Math.pow((1-t)/0.28,0.8)) : 1);
    if(y<0) z*= 0.35+0.65*(y+0.5)*2;
    let Y=y*H + (t>0.62?Math.pow((t-0.62)/0.38,2.4)*bowRise:0) + (t<0.1?(0.1-t)*1.5:0);
    p.setXYZ(i,x*L,Y,z*W*w); }
  g.computeVertexNormals(); return g; }
const boats=[];
function makeLongtail(color, trim){
  const g=new THREE.Group(); const hullMat=new THREE.MeshPhysicalMaterial({color, roughness:0.35, clearcoat:0.5});
  g.add(mesh(hullGeo(11,1.7,0.9,1.3), hullMat));
  const stripe=mesh(new THREE.BoxGeometry(8,0.08,1.72), new THREE.MeshStandardMaterial({color:trim, roughness:0.5})); stripe.position.set(-0.6,0.36,0); g.add(stripe);
  const canopy=mesh(new THREE.BoxGeometry(6,0.07,1.9), new THREE.MeshStandardMaterial({color:pick([0x24527f,0xb23a2a,0x2f6b4c,0xd9c7a0]), roughness:0.7})); canopy.position.set(-0.8,1.75,0); g.add(canopy);
  for(const sx of [-3.6,2]) for(const sz of [-0.75,0.75]){ const c=mesh(new THREE.CylinderGeometry(0.04,0.04,1.4,5), M.rail); c.position.set(sx,1.05,sz); g.add(c); }
  const eng=mesh(new THREE.BoxGeometry(0.8,0.6,0.6), new THREE.MeshStandardMaterial({color:0x777777, metalness:0.8, roughness:0.35})); eng.position.set(-5.4,0.9,0); g.add(eng);
  const pole=mesh(new THREE.CylinderGeometry(0.05,0.05,4.2,6), M.bronze); pole.position.set(-7.2,0.35,0); pole.rotation.z=Math.PI/2-0.22; g.add(pole);
  for(let i=0;i<5;i++){ const c=mesh(new THREE.CapsuleGeometry(0.2,0.45,3,6), new THREE.MeshStandardMaterial({color:pick([0xf2f2f2,0xd94848,0x3970c4,0xf0c040,0x2e2e2e]), roughness:0.8})); c.position.set(-2.8+i*1.15,0.85,(i%2?0.35:-0.35)); g.add(c);
    const hd=mesh(new THREE.SphereGeometry(0.13,8,6), new THREE.MeshStandardMaterial({color:0x6b4a35, roughness:0.7})); hd.position.set(-2.8+i*1.15,1.3,(i%2?0.35:-0.35)); g.add(hd); }
  const garland=mesh(new THREE.TorusGeometry(0.22,0.06,5,10), new THREE.MeshStandardMaterial({color:0xff6fa0, roughness:0.7})); garland.position.set(5.2,1.25,0); garland.rotation.y=Math.PI/2; g.add(garland);
  return g; }
function makeFerry(){ const g=new THREE.Group(); const hm=new THREE.MeshPhysicalMaterial({color:0xf2efe6, roughness:0.4, clearcoat:0.4});
  g.add(mesh(hullGeo(15,3.6,1.2,0.6), hm)); const band=mesh(new THREE.BoxGeometry(13,0.25,3.65), new THREE.MeshStandardMaterial({color:0x1f5fa0,roughness:0.5})); band.position.set(-0.3,0.35,0); g.add(band);
  const roof=mesh(new THREE.BoxGeometry(11,0.15,3.8), new THREE.MeshStandardMaterial({color:0x1f5fa0,roughness:0.5})); roof.position.set(-0.4,2.7,0); g.add(roof);
  for(let i=0;i<6;i++) for(const sz of [-1.6,1.6]){ const c=mesh(new THREE.CylinderGeometry(0.05,0.05,2.1,5), M.rail); c.position.set(-5.4+i*2,1.65,sz); g.add(c); }
  for(let i=0;i<10;i++){ const c=mesh(new THREE.CapsuleGeometry(0.21,0.5,3,6), new THREE.MeshStandardMaterial({color:pick([0xf2f2f2,0xd94848,0x3970c4,0xf0c040,0x2e2e2e,0x8a5a9a]), roughness:0.8})); c.position.set(-4.8+(i%5)*2.2,1.15,i<5?-0.9:0.9); g.add(c);
    const hd=mesh(new THREE.SphereGeometry(0.14,8,6), new THREE.MeshStandardMaterial({color:0x6b4a35})); hd.position.set(-4.8+(i%5)*2.2,1.62,i<5?-0.9:0.9); g.add(hd); }
  return g; }
const wakeMat = new THREE.MeshBasicMaterial({ map: foamTex, transparent: true, depthWrite: false, opacity: 0.55, fog: true });
function addBoat(obj, cfg){ scene.add(obj); const wake=new THREE.Mesh(new THREE.PlaneGeometry(1,1), wakeMat); wake.rotation.x=-Math.PI/2; scene.add(wake); boats.push({obj, wake, ...cfg}); }
const LT_COL=[[0xc23a2a,0xf2d36b],[0x2a6fb0,0xffffff],[0x2f8a5a,0xf2d36b],[0xe0b23a,0x3a2a1a],[0x7a2f8a,0xffffff],[0xd8d2c4,0xc23a2a]];
[[ -227, 30, 6],[60,-30,-11],[-120,-70,12],[150, 40,-8],[-200,70,10],[20,-95,-13]].forEach(([x,z,v],i)=>addBoat(makeLongtail(...LT_COL[i]), {type:'lt', x0:x, z, v, ph:i*1.7}));
addBoat(makeFerry(), {type:'ferry', x0:-20, ph:0.3});
// a moored long-tail at the Tha Tien pontoon (good foreground for the water shots)
addBoat(makeLongtail(0xc0392b,0xf6e27a), {type:'moor', x0:16, z:BANK_E-21.5, ph:2.2});

function updateBoats(t){
  for(const b of boats){ let x, z, heading, speed;
    if(b.type==='lt'){ x = ((b.x0 + b.v*t + 400) % 800 + 800) % 800 - 400; z=b.z; heading = b.v>0?0:Math.PI; speed=Math.abs(b.v); }
    else if(b.type==='ferry'){ const T=70, u=((t+b.ph*T)%T)/T; const z0=BANK_E-24, z1=BANK_W+12; let s, dir;
      if(u<0.4){ s=u/0.4; dir=1; } else if(u<0.5){ s=1; dir=0; } else if(u<0.9){ s=1-(u-0.5)/0.4; dir=-1; } else { s=0; dir=0; }
      const e = s*s*(3-2*s); z = z0 + (z1-z0)*e; x = b.x0 + Math.sin(e*Math.PI)*10; heading = Math.PI/2; speed = dir===0?0:6*Math.sin(Math.PI*s)+0.5; if(dir<0) heading=-Math.PI/2; }
    else { x=b.x0; z=b.z; heading=Math.PI; speed=0; }
    const bob=Math.sin(t*1.6+b.ph)*0.07 + Math.sin(t*2.7+b.ph*2)*0.03;
    b.obj.position.set(x, 0.12+bob, z); b.obj.rotation.set(Math.sin(t*1.3+b.ph)*0.025, heading, Math.sin(t*1.1+b.ph)*0.035, 'YXZ');
    const len = 6+speed*2.2; b.wake.visible = speed>0.6; b.wake.scale.set(3+speed*0.9, len, 1);
    const back = new THREE.Vector3(-1,0,0).applyAxisAngle(new THREE.Vector3(0,1,0), heading);
    b.wake.position.set(x+back.x*(len/2+3), 0.06, z+back.z*(len/2+3)); b.wake.rotation.set(-Math.PI/2, 0, heading - Math.PI/2); wakeMat.opacity=0.5; }
}

// ------------------------------------------------------------------ sky, lights, environment
const sky = new Sky(); sky.scale.setScalar(6000); scene.add(sky);
const su = sky.material.uniforms;
su.turbidity.value = 5.5; su.rayleigh.value = 3.4; su.mieCoefficient.value = 0.0035; su.mieDirectionalG.value = 0.82;
su.sunPosition.value.copy(sunDir); su.cloudCoverage.value = 0.32; su.cloudDensity.value = 0.45; su.cloudElevation.value = 0.55; su.cloudScale.value = 0.00025;

const sun = new THREE.DirectionalLight(0xffc488, 3.4);
sun.position.copy(TEMPLE).addScaledVector(sunDir, 600); sun.target.position.set(0, 0, -40); scene.add(sun, sun.target);
sun.castShadow = true; sun.shadow.mapSize.set(LOW?2048:4096, LOW?2048:4096);
Object.assign(sun.shadow.camera, { left:-190, right:190, top:70, bottom:-70, near:100, far:1200 }); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.06;
sun.shadow.camera.updateProjectionMatrix();
const hemi = new THREE.HemisphereLight(0xa8b6d0, 0x6a5440, 0.75); scene.add(hemi);
const fill = new THREE.DirectionalLight(0xd8c8d8, 0.6); fill.position.set(60, 80, 400); scene.add(fill);   // cool sky fill from the east
const bounce = new THREE.DirectionalLight(0xffa868, 0.45); bounce.position.set(-30, -20, 300); scene.add(bounce); // warm light bounced off the river

const pmrem = new THREE.PMREMGenerator(renderer);
{ const env = new THREE.Scene(); const s2 = new Sky(); s2.scale.setScalar(900); Object.keys(su).forEach(k=>{ if(s2.material.uniforms[k]) s2.material.uniforms[k].value = su[k].value; }); s2.material.uniforms.showSunDisc.value = 0; env.add(s2);
  const gnd = new THREE.Mesh(new THREE.CircleGeometry(800, 32), new THREE.MeshBasicMaterial({ color: 0x4a3e30 })); gnd.rotation.x=-Math.PI/2; gnd.position.y=-5; env.add(gnd);
  scene.environment = pmrem.fromScene(env, 0.02, 1, 2000).texture; scene.environmentIntensity = 0.9; }

// ------------------------------------------------------------------ post-processing
class AutoExposurePass extends Pass {
  constructor(){ super(); this.needsSwap=false; this.W=64; this.H=36; this.rt=new THREE.WebGLRenderTarget(this.W,this.H,{type:THREE.FloatType});
    this.buf=new Float32Array(this.W*this.H*4); this.exposure=1.0; this.key=0.20; this.speed=1.6; this.snap=true; this.every=CAPTURE?1:4; this.frame=0; this.dt=1/60;
    this.quad=new FullScreenQuad(new THREE.ShaderMaterial({ uniforms:{ tDiffuse:{value:null} }, vertexShader:'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }',
      fragmentShader:'uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ vec3 c=vec3(0.); for(int i=0;i<4;i++) for(int j=0;j<4;j++){ c+=texture2D(tDiffuse, vUv+(vec2(float(i),float(j))-1.5)/vec2(256.,144.)).rgb; } c/=16.; float l=dot(c,vec3(.2126,.7152,.0722)); gl_FragColor=vec4(log(clamp(l,1e-4,8.0)),0.,0.,1.); }' })); }
  render(renderer, writeBuffer, readBuffer){
    if(this.frame++ % this.every === 0){ this.quad.material.uniforms.tDiffuse.value=readBuffer.texture; renderer.setRenderTarget(this.rt); this.quad.render(renderer);
      renderer.readRenderTargetPixels(this.rt,0,0,this.W,this.H,this.buf); let s=0, ws=0;
      for(let y=0;y<this.H;y++) for(let x=0;x<this.W;x++){ const u=x/(this.W-1)-0.5, v=y/(this.H-1)-0.5; const w=Math.exp(-(u*u+v*v)*5); s+=this.buf[(y*this.W+x)*4]*w; ws+=w; }
      const L=Math.exp(s/ws); const target=THREE.MathUtils.clamp(this.key/L, 0.35, CAPTURE?1.9:2.4);
      this.exposure = this.snap ? target : this.exposure + (target-this.exposure)*(1-Math.exp(-this.dt*this.speed*this.every)); }
    renderer.toneMappingExposure = this.exposure; if(bloom) bloom.threshold = (CAPTURE?3.0:2.4)/this.exposure; }
}
const FilmShader = { uniforms: { tDiffuse:{value:null}, time:{value:0}, res:{value:new THREE.Vector2(1920,1080)}, grain:{value:0.045}, vignette:{value:0.32}, ca:{value:0.0035}, distort:{value:0.06} },
  vertexShader:'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
  fragmentShader: 'uniform sampler2D tDiffuse; uniform float time, grain, vignette, ca, distort; uniform vec2 res; varying vec2 vUv;\n'+
  'float hash(vec3 p){ p=fract(p*0.3183099+.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }\n'+
  'void main(){ vec2 c=vUv-0.5; float r2=dot(c*vec2(res.x/res.y,1.),c*vec2(res.x/res.y,1.))*0.35; vec2 uv=0.5+c*(1.0+distort*r2)/(1.0+distort*0.3);\n'+
  ' vec3 col; col.r=texture2D(tDiffuse, 0.5+(uv-0.5)*(1.0+ca*r2*4.)).r; col.g=texture2D(tDiffuse, uv).g; col.b=texture2D(tDiffuse, 0.5+(uv-0.5)*(1.0-ca*r2*4.)).b;\n'+
  ' float vig=smoothstep(1.05,0.25,length(c*vec2(1.0,0.85))*1.25); col*=mix(1.0,vig,vignette);\n'+
  ' float n=hash(vec3(gl_FragCoord.xy, floor(time*30.0)))-0.5; float lum=dot(col,vec3(.299,.587,.114)); col+=n*grain*(0.6+0.8*(1.0-lum))*0.9;\n'+
  ' gl_FragColor=vec4(col,1.); }' };
let composer, bloom, aePass, film;
function setupComposer(w,h){
  const rt = new THREE.WebGLRenderTarget(w,h,{ type: THREE.HalfFloatType, samples: LOW?0:4 });
  composer = new EffectComposer(renderer, rt); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w,h);
  composer.addPass(new RenderPass(scene, camera));
  aePass = new AutoExposurePass(); composer.addPass(aePass);
  bloom = new UnrealBloomPass(new THREE.Vector2(w,h), CAPTURE?0.16:0.26, 0.3, 2.5); composer.addPass(bloom);
  composer.addPass(new OutputPass());
  film = new ShaderPass(FilmShader); film.uniforms.res.value.set(w*renderer.getPixelRatio(),h*renderer.getPixelRatio()); composer.addPass(film); }

// ------------------------------------------------------------------ camera rig: walk / fly / tour
const rig = { pos: new THREE.Vector3(-30, DECK_Y+1.65, BANK_E+6), yaw: 0.25, pitch: 0.07, vel: new THREE.Vector3(), bob: 0, mode: CAPTURE?'script':(isTouch?'tour':'walk'), fly:false };
const EYE = 1.65;
function groundAt(x,z){
  if (z>=BANK_E-0.2 && z<=BANK_E+24 && Math.abs(x)<=75) return DECK_Y;
  if (Math.abs(x)<=1.5 && z<BANK_E && z>=BANK_E-9.2) return 1.0 + (DECK_Y-1.0)*((z-(BANK_E-9.2))/9.2);
  if (Math.abs(x)<=9.7 && z<BANK_E-9 && z>=BANK_E-17.7) return 1.08;
  if (z<=BANK_W-1 && z>=BANK_W-9 && Math.abs(x)<=205) return TEMPLE.y+0.3;
  if (z<BANK_W-10 && z>BANK_W-260 && Math.abs(x)<300){ const tx=x-TEMPLE.x, tz=z-TEMPLE.z; if(Math.max(Math.abs(tx),Math.abs(tz))<27.5) return null; return TEMPLE.y; }
  return null; }
const keys = {};
addEventListener('keydown', e=>{ keys[e.code]=true; if(e.code==='KeyF'){ rig.fly=!rig.fly; toast(rig.fly?'Fly mode':'Walk mode'); } if(e.code==='KeyT'){ setMode(rig.mode==='tour'?'walk':'tour'); } if(e.code==='KeyH'){ document.getElementById('help').classList.toggle('hidden'); } });
addEventListener('keyup', e=>{ keys[e.code]=false; });
canvasEl.addEventListener('click', ()=>{ if(!isTouch && !CAPTURE){ if(rig.mode==='tour') setMode('walk'); canvasEl.requestPointerLock?.(); } });
document.addEventListener('mousemove', e=>{ if(document.pointerLockElement===canvasEl){ rig.yaw-=e.movementX*0.0022; rig.pitch=THREE.MathUtils.clamp(rig.pitch-e.movementY*0.0022,-1.3,1.3); } });
// touch: left half = joystick, right half = look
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
function applyRig(cam, pos, yaw, pitch, bob, bobAmp){
  cam.position.copy(pos); const by = Math.abs(Math.sin(bob))*0.05*bobAmp - 0.025*bobAmp, bx = Math.sin(bob)*0.025*bobAmp;
  cam.position.y += by; cam.position.x += Math.cos(yaw)*bx; cam.position.z += -Math.sin(yaw)*bx;
  cam.rotation.set(pitch + Math.sin(bob*2)*0.004*bobAmp, yaw, Math.sin(bob)*0.006*bobAmp); }
function lookYawPitch(from, to){ const d=to.clone().sub(from); return [Math.atan2(-d.x,-d.z), Math.atan2(d.y, Math.hypot(d.x,d.z))]; }

// auto tour: smooth spline through viewpoints (pier -> boat-level -> across river -> temple base -> back)
const TP = new THREE.Vector3(0, TEMPLE.y+34, TEMPLE.z);
const tourPts = [
  [[-62,DECK_Y+EYE,BANK_E+9],[14,26,TEMPLE.z]], [[-60.5,DECK_Y+EYE,BANK_E+3],[13,27,TEMPLE.z]], [[-60,5.2,BANK_E-5],[12,28,TEMPLE.z]],
  [[-62,3.4,50],[10,29,TEMPLE.z]], [[-65,3.0,8],[8,30,TEMPLE.z]], [[-60,3.6,-40],[5,32,TEMPLE.z]], [[-45,6,-95],[0,36,TEMPLE.z]],
  [[-48,TEMPLE.y+EYE,-140],[0,40,TEMPLE.z]], [[-70,TEMPLE.y+14,-150],[0,40,TEMPLE.z]], [[-120,30,-60],[0,32,TEMPLE.z]], [[-100,10,60],[0,28,TEMPLE.z]], [[-70,DECK_Y+EYE,BANK_E+12],[14,26,TEMPLE.z]] ];
const tourPos = new THREE.CatmullRomCurve3(tourPts.map(p=>new THREE.Vector3(...p[0])), true, 'centripetal');
const tourLook = new THREE.CatmullRomCurve3(tourPts.map(p=>new THREE.Vector3(p[1][0], p[1][1]+TEMPLE.y, p[1][2])), true, 'centripetal');
const TOUR_T = 110; let tourTime = 0;
function setMode(m){ rig.mode=m; if(m!=='tour'){ camera.fov=72; camera.updateProjectionMatrix(); } document.body.dataset.mode=m; if(m==='walk'){ const g=groundAt(rig.pos.x,rig.pos.z); if(g===null && !rig.fly){ rig.fly=true; toast('Fly mode (F to toggle) – tour left you above the river'); } } else { document.exitPointerLock?.(); } updateButtons(); }
function stepTour(dt){ if(camera.fov!==50){ camera.fov=50; camera.updateProjectionMatrix(); } tourTime=(tourTime+dt)%TOUR_T; const u=tourTime/TOUR_T; rig.pos.copy(tourPos.getPointAt(u)); const [y,p]=lookYawPitch(rig.pos, tourLook.getPointAt(u)); rig.yaw=y; rig.pitch=p; rig.bobAmp=0; }

// scripted flythrough for the video (deterministic): pier -> glide out low over the river past a long-tail -> slow push-in, 3 s hold.
// The camera stays well left (-X) of the temple so the low sun (18 deg south of west) sits at/just past the left frame edge.
const WALK_T = 19;
const WALK_KEYS = [ // t, position, look target, vertical fov
  [0,   [-62, DECK_Y+EYE, BANK_E+9],   [10, 27, TEMPLE.z], 46],
  [3,   [-60.5, DECK_Y+EYE+0.05, BANK_E+3.2], [9, 28, TEMPLE.z], 41],
  [5,   [-60, 5.2, BANK_E-5],          [8, 29, TEMPLE.z], 39],
  [8,   [-62, 3.4, 50],                [7, 30, TEMPLE.z], 37],
  [11,  [-65, 3.0, 8],                 [6, 31, TEMPLE.z], 36.5],
  [14,  [-62, 3.4, -30],               [5, 32, TEMPLE.z], 37.5],
  [16,  [-57, 3.8, -50],               [5, 32, TEMPLE.z], 38.5],
  [19,  [-55.5, 3.9, -55],             [5, 32, TEMPLE.z], 38.5] ];
const walkPosCurve = new THREE.CatmullRomCurve3(WALK_KEYS.map(k=>new THREE.Vector3(...k[1])), false, 'centripetal');
const walkLookCurve = new THREE.CatmullRomCurve3(WALK_KEYS.map(k=>new THREE.Vector3(k[2][0], k[2][1]+TEMPLE.y, k[2][2])), false, 'centripetal');
function walkPath(t){ t = THREE.MathUtils.clamp(t, 0, WALK_T); let i=0; while(i<WALK_KEYS.length-2 && t>WALK_KEYS[i+1][0]) i++;
  const a=WALK_KEYS[i], b=WALK_KEYS[i+1]; let f=(t-a[0])/(b[0]-a[0]); if(i===WALK_KEYS.length-2) f = 1-Math.pow(1-f,3); // ease into the end hold
  const u=(i+f)/(WALK_KEYS.length-1); const pos=walkPosCurve.getPoint(u), look=walkLookCurve.getPoint(u);
  const fov=a[3]+(b[3]-a[3])*f; const [yaw,pitch]=lookYawPitch(pos,look);
  const onPier = 1 - THREE.MathUtils.smoothstep(t, 3.2, 4.6);
  return { pos, yaw, pitch, fov, bob: t*2.6*2.1, bobAmp: onPier*0.8 }; }

// ------------------------------------------------------------------ resize, UI, loop
let W=innerWidth, H=innerHeight;
function resize(w=innerWidth,h=innerHeight){ W=w; H=h; renderer.setSize(w,h,!CAPTURE); camera.aspect=w/h; camera.updateProjectionMatrix(); if(composer){ composer.setSize(w,h); bloom.resolution.set(w,h); film.uniforms.res.value.set(w*renderer.getPixelRatio(),h*renderer.getPixelRatio()); } }
function toast(msg){ const t=document.getElementById('toast'); if(!t) return; t.textContent=msg; t.classList.add('show'); clearTimeout(toast._t); toast._t=setTimeout(()=>t.classList.remove('show'),1800); }
function updateButtons(){ const b=document.getElementById('btnTour'); if(b) b.textContent = rig.mode==='tour' ? '■ Stop tour' : '▶ Auto tour'; }
if(!CAPTURE){ addEventListener('resize', ()=>resize());
  document.getElementById('btnTour')?.addEventListener('click', e=>{ e.stopPropagation(); setMode(rig.mode==='tour'?'walk':'tour'); });
  document.getElementById('btnFly')?.addEventListener('click', e=>{ e.stopPropagation(); rig.fly=!rig.fly; toast(rig.fly?'Fly mode':'Walk mode'); });
  document.getElementById('btnHelp')?.addEventListener('click', e=>{ e.stopPropagation(); document.getElementById('help').classList.toggle('hidden'); }); }

let simTime = 0;
function updateWorld(t){ water.material.uniforms.time.value = t*0.55; updateBoats(t); su.time.value = t; film.uniforms.time.value = t; }
resize(CAPTURE ? +(Q.get('w')||1920) : innerWidth, CAPTURE ? +(Q.get('h')||1080) : innerHeight);
setupComposer(W,H);
renderer.shadowMap.needsUpdate = true;
const clock = new THREE.Timer(); let fpsAcc=0, fpsN=0;
function frame(){
  clock.update(); const dt = Math.min(clock.getDelta(), 0.1); simTime += dt; aePass.snap=false; aePass.dt=dt;
  if(rig.mode==='tour') stepTour(dt); else stepWalk(dt);
  applyRig(camera, rig.pos, rig.yaw, rig.pitch, rig.bob, rig.bobAmp||0);
  updateWorld(simTime); composer.render(dt);
  fpsAcc+=dt; fpsN++; if(fpsAcc>1){ const el=document.getElementById('fps'); if(el) el.textContent=Math.round(fpsN/fpsAcc)+' fps · '+QUALITY; fpsAcc=0; fpsN=0; }
  requestAnimationFrame(frame); }

// capture API for deterministic screenshots / video frames
window.__wa = {
  shot({pos, look, fov=60, t=8, snap=true, bob=0, bobAmp=0}){ camera.fov=fov; camera.updateProjectionMatrix(); const p=new THREE.Vector3(...pos); const [y,pi]=lookYawPitch(p,new THREE.Vector3(...look));
    applyRig(camera,p,y,pi,bob,bobAmp); updateWorld(t); aePass.snap=snap; if(snap){ composer.render(1/30); } composer.render(1/30); },
  walkFrame(i, fps=30){ const t=i/fps; const w=walkPath(t); camera.fov=w.fov; camera.updateProjectionMatrix(); applyRig(camera,w.pos,w.yaw,w.pitch,w.bob,w.bobAmp);
    updateWorld(20+t); aePass.dt=1/fps; aePass.snap = i===0; if(i===0) composer.render(1/fps); composer.render(1/fps); },
  info(){ return { central: central.top, calls: renderer.info.render.calls, tris: renderer.info.render.triangles }; },
  ready: true };
document.getElementById('loading')?.remove();
if(!CAPTURE){ document.body.dataset.mode = rig.mode; updateButtons(); requestAnimationFrame(frame); }
