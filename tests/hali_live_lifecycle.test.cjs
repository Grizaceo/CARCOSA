'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
function harness() {
  let timers = 0;
  class Socket { close() { if (this.onclose) this.onclose(); } }
  const ctx = { HALI: {}, WebSocket: Socket, console, setInterval: () => ++timers, clearInterval: () => {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(process.env.HALI_DATA_FILE || path.join(__dirname, '../web/hali/js/hali-data.js'), 'utf8'), ctx);
  return { Client: ctx.HALI.data.LiveClient, timers: () => timers };
}
test('intentional close does not restart polling when WebSocket closes', () => {
  const h = harness(); const c = new h.Client('http://localhost', 'game');
  c.connect(); c.close();
  assert.equal(h.timers(), 0);
  c.ws.onclose();
  assert.equal(h.timers(), 0);
});
test('late HTTP/WS frame cannot mutate closed client or its UI', () => {
  const h = harness(); let emissions = 0;
  const c = new h.Client('http://localhost', 'game', { onFrame: () => emissions++ });
  c.close(); c._emit({ players: {}, rooms: {} });
  assert.equal(emissions, 0); assert.equal(c.lastFrame, null);
});
test('unexpected socket close still enables fallback polling once', () => {
  const h = harness(); const c = new h.Client('http://localhost', 'game');
  c.connect(); c.ws.onclose(); c.ws.onclose();
  assert.equal(h.timers(), 1); c.close();
});
test('WebSocket callback errors are delivered, not silently swallowed', () => {
  const h = harness(); const errors = [];
  const c = new h.Client('http://localhost', 'game', { onFrame: () => { throw new Error('render failed'); }, onError: e => errors.push(e.message) });
  c.connect(); c.ws.onmessage({ data: JSON.stringify({ type: 'state_update', state: { players: {}, rooms: {} } }) });
  assert.deepEqual(errors, ['render failed']); c.close();
});
