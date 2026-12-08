// Reusable: try every OBS capture method on one window and save PNGs.
// Usage: node tools/obs-try-capture.mjs "<Title:Class:Exe>" <tag>
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'evidence');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WINDOW = process.argv[2];
const TAG = process.argv[3] || 'capture';
if (!WINDOW) { console.error('usage: node obs-try-capture.mjs "<Title:Class:Exe>" <tag>'); process.exit(1); }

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

const SCENE = 'ZZ_WP_TRY';
const obs = new Obs();
const made = [];
let prevScene = null;

async function snap(name, tag, w = 1280, h = 720) {
  await sleep(2200);
  const a = await obs.req('GetSourceScreenshot', { sourceName: name, imageFormat: 'png', imageWidth: w, imageHeight: h });
  await sleep(1000);
  const b = await obs.req('GetSourceScreenshot', { sourceName: name, imageFormat: 'png', imageWidth: w, imageHeight: h });
  const A = Buffer.from(a.imageData.replace(/^data:image\/png;base64,/, ''), 'base64');
  const B = Buffer.from(b.imageData.replace(/^data:image\/png;base64,/, ''), 'base64');
  writeFileSync(join(OUT, `${tag}.png`), A);
  const kb = (A.length / 1024).toFixed(1);
  console.log(`  ${tag.padEnd(26)} ${kb.padStart(8)} KB   moving=${A.equals(B) ? 'no' : 'YES'}`);
  return A;
}

async function add(name, kind, settings) {
  await obs.req('CreateInput', { sceneName: SCENE, inputName: name, inputKind: kind, inputSettings: settings, sceneItemEnabled: true });
  made.push(name);
}

(async () => {
  await obs.connect();
  prevScene = (await obs.req('GetCurrentProgramScene')).currentProgramSceneName;
  for (const n of ['ZZ_T_BLT', 'ZZ_T_WGC', 'ZZ_T_GAME']) { try { await obs.req('RemoveInput', { inputName: n }); } catch {} }
  try { await obs.req('RemoveScene', { sceneName: SCENE }); } catch {}

  await obs.req('CreateScene', { sceneName: SCENE });
  await obs.req('SetCurrentProgramScene', { sceneName: SCENE });

  console.log(`testing window: ${WINDOW}`);
  await add('ZZ_T_BLT', 'window_capture', { window: WINDOW, method: 1, cursor: false });
  await snap('ZZ_T_BLT', `${TAG}_bitblt`);

  await add('ZZ_T_WGC', 'window_capture', { window: WINDOW, method: 2, cursor: false });
  await snap('ZZ_T_WGC', `${TAG}_wgc`);

  try {
    await add('ZZ_T_GAME', 'game_capture', { capture_mode: 'window', window: WINDOW, priority: 1, capture_cursor: false, allow_transparency: true });
    await snap('ZZ_T_GAME', `${TAG}_gamecap`);
  } catch (e) { console.log(`  gamecap failed: ${e.message}`); }
})()
  .catch((e) => { console.error('FAILED:', e.message); process.exitCode = 1; })
  .finally(async () => {
    try {
      for (const n of made) await obs.req('RemoveInput', { inputName: n }).catch(() => {});
      if (prevScene) await obs.req('SetCurrentProgramScene', { sceneName: prevScene }).catch(() => {});
      await obs.req('RemoveScene', { sceneName: SCENE }).catch(() => {});
    } catch {}
    obs.close();
  });
