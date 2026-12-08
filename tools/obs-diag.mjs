// Isolates whether the problem is the scratch scene or the capture sources:
// renders a solid red source, then a known-good window, in the same scratch scene.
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

const SCENE = 'ZZ_WP_DIAG';
const obs = new Obs();
let prevScene = null;
const made = [];

async function snap(name, tag) {
  await sleep(1500);
  const r = await obs.req('GetSourceScreenshot', { sourceName: name, imageFormat: 'png', imageWidth: 640, imageHeight: 360 });
  const buf = Buffer.from(r.imageData.replace(/^data:image\/png;base64,/, ''), 'base64');
  writeFileSync(join(OUT, `${tag}.png`), buf);
  console.log(`  ${tag.padEnd(28)} ${String(buf.length).padStart(7)} B`);
}

async function add(name, kind, settings) {
  await obs.req('CreateInput', { sceneName: SCENE, inputName: name, inputKind: kind, inputSettings: settings, sceneItemEnabled: true });
  made.push(name);
  const items = await obs.req('GetSceneItemList', { sceneName: SCENE });
  const it = items.sceneItems.find((i) => i.sourceName === name);
  console.log(`  added ${name}: sceneItemEnabled=${it?.sceneItemEnabled}`);
}

(async () => {
  await obs.connect();
  prevScene = (await obs.req('GetCurrentProgramScene')).currentProgramSceneName;
  for (const n of ['ZZ_DIAG_COLOR', 'ZZ_DIAG_WIN', 'ZZ_DIAG_GRP']) {
    try { await obs.req('RemoveInput', { inputName: n }); } catch {}
  }
  try { await obs.req('RemoveScene', { sceneName: SCENE }); } catch {}

  await obs.req('CreateScene', { sceneName: SCENE });
  await obs.req('SetCurrentProgramScene', { sceneName: SCENE });
  console.log(`program scene now: ${(await obs.req('GetCurrentProgramScene')).currentProgramSceneName}`);

  console.log('\nstep 1: solid red color source in scratch scene');
  await add('ZZ_DIAG_COLOR', 'color_source_v3', { color: 0xffff0000, width: 1920, height: 1080 });
  await snap('ZZ_DIAG_COLOR', 'diag_color_source');

  console.log('\nstep 2: snapshot the scratch SCENE itself');
  await snap(SCENE, 'diag_scene_itself');

  console.log('\nstep 3: window_capture of the Discord window in scratch scene');
  try {
    await add('ZZ_DIAG_WIN', 'window_capture', {
      window: '#22schedule | Neuro-sama Headquarters - Discord:Chrome_WidgetWin_1:Discord.exe',
      method: 0, cursor: false,
    });
    await snap('ZZ_DIAG_WIN', 'diag_window_discord');
  } catch (e) { console.log(`  failed: ${e.message}`); }

  console.log('\nstep 4: same window_capture, but added to your REAL scene (then removed)');
  try {
    await obs.req('CreateInput', {
      sceneName: prevScene, inputName: 'ZZ_DIAG_WIN2', inputKind: 'window_capture',
      inputSettings: { window: '#22schedule | Neuro-sama Headquarters - Discord:Chrome_WidgetWin_1:Discord.exe', method: 0, cursor: false },
      sceneItemEnabled: true,
    });
    made.push('ZZ_DIAG_WIN2');
    await sleep(2000);
    await snap('ZZ_DIAG_WIN2', 'diag_window_in_real_scene');
  } catch (e) { console.log(`  failed: ${e.message}`); }
})()
  .catch((e) => { console.error('FAILED:', e.message); process.exitCode = 1; })
  .finally(async () => {
    try {
      for (const n of made) await obs.req('RemoveInput', { inputName: n }).catch(() => {});
      if (prevScene) await obs.req('SetCurrentProgramScene', { sceneName: prevScene }).catch(() => {});
      await obs.req('RemoveScene', { sceneName: SCENE }).catch(() => {});
      console.log('\ncleanup done');
    } catch (e) { console.error('cleanup:', e.message); }
    obs.close();
  });
