// Forces OBS to build a source's properties without opening the dialog, which is the part of the
// checklist UI that cannot be proven through settings alone.
//
//   node tools/obs-props-probe.mjs [sourceName]
//
// obs-websocket has no "get all properties" request, but GetInputPropertiesListPropertyItems calls
// obs_source_properties() before it looks anything up, so asking for the (empty) extra-files list
// exercises the same code path the dialog uses.

const SRC = process.argv[2] || 'ZZ_WPE_UI_SRC';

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
  const props = await obs.req('GetInputPropertiesList', { inputName: SRC }).catch((e) => {
    console.log('GetInputPropertiesList not supported:', e.message);
    return null;
  });
  if (props) console.log('properties:', props.propertyItems.map((p) => p.propertyName).join(', '));

  for (const name of ['playlist', 'library', 'interval_sec']) {
    try {
      const r = await obs.req('GetInputPropertiesListPropertyItems', { inputName: SRC, propertyName: name });
      console.log(`${name}: ${r.propertyItems.length} list items`);
    } catch (e) {
      console.log(`${name}: ${e.message}`);
    }
  }
  obs.close();
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exitCode = 1;
});
