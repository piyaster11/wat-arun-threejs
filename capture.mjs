// usage: node capture.mjs shots|video [outdir] [frames]
import puppeteer from 'puppeteer-core';
import fs from 'fs';
const mode = process.argv[2] || 'shots'; const out = process.argv[3] || 'shots'; const nFrames = +(process.argv[4]||540);
fs.mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', protocolTimeout: 0,
  args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--enable-webgl','--no-sandbox','--disable-dev-shm-usage'] });
const page = await browser.newPage(); const VW=+(process.env.W||1920), VH=+(process.env.H||1080); await page.setViewport({ width: VW, height: VH });
page.on('console', m => { const t=m.text(); if (!t.includes('GPU stall')) console.log('[page]', t.slice(0,300)); });
page.on('pageerror', e => console.log('[pageerror]', e.message));
const q = process.env.Q || 'high';
await page.goto('http://127.0.0.1:18431/index.html?capture=1&q='+q+'&w='+VW+'&h='+VH, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForFunction('window.__wa && window.__wa.ready', { timeout: 600000 });
const grab = async (file, fmt='png') => { const data = await page.evaluate((f)=>document.getElementById('c').toDataURL(f==='png'?'image/png':'image/jpeg', 0.94), fmt);
  fs.writeFileSync(file, Buffer.from(data.split(',')[1], 'base64')); };
if (mode === 'shots') {
  const shots = JSON.parse(fs.readFileSync(process.env.SHOTS || 'shots.json','utf8'));
  for (const s of shots) { const t0=Date.now(); await page.evaluate(o=>window.__wa.shot(o), s); await grab(out+'/'+s.name+'.png'); console.log(s.name, (Date.now()-t0)+'ms'); }
  console.log(JSON.stringify(await page.evaluate(()=>window.__wa.info())));
} else {
  const start = +(process.env.START||0);
  for (let i=start;i<nFrames;i++){ await page.evaluate(i=>window.__wa.walkFrame(i), i); await grab(out+'/f'+String(i).padStart(4,'0')+'.jpg','jpg'); if(i%30===0) console.log('frame', i, new Date().toISOString()); }
}
await browser.close();
