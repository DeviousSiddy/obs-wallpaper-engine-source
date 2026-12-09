// Leaves a single wallpaper source in OBS so the properties dialog can be inspected by hand
// or by tools/obs-properties-check.ps1.
//
//   node tools/obs-ui-fixture.mjs up     # create scene ZZ_WPE_UI + source ZZ_WPE_UI_SRC
//   node tools/obs-ui-fixture.mjs down   # remove them and return to the previous scene

const SCENE = 'ZZ_WPE_UI';
const SRC = 'ZZ_WPE_UI_SRC';
const mode = process.argv[2] === 'down' ? 'down' : 'up';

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
      }, 15000);
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

(async () => {
  const obs = await new Obs().connect();
  try {
    if (mode === 'up') {
      const scenes = await obs.req('GetSceneList');
      const current = scenes.currentProgramSceneName;
      await obs.req('CreateScene', { sceneName: SCENE }).catch(() => {});
      await obs.req('CreateInput', {
        sceneName: SCENE,
        inputName: SRC,
        inputKind: 'wallpaper_engine_source',
        inputSettings: { w_819065361: true, w_1121623294: true, interval_sec: 0, width: 1280, height: 720 },
        sceneItemEnabled: true,
      }).catch(() => {});
      await obs.req('SetCurrentProgramScene', { sceneName: SCENE });
      console.log(`up: scene ${SCENE}, source ${SRC}, previous scene "${current}"`);
    } else {
      await obs.req('RemoveInput', { inputName: SRC }).catch(() => {});
      await obs.req('RemoveScene', { sceneName: SCENE }).catch(() => {});
      await obs.req('SetCurrentProgramScene', { sceneName: 'Scene Twitch' }).catch(() => {});
      console.log(`down: removed ${SRC} / ${SCENE}`);
    }
  } finally {
    obs.close();
  }
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exitCode = 1;
});
