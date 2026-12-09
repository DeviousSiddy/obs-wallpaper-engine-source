// Re-applies a source's own settings so its worker restarts (used after a test closed the pop-out).
//
//   node tools/obs-source-settings.mjs "Wallpaper Engine"

const name = process.argv[2];
if (!name) {
  console.error('usage: node tools/obs-source-settings.mjs <source name>');
  process.exit(1);
}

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
      }, 20000);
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
  const got = await obs.req('GetInputSettings', { inputName: name });
  const ticked = Object.keys(got.inputSettings).filter((k) => k.startsWith('w_') || k.startsWith('l_'));
  console.log(`${name}: ${ticked.length} ticked wallpaper(s): ${ticked.join(', ') || 'none'}`);
  await obs.req('SetInputSettings', { inputName: name, inputSettings: got.inputSettings, overlay: true });
  console.log('settings re-applied; worker restarted');
  obs.close();
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exitCode = 1;
});
