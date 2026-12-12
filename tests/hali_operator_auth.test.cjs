'use strict';
// La lista de partidas guardadas y los replays son de operador: solo llevan
// `Authorization: Bearer` cuando el llamador pasa la credencial.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function harness(responder) {
  const calls = [];
  const ctx = {
    HALI: {},
    console,
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: async (url, opts = {}) => {
      calls.push({ url, headers: opts.headers || {} });
      return responder(url);
    },
  };
  vm.createContext(ctx);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, '../web/hali/js/hali-data.js'), 'utf8'),
    ctx,
  );
  return { LiveClient: ctx.HALI.data.LiveClient, calls };
}

const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => body });
const denied = (status) => ({ ok: false, status, json: async () => ({}), text: async () => '' });

test('listGames sends the operator token as Bearer when provided', async () => {
  const h = harness(() => ok({ games: [{ id: 'abc' }] }));
  const games = await h.LiveClient.listGames('https://srv.example/', 25, 'op-token');
  assert.equal(games[0].id, 'abc');
  assert.equal(h.calls[0].url, 'https://srv.example/games?limit=25');
  assert.equal(h.calls[0].headers.Authorization, 'Bearer op-token');
});

test('listGames sends no Authorization header without a token', async () => {
  const h = harness(() => ok({ games: [] }));
  await h.LiveClient.listGames('https://srv.example', 25);
  assert.equal(h.calls[0].headers.Authorization, undefined);
});

test('downloadReplayJsonl sends the token and returns the body', async () => {
  const h = harness(() => ok('{"t":1}'));
  const text = await h.LiveClient.downloadReplayJsonl('https://srv.example', 'g1', 'op-token');
  assert.equal(text, '{"t":1}');
  assert.equal(h.calls[0].url, 'https://srv.example/games/g1/download');
  assert.equal(h.calls[0].headers.Authorization, 'Bearer op-token');
});

test('a rejected credential surfaces the status to the caller', async () => {
  const h = harness(() => denied(401));
  await assert.rejects(
    h.LiveClient.listGames('https://srv.example', 25, 'bad'),
    /GET \/games → 401/,
  );
});
