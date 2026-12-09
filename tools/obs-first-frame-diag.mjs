import { writeFileSync } from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Obs {
  constructor() { this.pending = new Map(); this.nextId = 0; }
  async connect() {
    this.ws = new WebSocket('ws://127.0.0.1:4455');
    await new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => this.onMessage(JSON.parse(ev.data)));
    await new Promise((res) => (this.onIdentified = res));
    return this;
  }
  onMessage({ op, d }) {
    if (op === 0) this.send({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 0 } });
    else if (op === 2) this.onIdentified && this.onIdentified();
    else if (op === 7) { const p = this.pending.get(d.requestId); if (!p) return; this.pending.delete(d.requestId); d.requestStatus.result ? p.resolve(d.responseData) : p.reject(new Error(`${d.requestType}: ${d.requestStatus.comment}`)); }
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  req(t, d = {}) { const id = `r${this.nextId++}`; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.send({ op: 6, d: { requestType: t, requestId: id, requestData: d } }); setTimeout(() => { if (this.pending.delete(id)) reject(new Error(`${t} timed out`)); }, 30000); }); }
  close() { try { this.ws.close(); } catch {} }
}
const SCENE = 'ZZ_WPE_DIAG', SRC = 'ZZ_WPE_DIAG_SRC';
const obs = new Obs();
(async () => {
  await obs.connect();
  try { await obs.req('RemoveInput', { inputName: SRC }); } catch {}
  try { await obs.req('RemoveScene', { sceneName: SCENE }); } catch {}
  await obs.req('CreateScene', { sceneName: SCENE });
  await obs.req('SetCurrentProgramScene', { sceneName: SCENE });
  await obs.req('CreateInput', { sceneName: SCENE, inputName: SRC, inputKind: 'wallpaper_engine_source',
    inputSettings: { w_819065361: true, interval_sec: 0, width: 1280, height: 720 }, sceneItemEnabled: true });
  const t0 = Date.now();
  for (let i = 0; i < 12; i++) {
    await sleep(2000);
    const a = await obs.req('GetSourceScreenshot', { sourceName: SRC, imageFormat: 'png', imageWidth: 640, imageHeight: 360 });
    const buf = Buffer.from(a.imageData.replace(/^data:image\/png;base64,/, ''), 'base64');
    const at = ((Date.now() - t0) / 1000).toFixed(0);
    console.log(`t=${at}s  ${(buf.length / 1024).toFixed(1)} KB`);
    if (i === 3) writeFileSync('evidence/diag_first_8s.png', buf);
    if (i === 11) writeFileSync('evidence/diag_first_24s.png', buf);
  }
})().catch((e) => { console.error('FAILED:', e.message); process.exitCode = 1; })
.finally(async () => {
  try { await obs.req('RemoveInput', { inputName: SRC }).catch(() => {}); await obs.req('SetCurrentProgramScene', { sceneName: 'Scene Twitch' }).catch(() => {}); await obs.req('RemoveScene', { sceneName: SCENE }).catch(() => {}); } catch {}
  obs.close();
});
