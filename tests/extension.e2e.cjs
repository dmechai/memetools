// Run in the QA container with a real X clipboard and an isolated API (README).
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const extension = process.env.EXTENSION_DIR || '/extension';
const api = process.env.TEST_API || 'http://127.0.0.1:18998';
const profile = '/tmp/meme-e2e-profile';
const ca = digit => `0x${digit.repeat(40)}`;
const gmgn = (address, chain = 'base') => `https://gmgn.ai/${chain}/token/${address}`;
async function until(read, predicate, label, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await read();
    if (predicate(result)) return result;
    await delay(100);
  }
  throw new Error(`Timed out: ${label}`);
}
function systemCopy(text) {
  const result = spawnSync('xclip', ['-selection', 'clipboard', '-in'], { input: text, stdio: ['pipe', 'ignore', 'ignore'] });
  assert.equal(result.status, 0, 'xclip writes the real OS clipboard');
}
(async () => {
  // Direct Xvfb invocation avoids xvfb-run/xauth hangs in this QA image.
  const xvfb = spawn('Xvfb', [':93', '-screen', '0', '1280x800x24', '-ac', '-nolisten', 'tcp'], { stdio: 'ignore' });
  process.env.DISPLAY = ':93';
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<title>CA clipboard fixture</title><textarea id="ca"></textarea><button id="copy">复制 CA</button><script>document.querySelector("#copy").onclick=()=>navigator.clipboard.writeText(document.querySelector("#ca").value)</script>');
  });
  await new Promise(resolve => server.listen(19000, '127.0.0.1', resolve));
  let context;
  let collector;
  let worker;
  let id;
  const errors = [];
  async function launch() {
    context = await chromium.launchPersistentContext(profile, {
      headless: false, timeout: 15000,
      args: ['--no-sandbox', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    context.setDefaultTimeout(10000);
    const manager = await context.newPage();
    await manager.goto('chrome://extensions');
    await manager.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
    await manager.close();
    // Use the real isolated FastAPI binding endpoint, with no production data.
    await context.route('https://meme.dmechai.com/api/extension/**', async route => {
      const response = await route.fetch({ url: api + new URL(route.request().url()).pathname });
      await route.fulfill({ response });
    });
    context.on('page', p => p.on('pageerror', e => {
      if (p.url().startsWith('chrome-extension://') || p.url().startsWith('http://127.0.0.1:19000')) errors.push({url:p.url(), error:e.message});
    }));
    worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 10000 });
    id = new URL(worker.url()).host;
  }
  const getState = () => worker.evaluate(() => chrome.storage.local.get(['enabled', 'collectorLabel', 'chainMode', 'reuseTab', 'lastOpened', 'clipboardStatus', 'lastReadAt', 'lastError', 'lastObserved']));
  const getTabs = () => worker.evaluate(() => chrome.tabs.query({}));
  async function popup() {
    const p = await context.newPage();
    await p.goto(`chrome-extension://${id}/popup.html`);
    return p;
  }
  async function expectNavigation(address, chain = 'base') {
    const url = gmgn(address, chain);
    await until(async () => worker.evaluate(async () => (await chrome.tabs.query({})).map(t => t.url)), tabs => tabs.includes(url), 'tab navigates to ' + url);
    await until(getState, s => s.lastOpened === url && !s.lastError, 'successful redirect stored');
  }
  try {
    await until(async () => fs.existsSync('/tmp/.X11-unix/X93'), Boolean, 'X display ready');
    systemCopy('');
    await launch();
    const response = await fetch(api + '/api/admin/collectors', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-meme-external-auth': 'cloudflare' },
      body: JSON.stringify({ label: '隔离浏览器测试' }),
    });
    assert(response.ok);
    collector = await response.json();
    let p = await popup();
    await p.locator('#code').fill(collector.code);
    await p.locator('#bind').click();
    await p.locator('#main-view').waitFor({ state: 'visible' });
    const visibleState = await p.evaluate(() => chrome.runtime.sendMessage({ type: 'get-state' }));
    assert.equal(visibleState.bound, true);
    assert.equal('collectorToken' in visibleState, false);
    await p.locator('#chain').selectOption('base');
    await p.locator('#reuse').uncheck();
    await until(getState, s => s.chainMode === 'base' && !s.reuseTab, 'settings saved');
    console.log('PASS real binding exposes bound status, settings persist');

    systemCopy(ca('1'));
    await p.locator('#toggle').click();
    await expectNavigation(ca('1'));
    await until(getState, s => s.clipboardStatus === 'ready' && s.lastReadAt > 0, 'real clipboard read confirmed');
    await p.close();
    const baseline = (await getTabs()).length;
    await delay(2200);
    assert.equal((await getTabs()).length, baseline, 'stable clipboard must not open duplicates');
    console.log('PASS current OS clipboard on enable; no repeated windows');

    systemCopy(ca('2'));
    await expectNavigation(ca('2'));
    console.log('PASS external desktop clipboard with popup closed (xclip)');

    const source = await context.newPage();
    await source.goto('http://127.0.0.1:19000/');
    await source.locator('#ca').fill(ca('3'));
    await source.locator('#copy').click();
    await expectNavigation(ca('3'));
    console.log('PASS website navigator.clipboard.writeText copy button');

    await source.bringToFront();
    await source.locator('#ca').fill(ca('4'));
    await source.locator('#ca').selectText();
    await source.keyboard.press('Control+C');
    await expectNavigation(ca('4'));
    console.log('PASS actual Ctrl+C from textarea');

    systemCopy('普通文本');
    await until(getState, s => s.lastObserved === '', 'non-CA clipboard observed');
    await delay(300);
    const beforeRepeat = (await getTabs()).length;
    systemCopy(ca('4'));
    await until(getTabs, tabs => tabs.length === beforeRepeat + 1, 'same CA after other text opens again');
    await delay(1500);
    assert.equal((await getTabs()).length, beforeRepeat + 1);
    console.log('PASS consecutive duplicates suppressed; CA after other text can reopen');

    p = await popup();
    await p.locator('#reuse').check();
    await p.locator('#chain').selectOption('bsc');
    const tabCount = (await worker.evaluate(() => chrome.tabs.query({}))).length;
    systemCopy(ca('5'));
    await expectNavigation(ca('5'), 'bsc');
    assert.equal((await worker.evaluate(() => chrome.tabs.query({}))).length, tabCount);
    console.log('PASS EVM chain selection and existing GMGN tab reuse');

    systemCopy('So11111111111111111111111111111111111111112');
    await expectNavigation('So11111111111111111111111111111111111111112', 'sol');
    console.log('PASS Solana CA');

    await p.bringToFront();
    await p.locator('#toggle').click();
    await until(getState, s => !s.enabled, 'pause saved');
    await delay(300);
    const beforePause = (await getTabs()).map(t => t.url);
    systemCopy(ca('6'));
    await delay(1800);
    assert.deepEqual((await getTabs()).map(t => t.url), beforePause);
    assert.equal(await worker.evaluate(() => chrome.offscreen.hasDocument()), false);
    await p.locator('#toggle').click();
    await expectNavigation(ca('6'), 'bsc');
    console.log('PASS pause closes reader and resume reads current clipboard');

    await p.close();
    await context.close();
    context = null;
    await launch();
    assert.equal((await getState()).chainMode, 'bsc');
    assert.equal((await getState()).enabled, true);
    systemCopy(ca('7'));
    await expectNavigation(ca('7'), 'bsc');
    p = await popup();
    await p.locator('#main-view').waitFor({ state: 'visible' });
    await p.close();
    console.log('PASS browser restart preserves binding, settings, and listening');

    // Simulate extension reload with its existing profile (real onInstalled).
    p = await popup();
    await p.evaluate(() => setTimeout(() => chrome.runtime.reload(), 50));
    await delay(1000);
    worker = context.serviceWorkers().find(w => w.url().endsWith('/background.js')) || await context.waitForEvent('serviceworker', {timeout:10000});
    assert.equal((await getState()).enabled, true);
    assert.equal((await getState()).chainMode, 'bsc');
    systemCopy(ca('8'));
    await expectNavigation(ca('8'), 'bsc');
    const reopened = await popup();
    await reopened.locator('#main-view').waitFor({ state: 'visible' });
    console.log('PASS extension reload preserves binding and resumes actual clipboard reads');
    assert.deepEqual(errors, []);
    fs.mkdirSync('/results', { recursive: true });
    await reopened.locator('main').screenshot({path:'/results/popup.png'});
    console.log('PASS no uncaught extension/fixture errors; screenshot /results/popup.png');
  } finally {
    if (context) await context.close();
    server.close();
    xvfb.kill();
    if (collector) await fetch(api + '/api/admin/collectors/' + collector.id, {method:'DELETE',headers:{'x-meme-external-auth':'cloudflare'}});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
