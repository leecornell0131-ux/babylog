(function () {
  const apple = window.webkit?.messageHandlers?.babyRecovery;
  const android = window.BabyRecoveryAndroid;
  const pending = new Map();
  let nextId = 0;
  let queue = Promise.resolve();
  let lastSaved = '';

  if (android) android.onmessage = event => {
    try {
      const reply = JSON.parse(event.data);
      pending.get(reply.id)?.(reply);
    } catch (_) {}
  };

  async function request(op, data) {
    const id = ++nextId;
    let timer;
    try {
      const message = { op, id, data };
      const reply = new Promise(resolve => {
        timer = setTimeout(() => resolve({ ok: false }), 5000);
        if (apple) Promise.resolve(apple.postMessage(message)).then(resolve, () => resolve({ ok: false }));
        else if (android) {
          pending.set(id, resolve);
          android.postMessage(JSON.stringify(message));
        } else resolve({ ok: false });
      });
      return await reply;
    } catch (_) {
      return { ok: false };
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }

  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  const valid = state => object(state) && typeof state.onboarded === 'boolean' && object(state.baby)
    && Array.isArray(state.events) && state.events.every(event => object(event));
  const real = state => valid(state) && state.onboarded && !state.sample;

  function readState(key) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return { kind: 'missing' };
      const state = JSON.parse(raw);
      if (valid(state)) return { kind: 'valid', state };
    } catch (_) {}
    return { kind: 'unreadable' };
  }

  async function find() {
    if (!apple && !android) return { kind: 'missing' };
    const reply = await request('read');
    if (reply?.ok && reply.data == null) return { kind: 'missing' };
    try {
      const snapshot = JSON.parse(reply.data);
      if (reply.ok && snapshot.version === 1 && Number.isFinite(snapshot.savedAt) && real(snapshot.state)) {
        return { kind: 'found', snapshot };
      }
    } catch (_) {}
    return { kind: 'unreadable' };
  }

  function save(state, reset = false) {
    if ((!apple && !android) || !real(state)) return Promise.resolve(false);
    const raw = JSON.stringify(state);
    const data = `{"version":1,"savedAt":${Date.now()},"state":${raw}}`;
    queue = queue.then(async () => {
      if (!reset && lastSaved === raw) return true;
      const reply = await request(reset ? 'reset' : 'save', data);
      if (reply?.ok) lastSaved = raw;
      return !!reply?.ok;
    });
    return queue;
  }

  window.BabyRecovery = { readState, find, save, real };
})();
