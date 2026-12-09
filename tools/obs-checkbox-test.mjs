// End-to-end check of the wallpaper checklist: tick two library wallpapers by their settings keys,
// let the source cycle, and compare two frames sampled mid-interval.
//
//   node tools/obs-checkbox-test.mjs
//
// Creates a throwaway scene, verifies both frames carry real content (not black), then cleans up and
// returns to the previous scene. Needs OBS running with obs-websocket on 4455.

import { writeFileSync } from 'node:fs';

const SCENE = 'ZZ_WPE_LIST';
const SRC = 'ZZ_WPE_SRC';
const INTERVAL = 8;

// Display names come from the wallpapers' project.json; the keys are what the properties checkboxes write.
const TICKED = { w_819065361: 'Customizable Module Visualizer', w_1121623294: 'Christmas Cabin in the Woods' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Obs {
  constructor() {
    this.pending = new Map();
    this.nextId = 0;
  }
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
  send(o) {
    this.ws.send(JSON.stringify(o));
  }
  req(t, d = {}) {
    const id = `r${this.nextId++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ op: 6, d: { requestType: t, requestId: id, requestData: d } });
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${t} timed out`));
      }, 30000);
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

let obs;
let previousScene = 'Scene Twitch';
async function frame(tag, w = 1280, h = 720) {
  const a = await obs.req('GetSourceScreenshot', { sourceName: SRC, imageFormat: 'png', imageWidth: w, imageHeight: h });
  const buf = Buffer.from(a.imageData.replace(/^data:image\/png;base64,/, ''), 'base64');
  writeFileSync(`evidence/${tag}.png`, buf);
  console.log(`${tag}: ${(buf.length / 1024).toFixed(1)} KB`);
  return buf;
}

(async () => {
  obs = await new Obs().connect();
  const scenes = await obs.req('GetSceneList');
  previousScene = scenes.currentProgramSceneName;

  try {
    await obs.req('RemoveInput', { inputName: SRC });
  } catch {}
  try {
    await obs.req('RemoveScene', { sceneName: SCENE });
  } catch {}

  await obs.req('CreateScene', { sceneName: SCENE });
  await obs.req('SetCurrentProgramScene', { sceneName: SCENE });
  await obs.req('CreateInput', {
    sceneName: SCENE,
    inputName: SRC,
    inputKind: 'wallpaper_engine_source',
    inputSettings: { ...Object.fromEntries(Object.keys(TICKED).map((k) => [k, true])), interval_sec: INTERVAL, shuffle: false, width: 1280, height: 720 },
    sceneItemEnabled: true,
  });
  console.log('ticked:', Object.values(TICKED).join(' + '));

  await sleep(6000);
  const settings = await obs.req('GetInputSettings', { inputName: SRC });
  console.log('settings keys:', Object.keys(settings.inputSettings).join(', '));

  const a = await frame('plugin_checkbox_a');
  await sleep(INTERVAL * 1000);
  const b = await frame('plugin_checkbox_b');

  const ok = !a.equals(b) && a.length > 100 * 1024 && b.length > 100 * 1024;
  console.log('changed after interval:', !a.equals(b));
  console.log('both frames have content:', a.length > 100 * 1024 && b.length > 100 * 1024);
  if (!ok) process.exitCode = 1;
})()
  .catch((e) => {
    console.error('FAILED:', e.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await obs.req('RemoveInput', { inputName: SRC }).catch(() => {});
      await obs.req('SetCurrentProgramScene', { sceneName: previousScene }).catch(() => {});
      await obs.req('RemoveScene', { sceneName: SCENE }).catch(() => {});
    } catch {}
    obs.close();
  });
