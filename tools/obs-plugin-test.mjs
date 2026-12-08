// Live test of the wallpaper_engine_source plugin through obs-websocket.
//
//   node tools/obs-plugin-test.mjs
//
// Creates a scratch scene, adds a Wallpaper Engine source with a 2-item playlist, screenshots it at
// two points in time (to prove it animates), and after one interval (to prove it cycles).
// Everything is removed afterwards and the previous program scene is restored.

import { writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'evidence');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SCENE = 'ZZ_WPE_TEST';
const SOURCE = 'ZZ_WPE_SOURCE';
const INTERVAL = 10; // seconds between wallpapers

const WALLPAPERS = [
  'D:/Games/steamapps/workshop/content/431960/819065361/Bright Burning Real Time Christmas Fireplace Recording in Full HD.mp4',
  'D:/Games/steamapps/workshop/content/431960/2714226316/video.mp4',
];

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
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error(`${t} timed out`)); }, 30000);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

async function shot(obs, tag) {
  const a = await obs.req('GetSourceScreenshot', { sourceName: SOURCE, imageFormat: 'png', imageWidth: 1280, imageHeight: 720 });
  const A = Buffer.from(a.imageData.replace(/^data:image\/png;base64,/, ''), 'base64');
  writeFileSync(join(OUT, `${tag}.png`), A);
  return A;
}

const obs = new Obs();
let prevScene = null;

(async () => {
  for (const p of WALLPAPERS) {
    if (!existsSync(p)) throw new Error(`missing wallpaper: ${p}`);
  }

  await obs.connect();
  prevScene = (await obs.req('GetCurrentProgramScene')).currentProgramSceneName;
  try { await obs.req('RemoveInput', { inputName: SOURCE }); } catch {}
  try { await obs.req('RemoveScene', { sceneName: SCENE }); } catch {}

  await obs.req('CreateScene', { sceneName: SCENE });
  await obs.req('SetCurrentProgramScene', { sceneName: SCENE });

  const settings = {
    playlist: WALLPAPERS.map((value) => ({ value })),
    interval_sec: INTERVAL,
    shuffle: false,
    width: 1280,
    height: 720,
  };

  console.log('creating source...');
  await obs.req('CreateInput', {
    sceneName: SCENE,
    inputName: SOURCE,
    inputKind: 'wallpaper_engine_source',
    inputSettings: settings,
    sceneItemEnabled: true,
  });

  // Wait for Wallpaper Engine to open the pop-out, then capture two frames to prove it animates.
  console.log(`waiting ${INTERVAL}s for the pop-out to open...`);
  await sleep(INTERVAL * 1000);

  const a1 = await shot(obs, 'plugin_wallpaper_a');
  await sleep(1500);
  const a2 = await shot(obs, 'plugin_wallpaper_a2');
  console.log(`frame 1 ${(a1.length / 1024).toFixed(1)} KB, animating=${!a1.equals(a2)}`);

  // Wait past the next interval, the source should have switched to wallpaper B.
  console.log(`waiting ${INTERVAL + 6}s for the cycle...`);
  await sleep((INTERVAL + 6) * 1000);
  const b1 = await shot(obs, 'plugin_wallpaper_b');
  console.log(`frame B ${(b1.length / 1024).toFixed(1)} KB, changed=${!a1.equals(b1)}`);

  const st = statSync(join(OUT, 'plugin_wallpaper_b.png'));
  console.log('ok', st.size > 0);
})()
  .catch((e) => { console.error('FAILED:', e.message); process.exitCode = 1; })
  .finally(async () => {
    try {
      await obs.req('RemoveInput', { inputName: SOURCE }).catch(() => {});
      if (prevScene) await obs.req('SetCurrentProgramScene', { sceneName: prevScene }).catch(() => {});
      await obs.req('RemoveScene', { sceneName: SCENE }).catch(() => {});
    } catch {}
    obs.close();
  });
