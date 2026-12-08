// Capture matrix with a CONTROL window, so a black result means "cannot capture"
// rather than "harness broken".
//
// Run: node tools/obs-matrix.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'evidence');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Obs {
  constructor() { this.pending = new Map(); this.nextId = 0; }
  async connect() {
    this.ws = new WebSocket('ws://127.0.0.1:4455');
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => this.onMessage(JSON.parse(ev.data)));
    await new Promise((res) => (this.onIdentified = res));
    return this;
  }
  onMessage({ op, d }) {
    if (op === 0) this.send({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 0 } });
    else if (op === 2) this.onIdentified && this.onIdentified();
    else if (op === 7) {
      const p = this.pending.get(d.requestId);
      if (!p) return;
      this.pending.delete(d.requestId);
      d.requestStatus.result ? p.resolve(d.responseData) : p.reject(new Error(`${d.requestType}: ${d.requestStatus.comment}`));
    }
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  req(t, d = {}) {
    const id = `r${this.nextId++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ op: 6, d: { requestType: t, requestId: id, requestData: d } });
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error(`${t} timed out`)); }, 25000);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

const SCENE = 'ZZ_WP_MATRIX';
const WPE = 'WPELiveWallpaper:WPEDesktopDX11Window:wallpaper64.exe';
const obs = new Obs();
let prevScene = null;
const made = [];

async function snap(name, tag, w = 1920, h = 1080) {
  await sleep(2000);
  const a = await obs.req('GetSourceScreenshot', { sourceName: name, imageFormat: 'png', imageWidth: w, imageHeight: h });
  await sleep(1200);
  const b = await obs.req('GetSourceScreenshot', { sourceName: name, imageFormat: 'png', imageWidth: w, imageHeight: h });
  const bufA = Buffer.from(a.imageData.replace(/^data:image\/png;base64,/, ''), 'base64');
  const bufB = Buffer.from(b.imageData.replace(/^data:image\/png;base64,/, ''), 'base64');
  writeFileSync(join(OUT, `${tag}.png`), bufA);
  console.log(`  ${tag.padEnd(30)} ${String(bufA.length).padStart(7)} B   moving=${bufA.equals(bufB) ? 'no' : 'YES'}`);
}

async function add(name, kind, settings) {
  await obs.req('CreateInput', { sceneName: SCENE, inputName: name, inputKind: kind, inputSettings: settings, sceneItemEnabled: true });
  made.push(name);
}

(async () => {
  await obs.connect();
  prevScene = (await obs.req('GetCurrentProgramScene')).currentProgramSceneName;
  for (const n of ['ZZ_A_CTRL', 'ZZ_B_PROGMAN', 'ZZ_C_WPE_BLT', 'ZZ_D_WPE_WGC', 'ZZ_E_WPE_GAME', 'ZZ_F_MON']) {
    try { await obs.req('RemoveInput', { inputName: n }); } catch {}
  }
  try { await obs.req('RemoveScene', { sceneName: SCENE }); } catch {}

  await obs.req('CreateScene', { sceneName: SCENE });
  await obs.req('SetCurrentProgramScene', { sceneName: SCENE });

  // Full list of windows OBS offers, for the record
  await add('ZZ_A_CTRL', 'window_capture', { window: 'Program Manager:Progman:explorer.exe' });
  const ctrl = await obs.req('GetInputPropertiesListPropertyItems', { inputName: 'ZZ_A_CTRL', propertyName: 'window' });
  writeFileSync(join(OUT, 'obs-window-list.txt'), ctrl.propertyItems.map((i) => `${i.itemValue}\t${i.itemName}`).join('\n'));
  console.log(`OBS offers ${ctrl.propertyItems.length} windows (list saved)`);
  for (const i of ctrl.propertyItems) console.log(`   ${i.itemValue}`);

  const mon = await obs.req('GetInputPropertiesListPropertyItems', { inputName: 'ZZ_A_CTRL', propertyName: 'window' }).catch(() => null);

  console.log('\ncapture matrix:');
  await snap('ZZ_A_CTRL', 'A_control_progman');

  try { await add('ZZ_B_PROGMAN', 'window_capture', { window: 'Program Manager:Progman:explorer.exe', method: 2, cursor: false }); await snap('ZZ_B_PROGMAN', 'B_progman_wgc'); } catch (e) { console.log(`  B failed: ${e.message}`); }
  try { await add('ZZ_C_WPE_BLT', 'window_capture', { window: WPE, method: 1, cursor: false }); await snap('ZZ_C_WPE_BLT', 'C_wpe_bitblt'); } catch (e) { console.log(`  C failed: ${e.message}`); }
  try { await add('ZZ_D_WPE_WGC', 'window_capture', { window: WPE, method: 2, cursor: false }); await snap('ZZ_D_WPE_WGC', 'D_wpe_wgc'); } catch (e) { console.log(`  D failed: ${e.message}`); }
  try { await add('ZZ_E_WPE_GAME', 'game_capture', { capture_mode: 'window', window: WPE, priority: 1, capture_cursor: false, allow_transparency: true }); await snap('ZZ_E_WPE_GAME', 'E_wpe_gamecap'); } catch (e) { console.log(`  E failed: ${e.message}`); }

  // Monitor capture with a real monitor id
  try {
    await add('ZZ_F_MON', 'monitor_capture', { monitor_id: '', capture_cursor: false });
    const mp = await obs.req('GetInputPropertiesListPropertyItems', { inputName: 'ZZ_F_MON', propertyName: 'monitor' });
    console.log(`  monitor ids: ${mp.propertyItems.map((m) => m.itemValue).join(', ')}`);
    await obs.req('SetInputSettings', { inputName: 'ZZ_F_MON', inputSettings: { monitor_id: mp.propertyItems[0].itemValue, capture_cursor: false } });
    await snap('ZZ_F_MON', 'F_monitor_capture');
  } catch (e) { console.log(`  F failed: ${e.message}`); }
})()
  .catch((e) => { console.error('FAILED:', e.message); process.exitCode = 1; })
  .finally(async () => {
    try {
      for (const n of made) await obs.req('RemoveInput', { inputName: n }).catch(() => {});
      if (prevScene) await obs.req('SetCurrentProgramScene', { sceneName: prevScene }).catch(() => {});
      await obs.req('RemoveScene', { sceneName: SCENE }).catch(() => {});
      console.log('\ncleanup done (scratch scene removed, your scene restored)');
    } catch (e) { console.error('cleanup:', e.message); }
    obs.close();
  });
