// Sanity check: can obs-websocket screenshot ANYTHING right now?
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
    const requestId = `r${this.nextId++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      this.send({ op: 6, d: { requestType: t, requestId, requestData: d } });
      setTimeout(() => { if (this.pending.delete(requestId)) reject(new Error(`${t} timed out`)); }, 20000);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

const obs = new Obs();
await obs.connect();

const cur = await obs.req('GetSceneList');
console.log(`current scene: ${cur.currentProgramSceneName}`);
console.log(`scenes: ${cur.scenes.map((s) => s.sceneName).join(', ')}`);
console.log(`studio mode: ${(await obs.req('GetStudioModeEnabled')).studioModeEnabled}`);
const vid = await obs.req('GetVideoSettings');
console.log(`video: ${vid.baseWidth}x${vid.baseHeight} @ ${vid.fpsNumerator}/${vid.fpsDenominator}`);
const st = await obs.req('GetStreamStatus');
console.log(`streaming: ${st.outputActive}  recording: ${(await obs.req('GetRecordStatus')).outputActive}`);

const items = await obs.req('GetSceneItemList', { sceneName: cur.currentProgramSceneName });
console.log('\nsources in current scene:');
for (const i of items.sceneItems) {
  const s = await obs.req('GetInputSettings', { inputName: i.sourceName }).catch(() => null);
  console.log(`  id=${i.sceneItemId} enabled=${i.sceneItemEnabled} ${i.sourceName} kind=${s ? s.inputKind : '(group/scene)'}`);
}

async function snap(sourceName, tag) {
  const r = await obs.req('GetSourceScreenshot', { sourceName, imageFormat: 'png', imageWidth: 960, imageHeight: 540 });
  const buf = Buffer.from(r.imageData.replace(/^data:image\/png;base64,/, ''), 'base64');
  writeFileSync(join(OUT, `${tag}.png`), buf);
  console.log(`  ${tag}: ${buf.length} bytes`);
}

console.log('\nscreenshots:');
await snap(cur.currentProgramSceneName, 'scene_current');
for (const i of items.sceneItems.slice(0, 4)) await snap(i.sourceName, `src_${i.sourceName.replace(/[^a-z0-9]+/gi, '_')}`);

// Also try the source-in-scene identity path OBS prefers
const first = items.sceneItems[0];
if (first) {
  const withScene = await obs.req('GetSourceScreenshot', {
    sourceName: first.sourceName, imageFormat: 'png', imageWidth: 960, imageHeight: 540,
  }).catch((e) => ({ err: e.message }));
  console.log(`  retry: ${JSON.stringify(withScene).slice(0, 80)}`);
}

obs.close();
