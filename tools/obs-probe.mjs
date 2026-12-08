// Probes OBS (obs-websocket v5) to find out which capture method can grab the
// Wallpaper Engine wallpaper layer, and saves real PNG screenshots as evidence.
//
// Run: node tools/obs-probe.mjs
// Requires: OBS running with obs-websocket enabled (port 4455).

import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'evidence');
mkdirSync(OUT, { recursive: true });

const PORT = 4455;
const PASSWORD = process.env.OBS_WS_PASSWORD || '8msxUAgn9bEPn6Si';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- minimal obs-websocket v5 client ----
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
  onMessage(msg) {
    const { op, d } = msg;
    if (op === 0) {
      // Hello -> Identify (v5 auth, SHA256 challenge)
      this.send({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 0 } });
    } else if (op === 2) {
      this.onIdentified && this.onIdentified();
    } else if (op === 7) {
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
      setTimeout(() => { if (this.pending.delete(requestId)) reject(new Error(`${requestType} timed out`)); }, 15000);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

function shot(obs, name) {
  return obs.req('GetSourceScreenshot', {
    sourceName: name, imageFormat: 'png', imageWidth: 960, imageHeight: 540,
  }).then((r) => {
    const b64 = r.imageData.replace(/^data:image\/png;base64,/, '');
    const buf = Buffer.from(b64, 'base64');
    const file = join(OUT, `${name}.png`);
    writeFileSync(file, buf);
    return { file, bytes: buf.length };
  });
}

const created = [];
const createdScene = 'ZZ_WP_PROBE';

async function main() {
  const obs = await new Obs().connect();
  const v = await obs.req('GetVersion');
  console.log(`OBS ${v.obsVersion} / websocket ${v.obsWebSocketVersion}`);

  const version = await obs.req('GetInputKindList', { unversioned: false });
  console.log('\nCapture-capable input kinds:');
  for (const k of ['window_capture', 'game_capture', 'monitor_capture', 'xcomposite_input', 'display_capture']) {
    if (version.inputKinds.includes(k)) console.log(`  ${k}`);
  }

  // Clean up leftovers from prior runs
  try { await obs.req('RemoveScene', { sceneName: createdScene }); } catch {}
  for (const n of ['ZZ_WP_WGC', 'ZZ_WP_BLT', 'ZZ_WP_GAME', 'ZZ_WP_MON']) {
    try { await obs.req('RemoveInput', { inputName: n }); } catch {}
  }

  // Create a scratch scene so we never touch the user's real scenes
  await obs.req('CreateScene', { sceneName: createdScene });
  const cur = await obs.req('GetCurrentProgramScene');
  console.log(`current program scene (untouched): ${cur.currentProgramSceneName}`);
  createdScenePrev = cur.currentProgramSceneName;
  await obs.req('SetCurrentProgramScene', { sceneName: createdScene });

  // ---- 1. What windows does OBS itself think it can capture? ----
  await obs.req('CreateInput', {
    sceneName: createdScene, inputName: 'ZZ_WP_WGC', inputKind: 'window_capture',
    inputSettings: { window: 'WPELiveWallpaper:WPEDesktopDX11Window:wallpaper64.exe' },
    sceneItemEnabled: false,
  });
  created.push('ZZ_WP_WGC');
  const props = await obs.req('GetInputPropertiesListPropertyItems', {
    inputName: 'ZZ_WP_WGC', propertyName: 'window',
  });
  console.log(`\nOBS window_capture sees ${props.propertyItems.length} windows. Wallpaper-relevant:`);
  for (const it of props.propertyItems) {
    if (/WPE|wallpaper|Program Manager|WorkerW|Progman|Clone View|FolderView/i.test(it.itemName)) {
      console.log(`  ${it.itemValue}   [${it.itemName}]`);
    }
  }
  return obs;
}

let createdScenePrev = null;

main()
  .then((obs) => {
    console.log('\nPROBE PHASE 1 DONE');
    obs.close();
  })
  .catch((e) => { console.error('FAILED:', e.message); process.exitCode = 1; });
