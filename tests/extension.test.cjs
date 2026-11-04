const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = name => fs.readFileSync(path.join(__dirname, '..', 'extension', name), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const address = '0x1111111111111111111111111111111111111111';
const wallet = '0x78a8d1b74aa51ebb8d085971129cdde527f6e269';
function geckoPool(id, reserve, token) {
  return { id, attributes: { reserve_in_usd: String(reserve), volume_usd: { h24: '10' } }, relationships: { base_token: { data: { id: `${id.split('_')[0]}_${token}` } } } };
}
function liquidFetch(token = address, chain = 'bsc', reserve = 100) {
  return async url => ({ ok: true, json: async () => url.includes('geckoterminal') ? { data: [geckoPool(`${chain}_pool`, reserve, token)] } : { pairs: [] } });
}
function background(initial = {}, options = {}) {
  const stored = { ...initial }, events = {}, opened = [], commands = [];
  let doc = false, failOpen = options.failOpen;
  const chrome = {
    storage: { local: { get: async keys => keys === null ? { ...stored } : typeof keys === 'string' ? { [keys]: stored[keys] } : Object.fromEntries(Object.entries(keys).map(([k,v]) => [k, k in stored ? stored[k] : v])), set: async values => Object.assign(stored, values) } },
    runtime: { getURL: name => `chrome-extension://test/${name}`, getManifest: () => ({ version: '0.2.4' }), onInstalled: { addListener: fn => { events.installed = fn; } }, onStartup: { addListener: fn => { events.startup = fn; } }, onMessage: { addListener: fn => { events.message = fn; } }, sendMessage: async message => { commands.push({ ...message, enabled: stored.enabled }); return { ok: true }; } },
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
test('simultaneous clipboard observations dedupe, then another address can open', async () => {
  const other = '0x2222222222222222222222222222222222222222';
  const b = background({ enabled: true, notifications: false }, { fetch: async url => ({ ok: true, json: async () => url.includes('geckoterminal') ? { data: [
    geckoPool('bsc_pool', 12, address),
    geckoPool('bsc_pool2', 12, other),
  ] } : { pairs: [] } }) });
  await Promise.all(Array.from({ length: 5 }, () => b.message({ type: 'clipboard-text', text: address }, 'offscreen.html'))); assert.equal(b.opened.length, 1);
  await b.message({ type: 'clipboard-text', text: other }, 'offscreen.html'); assert.equal(b.opened.length, 2); assert(b.opened[1].includes(other));
});
test('failed navigation is visible and retried', async () => {
  const b = background({ enabled: true, notifications: false }, { failOpen: true, fetch: liquidFetch() }); assert.match((await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html')).error, /test tab failure/); assert.match(b.stored.lastError, /打开 GMGN 失败/); assert.equal((await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html')).matched, true); assert.equal(b.stored.lastError, '');
});
test('parser handles hints, Solana, URLs and rejects partial EVM values', () => {
  const b = background(); const parse = (text, chain = 'auto') => vm.runInContext(`parseClipboard(${JSON.stringify(text)}, ${JSON.stringify(chain)})`, b.context);
  assert.equal(parse(address).chain, 'bsc'); assert.equal(parse(address).autoDetect, true); assert.equal(parse('Base CA: ' + address).chain, 'base'); assert.equal(parse('Base CA: ' + address).autoDetect, true); assert.equal(parse('So11111111111111111111111111111111111111112').chain, 'sol'); assert.equal(parse('https://gmgn.ai/base/token/' + address + '?ref=test').address, address); assert.equal(parse('https://gmgn.ai/eth/token/' + address).chain, 'eth'); assert.equal(parse(address + 'a'), null); assert.equal(parse('ordinary text'), null);
  assert.equal(parse('12345678912345678912345678912345'), null); assert.equal(parse('ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijk'), null);
});
test('auto detection selects the chain with the most liquidity', async () => {
  const b = background({ enabled: true, notifications: false }, { fetch: async url => ({ ok: true, json: async () => url.includes('geckoterminal') ? { data: [
    geckoPool('bsc_pool', 12, address),
    geckoPool('base_pool', 2400, address),
  ] } : { pairs: null } }) });
  const result = await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html');
  assert.equal(result.matched, true); assert.match(b.opened[0], /\/base\/token\//); assert.match(b.stored.lastResolution, /公开流动性数据/);
});
test('auto detection opens a matched newly indexed pool when reserve is temporarily absent', async () => {
  const b = background({ enabled: true, notifications: false }, { fetch: async url => ({ ok: true, json: async () => url.includes('geckoterminal') ? {
    data: [{ id: 'bsc_pool', attributes: { reserve_in_usd: null, volume_usd: { h24: '120' } }, relationships: { base_token: { data: { id: `bsc_${address}` } } } }]
  } : { pairs: [] } }) });
  const result = await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html');
  assert.equal(result.matched, true); assert.match(b.opened[0], /\/bsc\/token\//);
});
test('auto detection ignores addresses with no token liquidity', async () => {
  const b = background({ enabled: true, notifications: false }, { fetch: async () => ({ ok: true, json: async () => ({ data: [], pairs: [] }) }) });
  const result = await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html');
  assert.equal(result.matched, false); assert.equal(result.ignored, true); assert.equal(b.opened.length, 0); assert.match(b.stored.lastResolution, /未找到可用池/); assert.equal(b.stored.lastError || '', '');
  const again = await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html');
  assert.equal(again.duplicate, true); assert.equal(b.opened.length, 0);
});
test('EVM wallet addresses and chain hints do not open GMGN', async () => {
  const b = background({ enabled: true, notifications: false }, { fetch: async () => ({ ok: true, json: async () => ({ data: [], pairs: [] }) }) });
  const result = await b.message({ type: 'clipboard-text', text: wallet }, 'offscreen.html');
  assert.equal(result.ignored, true); assert.equal(b.opened.length, 0); assert.match(b.stored.lastResolution, /未找到可用池/);
  const hinted = await b.message({ type: 'clipboard-text', text: 'BSC 0x2bb04840c70ba431db98b1a21d70500fd6e276f0' }, 'offscreen.html');
  assert.equal(hinted.ignored, true); assert.equal(b.opened.length, 0);
});
test('auto detection ignores unrelated pools and coupon-like Solana strings', async () => {
  const mint = 'So11111111111111111111111111111111111111112';
  const b = background({ enabled: true, notifications: false }, { fetch: async () => ({ ok: true, json: async () => ({ data: [geckoPool('bsc_pool', 9999, '0x2222222222222222222222222222222222222222')], pairs: [] }) }) });
  const wallet = await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html');
  assert.equal(wallet.ignored, true); assert.equal(b.opened.length, 0);
  const sol = await b.message({ type: 'clipboard-text', text: mint }, 'offscreen.html');
  assert.equal(sol.ignored, true); assert.equal(b.opened.length, 0);
});
test('auto detection opens Solana when that mint has liquidity', async () => {
  const mint = 'So11111111111111111111111111111111111111112';
  const b = background({ enabled: true, notifications: false }, { fetch: async url => ({ ok: true, json: async () => url.includes('geckoterminal') ? { data: [geckoPool('solana_pool', 8800, mint)] } : { pairs: null } }) });
  const result = await b.message({ type: 'clipboard-text', text: mint }, 'offscreen.html');
  assert.equal(result.matched, true); assert.match(b.opened[0], /\/sol\/token\//); assert.match(b.stored.lastResolution, /公开流动性数据/);
});
test('auto detection does not open when market sources fail', async () => {
  const b = background({ enabled: true, notifications: false }, { fetch: async () => { throw new Error('offline'); } });
  const result = await b.message({ type: 'clipboard-text', text: address }, 'offscreen.html');
  assert.equal(result.matched, false); assert.equal(result.ignored, true); assert.equal(b.opened.length, 0); assert.match(b.stored.lastResolution, /行情查询失败.*重试/);
});
test('user-reported Solana mint opens from DexScreener volume without liquidity', async () => {
  const mint = '9uWtQGQciv9ZWXKoVwqSSdVBZ1jwKB2zpfoMNRsrE39w';
  const b = background({ enabled: true }, { fetch: async url => {
    if (url.includes('geckoterminal')) throw new Error('rate limited');
    return { ok: true, json: async () => ({ pairs: [{ chainId: 'solana', dexId: 'pumpfun', baseToken: { address: mint }, volume: { h24: 114380.53 } }] }) };
  } });
  assert.equal((await b.message({ type: 'clipboard-text', text: mint }, 'offscreen.html')).matched, true);
  assert.equal(b.opened[0], `https://gmgn.ai/sol/token/${mint}`);
});
test('failed market queries retry the same clipboard after cooldown', async () => {
  let available = false, calls = 0;
  const b = background({ enabled: true }, { fetch: async url => {
    calls += 1;
    if (!available) throw new Error('offline');
    return liquidFetch()(url);
  } });
  const message = { type: 'clipboard-text', text: address };
  assert.equal((await b.message(message, 'offscreen.html')).ignored, true);
  assert.match(b.stored.lastResolution, /行情查询失败/);
  assert.equal((await b.message(message, 'offscreen.html')).duplicate, true);
  assert.equal(calls, 2);
  available = true;
  b.stored.nextResolutionAt = 0;
  assert.equal((await b.message(message, 'offscreen.html')).matched, true);
  assert.equal(b.opened.length, 1);
});
test('unindexed tokens and ignored state from older versions can recover', async () => {
  let indexed = false;
  const b = background({ enabled: true, lastObserved: `ignored:${address}` }, { fetch: async url => indexed ? liquidFetch()(url) : { ok: true, json: async () => ({ pairs: [] }) } });
  const message = { type: 'clipboard-text', text: address };
  assert.equal((await b.message(message, 'offscreen.html')).ignored, true);
  assert(b.stored.nextResolutionAt > Date.now());
  indexed = true;
  b.stored.nextResolutionAt = 0;
  assert.equal((await b.message(message, 'offscreen.html')).matched, true);
});
test('offscreen reports errors, recovers, and forwards empty reads', async () => {
  let handler, poll, permitted = false, text = '', sent = []; const input = { value: 'stale', focus() {}, select() {} };
  const context = vm.createContext({ document: { querySelector: () => input, execCommand: () => { if (!permitted) return false; input.value = text; return true; } }, navigator: { clipboard: { readText: async () => { throw new Error('NotAllowedError'); } } }, chrome: { runtime: { onMessage: { addListener: fn => { handler = fn; } }, sendMessage: async m => { sent.push(m); return { matched: false }; } } }, setInterval: fn => { poll = fn; return 1; } });
  vm.runInContext(source('offscreen.js'), context); let ack; handler({ target: 'offscreen', type: 'offscreen-start' }, {}, response => { ack = response; }); await tick(); assert.equal(ack.ok, true); assert.equal(sent[0].type, 'clipboard-error'); permitted = true; text = address; await poll(); assert.equal(sent.at(-1).text, address); text = ''; await poll(); assert.equal(sent.at(-1).text, '');
});
