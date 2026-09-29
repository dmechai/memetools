const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = name => fs.readFileSync(path.join(__dirname, '..', 'extension', name), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const address = '0x1111111111111111111111111111111111111111';
function background(initial = {}, options = {}) {
  const stored = { ...initial }, events = {}, opened = [], commands = [];
  let doc = false, failOpen = options.failOpen;
  const chrome = {
    storage: { local: { get: async keys => keys === null ? { ...stored } : typeof keys === 'string' ? { [keys]: stored[keys] } : Object.fromEntries(Object.entries(keys).map(([k,v]) => [k, k in stored ? stored[k] : v])), set: async values => Object.assign(stored, values) } },
    runtime: { getURL: name => `chrome-extension://test/${name}`, getManifest: () => ({ version: '0.2.1' }), onInstalled: { addListener: fn => { events.installed = fn; } }, onStartup: { addListener: fn => { events.startup = fn; } }, onMessage: { addListener: fn => { events.message = fn; } }, sendMessage: async message => { commands.push({ ...message, enabled: stored.enabled }); return { ok: true }; } },
    offscreen: { hasDocument: async () => doc, createDocument: async () => { doc = true; }, closeDocument: async () => { doc = false; } },
    tabs: { query: async () => [], update: async () => {} },
    windows: { create: async ({ url }) => { if (failOpen) { failOpen = false; throw new Error('test tab failure'); } opened.push(url); }, update: async () => {} },
    notifications: { create: async () => {} },
  };
  const context = vm.createContext({ chrome, setTimeout, clearTimeout, AbortSignal, fetch: options.fetch });
  vm.runInContext(source('background.js'), context);
  const message = (message, page = 'popup.html') => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('message response timed out')), 1000);
    const handled = events.message(message, { url: chrome.runtime.getURL(page) }, result => { clearTimeout(timeout); resolve(result); });
    if (!handled) { clearTimeout(timeout); resolve(undefined); }
  });
  return { stored, events, message, commands, opened, context };
}
test('state is local and exposes no collector or binding requirement', async () => {
  const b = background(); const result = await b.message({ type: 'get-state' });
  assert.equal(result.enabled, false); assert.equal('collectorToken' in result, false); assert.equal((await b.message({ type: 'set-listening', enabled: true })).enabled, true);
});
test('extension update preserves local settings and listening', async () => {
  const b = background({ enabled: true, chainMode: 'base', lastOpened: 'saved' }); b.events.installed({ reason: 'update' });
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(b.stored.chainMode, 'base'); assert.equal(b.stored.enabled, true); assert.equal(b.stored.lastOpened, 'saved'); assert(b.commands.some(c => c.type === 'offscreen-start' && c.enabled));
});
test('simultaneous clipboard observations dedupe, then another chain can open', async () => {
  const b = background({ enabled: true, notifications: false, chainMode: 'bsc' });
  await Promise.all(Array.from({ length: 5 }, () => b.message({ type: 'clipboard-text', text: address }, 'offscreen.html'))); assert.equal(b.opened.length, 1);
  await b.message({ type: 'set-chain', chain: 'base' }); await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html'); assert.equal(b.opened.length, 2); assert(b.opened[1].includes('/base/token/'));
});
test('failed navigation is visible and retried', async () => {
  const b = background({ enabled: true, notifications: false }, { failOpen: true }); assert.match((await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html')).error, /test tab failure/); assert.match(b.stored.lastError, /打开 GMGN 失败/); assert.equal((await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html')).matched, true); assert.equal(b.stored.lastError, '');
});
test('parser handles hints, Solana, URLs and rejects partial EVM values', () => {
  const b = background(); const parse = (text, chain = 'auto') => vm.runInContext(`parseClipboard(${JSON.stringify(text)}, ${JSON.stringify(chain)})`, b.context);
  assert.equal(parse(address).chain, 'bsc'); assert.equal(parse('Base CA: ' + address).chain, 'base'); assert.equal(parse('So11111111111111111111111111111111111111112').chain, 'sol'); assert.equal(parse('https://gmgn.ai/base/token/' + address + '?ref=test').address, address); assert.equal(parse('https://gmgn.ai/eth/token/' + address).chain, 'eth'); assert.equal(parse(address + 'a'), null); assert.equal(parse('ordinary text'), null);
});
test('auto detection selects the chain with the most liquidity', async () => {
  const b = background({ enabled: true, notifications: false }, { fetch: async url => ({ ok: true, json: async () => url.includes('geckoterminal') ? { data: [
    { id: 'bsc_pool', attributes: { reserve_in_usd: '12', volume_usd: { h24: '900' } } },
    { id: 'base_pool', attributes: { reserve_in_usd: '2400', volume_usd: { h24: '10' } } },
  ] } : { pairs: null } }) });
  const result = await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html');
  assert.equal(result.matched, true); assert.match(b.opened[0], /\/base\/token\//); assert.match(b.stored.lastResolution, /公开流动性数据/);
});
test('auto detection safely falls back to BSC when sources fail', async () => {
  const b = background({ enabled: true, notifications: false }, { fetch: async () => { throw new Error('offline'); } });
  const result = await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html');
  assert.equal(result.matched, true); assert.match(b.opened[0], /\/bsc\/token\//); assert.match(b.stored.lastResolution, /回退 BSC/);
});
test('offscreen reports errors, recovers, and forwards empty reads', async () => {
  let handler, poll, permitted = false, text = '', sent = []; const input = { value: 'stale', focus() {}, select() {} };
  const context = vm.createContext({ document: { querySelector: () => input, execCommand: () => { if (!permitted) return false; input.value = text; return true; } }, navigator: { clipboard: { readText: async () => { throw new Error('NotAllowedError'); } } }, chrome: { runtime: { onMessage: { addListener: fn => { handler = fn; } }, sendMessage: async m => { sent.push(m); return { matched: false }; } } }, setInterval: fn => { poll = fn; return 1; } });
  vm.runInContext(source('offscreen.js'), context); let ack; handler({ target: 'offscreen', type: 'offscreen-start' }, {}, response => { ack = response; }); await tick(); assert.equal(ack.ok, true); assert.equal(sent[0].type, 'clipboard-error'); permitted = true; text = address; await poll(); assert.equal(sent.at(-1).text, address); text = ''; await poll(); assert.equal(sent.at(-1).text, '');
});
