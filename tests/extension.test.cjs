const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = name => fs.readFileSync(path.join(__dirname, '..', 'extension', name), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const address = '0x1111111111111111111111111111111111111111';
function background(initial = {}, options = {}) {
  const stored = { ...initial };
  const events = {};
  const opened = [];
  const commands = [];
  let doc = false;
  let failOpen = options.failOpen;
  const chrome = {
    storage: { local: {
      get: async keys => keys === null ? { ...stored } : typeof keys === 'string' ? { [keys]: stored[keys] } : Object.fromEntries(Object.entries(keys).map(([k,v]) => [k, k in stored ? stored[k] : v])),
      set: async values => { Object.assign(stored, values); },
    } },
    runtime: {
      getURL: name => 'chrome-extension://test/' + name,
      getManifest: () => ({ version: '0.1.4' }),
      onInstalled: { addListener: fn => { events.installed = fn; } },
      onStartup: { addListener: fn => { events.startup = fn; } },
      onMessage: { addListener: fn => { events.message = fn; } },
      sendMessage: async message => { commands.push({ ...message, enabled: stored.enabled }); return { ok: true }; },
    },
    offscreen: { hasDocument: async () => doc, createDocument: async () => { doc = true; }, closeDocument: async () => { doc = false; } },
    tabs: { query: async () => [], update: async () => {} },
    windows: {
      create: async ({ url }) => {
        if (failOpen) { failOpen = false; throw new Error('test tab failure'); }
        await tick();
        opened.push(url);
      },
      update: async () => {},
    },
    notifications: { create: async () => {} },
  };
  const context = vm.createContext({ chrome, setTimeout, clearTimeout, AbortSignal, fetch: () => new Promise(() => {}) });
  vm.runInContext(source('background.js'), context);
  const message = (message, page = 'popup.html') => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('message response timed out')), 1000);
    const handled = events.message(message, { url: chrome.runtime.getURL(page) }, result => { clearTimeout(timeout); resolve(result); });
    if (!handled) { clearTimeout(timeout); resolve(undefined); }
  });
  return { stored, events, message, commands, opened, context };
}
test('bound status reaches popup, private token never does', async () => {
  const b = background({ collectorToken: 'private-test-token', collectorLabel: '测试绑定' });
  const result = await b.message({ type: 'get-state' });
  assert.equal(result.bound, true);
  assert.equal(result.collectorLabel, '测试绑定');
  assert.equal('collectorToken' in result, false);
  assert.equal(await b.message({ type: 'get-state' }, 'content.html'), undefined);
});
test('install/update preserves binding, chain, listening and last navigation', async () => {
  const b = background({ collectorToken: 'private-test-token', enabled: true, chainMode: 'base', lastOpened: 'saved' });
  b.events.installed({ reason: 'update' });
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(b.stored.collectorToken, 'private-test-token');
  assert.equal(b.stored.chainMode, 'base');
  assert.equal(b.stored.enabled, true);
  assert.equal(b.stored.lastOpened, 'saved');
  assert(b.commands.some(c => c.type === 'offscreen-start' && c.enabled));
});
test('enable needs a binding and persists enabled before reading; telemetry cannot block it', async () => {
  const unbound = background();
  assert.match((await unbound.message({ type:'set-listening', enabled:true })).error, /绑定/);
  const b = background({collectorToken:'test'});
  const result = await b.message({ type:'set-listening', enabled:true });
  assert.equal(result.enabled, true);
  assert(b.commands.every(c => c.enabled));
});
test('simultaneous clipboard observations open once, same address on another chain can open', async () => {
  const b = background({enabled:true, collectorToken:'test', notifications:false, chainMode:'bsc'});
  await Promise.all(Array.from({length:5},()=>b.message({type:'clipboard-text',text:address}, 'offscreen.html')));
  assert.equal(b.opened.length, 1);
  await b.message({type:'set-chain',chain:'base'});
  await b.message({type:'clipboard-text',text:address}, 'offscreen.html');
  assert.equal(b.opened.length, 2);
  assert(b.opened[1].includes('/base/token/'));
  await b.message({type:'clipboard-text',text:'ordinary text'}, 'offscreen.html');
  await b.message({type:'clipboard-text',text:address}, 'offscreen.html');
  assert.equal(b.opened.length, 3);
});
test('failed navigation is visible and retried on the next clipboard read', async () => {
  const b = background({enabled:true,collectorToken:'test',notifications:false}, {failOpen:true});
  assert.match((await b.message({type:'clipboard-text',text:address},'offscreen.html')).error, /test tab failure/);
  assert.match(b.stored.lastError, /打开 GMGN 失败/);
  assert.equal((await b.message({type:'clipboard-text',text:address},'offscreen.html')).matched, true);
  assert.equal(b.stored.lastError, '');
  assert.equal(b.opened.length, 1);
});
test('disabled listener ignores clipboard messages, unknown/offscreen messages do not hold response ports', async () => {
  const b = background({collectorToken:'test'});
  assert.equal((await b.message({type:'clipboard-text',text:address},'offscreen.html')).ignored, true);
  assert.equal(await b.message({target:'offscreen',type:'offscreen-start'}), undefined);
  assert.equal(await b.message({type:'unknown'}), undefined);
});
test('parser handles chain hints, Solana, GMGN URL, rejects partial EVM addresses', () => {
  const b = background();
  const parse = (text, chain='auto') => vm.runInContext(`parseClipboard(${JSON.stringify(text)}, ${JSON.stringify(chain)})`,b.context);
  assert.equal(parse(address).chain, 'bsc');
  assert.equal(parse('Base CA: '+address).chain, 'base');
  assert.equal(parse('So11111111111111111111111111111111111111112').chain, 'sol');
  assert.equal(parse('https://gmgn.ai/base/token/'+address+'?ref=test').address, address);
  assert.equal(parse(address+'a'), null);
  assert.equal(parse('not an address'), null);
});
test('offscreen reports both paste/API failure and recovers; empty reads reach background', async () => {
  let handler;
  let poll;
  let permitted = false;
  let text = '';
  const sent = [];
  const input = {value:'stale',focus(){},select(){}};
  const context = vm.createContext({
    document:{querySelector:()=>input,execCommand:()=>{if(!permitted)return false;input.value=text;return true;}},
    navigator:{clipboard:{readText:async()=>{throw new Error('NotAllowedError')}}},
    chrome:{runtime:{onMessage:{addListener:fn=>{handler=fn;}},sendMessage:async m=>{sent.push(m);return {matched:false};}}},
    setInterval:fn=>{poll=fn;return 1;},
  });
  vm.runInContext(source('offscreen.js'),context);
  let ack;
  handler({target:'offscreen',type:'offscreen-start'},{},r=>{ack=r;});
  await tick();
  assert.equal(ack.ok,true);
  assert.equal(sent[0].type,'clipboard-error');
  permitted=true;
  text=address;
  await poll();
  assert.equal(sent.at(-1).text,address);
  text='';
  await poll();
  assert.equal(sent.at(-1).text,'');
});
