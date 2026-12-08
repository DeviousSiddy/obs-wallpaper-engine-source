// Phase 2: actually capture the Wallpaper Engine wallpaper with every plausible
// OBS capture method and save PNGs to /evidence for visual inspection.
//
// Run: node tools/obs-capture-test.mjs

import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'evidence');
mkdirSync(OUT, { recursive: true });

const PORT = 4455;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Obs {
  constructor() { this.pending = new Map(); this.nextId = 0; }
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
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
  req(requestType, requestData = {}) {
    const requestId = `r${this.nextId++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      this.send({ op: 6, d: { requestType, requestId, requestData } });
      setTimeout(() => { if (this.pending.delete(requestId)) reject(new Error(`${requestType} timed out`)); }, 20000);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

const WPE_WINDOW = 'WPELiveWallpaper:WPEDesktopDX11Window:wallpaper64.exe';
const SCENE = 'ZZ_WP_PROBE';
const obs = new Obs();
const madeInputs = [];

async function addInput(inputName, inputKind, settings) {
  await obs.req('CreateInput', { sceneName: SCENE, inputName, inputKind, inputSettings: settings, sceneItemEnabled: true });
  madeInputs.push(inputName);
  await obs.req('SetSceneItemTransform', {
    sceneName: SCENE, sceneItemId: await itemId(inputName),
    sceneItemTransform: { alignment: 5, boundsAlignment: 5, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsWidth: 1920, boundsHeight: 1080 },
  }).catch(() => {});
}

async function itemId(inputName) {
  const items = await obs.req('GetSceneItemList', { sceneName: SCENE });
  return items.sceneItems.find((i) => i.sourceName === inputName).sceneItemId;
}

async function grab(name, tag) {
  await sleep(1600);
  const a = await obs.req('GetSourceScreenshot', { sourceName: name, imageFormat: 'png', imageWidth: 960, imageHeight: 540 });
  await sleep(900);
  const b = await obs.req('GetSourceScreenshot', { sourceName: name, imageFormat: 'png', imageWidth: 960, imageHeight: 540 });
  const bufA = Buffer.from(a.imageData.replace(/^data:image\/png;base64,/, ''), 'base64');
  const bufB = Buffer.from(b.imageData.replace(/^data:image\/png;base64,/, ''), 'base64');
  const file = join(OUT, `${tag}.png`);
  writeFileSync(file, bufA);
  // Cheap "is anything moving" heuristic: identical PNG bytes means a frozen frame.
  console.log(`  ${tag.padEnd(28)} bytes=${String(bufA.length).padStart(6)}  animated=${bufA.equals(bufB) ? 'NO (frozen)' : 'yes'}`);
  return { tag, file, bytes: bufA.length, animated: !bufA.equals(bufB) };
}

let prevScene = null;

(async () => {
  await obs.connect();
  prevScene = (await obs.req('GetCurrentProgramScene')).currentProgramSceneName;

  try { await obs.req('RemoveScene', { sceneName: SCENE }); } catch {}
  for (const n of ['ZZ_WP_WGC', 'ZZ_WP_BLT', 'ZZ_WP_GAME', 'ZZ_WP_MON']) {
    try { await obs.req('RemoveInput', { inputName: n }); } catch {}
  }

  await obs.req('CreateScene', { sceneName: SCENE });
  await obs.req('SetCurrentProgramScene', { sceneName: SCENE });

  // What does OBS call the capture-method property?
  await obs.req('CreateInput', {
    sceneName: SCENE, inputName: 'ZZ_WP_WGC', inputKind: 'window_capture',
    inputSettings: { window: WPE_WINDOW }, sceneItemEnabled: false,
  });
  madeInputs.push('ZZ_WP_WGC');
  for (const prop of ['method', 'priority', 'monitor']) {
    const r = await obs.req('GetInputPropertiesListPropertyItems', { inputName: 'ZZ_WP_WGC', propertyName: prop }).catch(() => null);
    if (r) console.log(`${prop}: ${r.propertyItems.map((i) => `${i.itemValue}=${i.itemName}`).join(' | ')}`);
  }
  const cur = await obs.req('GetInputSettings', { inputName: 'ZZ_WP_WGC' });
  console.log(`default window_capture settings: ${JSON.stringify(cur.inputSettings)}`);

  console.log('\nwindow_capture on WPELiveWallpaper, by method:');
  const methods = [
    ['ZZ_WP_BLT', { method: 0 }],
    ['ZZ_WP_DXGI', { method: 1 }],
    ['ZZ_WP_WGC3', { method: 2 }],
  ];
  for (const [name, extra] of methods) {
    try {
      await obs.req('CreateInput', {
        sceneName: SCENE, inputName: name, inputKind: 'window_capture',
        inputSettings: { window: WPE_WINDOW, cursor: false, ...extra }, sceneItemEnabled: true,
      });
      madeInputs.push(name);
      await grab(name, `wincap_method${extra.method}`);
    } catch (e) {
      console.log(`  method ${extra.method}: FAILED ${e.message}`);
    }
  }

  console.log('\ngame_capture on WPELiveWallpaper:');
  try {
    await obs.req('CreateInput', {
      sceneName: SCENE, inputName: 'ZZ_WP_GAME', inputKind: 'game_capture',
      inputSettings: {
        capture_mode: 'window', window: WPE_WINDOW, priority: 1,
        capture_cursor: false, allow_transparency: true, limit_fps: false,
      },
      sceneItemEnabled: true,
    });
    madeInputs.push('ZZ_WP_GAME');
    await grab('ZZ_WP_GAME', 'gamecap_window');
  } catch (e) { console.log(`  game_capture: FAILED ${e.message}`); }

  console.log('\nmonitor_capture baseline (whole screen, includes app windows):');
  try {
    const mp = await obs.req('GetInputPropertiesListPropertyItems', { inputName: 'ZZ_WP_WGC', propertyName: 'monitor' }).catch(() => null);
    const monitors = mp?.propertyItems ?? [];
    console.log(`  monitors: ${monitors.map((m) => m.itemValue).join(', ') || 'n/a'}`);
    await obs.req('CreateInput', {
      sceneName: SCENE, inputName: 'ZZ_WP_MON', inputKind: 'monitor_capture',
      inputSettings: { monitor_id: monitors[0]?.itemValue ?? 0, capture_cursor: false }, sceneItemEnabled: true,
    });
    madeInputs.push('ZZ_WP_MON');
    await grab('ZZ_WP_MON', 'monitor_capture');
  } catch (e) { console.log(`  monitor_capture: FAILED ${e.message}`); }
})()
  .catch((e) => { console.error('FAILED:', e.message); process.exitCode = 1; })
  .finally(async () => {
    // Always leave OBS as we found it
    try {
      if (prevScene) await obs.req('SetCurrentProgramScene', { sceneName: prevScene });
      for (const n of madeInputs) await obs.req('RemoveInput', { inputName: n }).catch(() => {});
      await obs.req('RemoveScene', { sceneName: SCENE }).catch(() => {});
      console.log('\ncleanup: scratch scene + inputs removed, program scene restored');
    } catch (e) { console.error('cleanup issue:', e.message); }
    obs.close();
  });
