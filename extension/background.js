const API_BASE = 'https://meme.dmechai.com';
const DEFAULTS = {
  enabled: false, chainMode: 'auto', reuseTab: true, notifications: true,
  collectorToken: '', collectorLabel: '', lastClipboard: '', lastOpened: '',
  lastError: '', lastReadAt: 0, clipboardStatus: 'idle', lastObserved: '',
};
let creatingOffscreen;
let clipboardQueue = Promise.resolve();
let listenerQueue = Promise.resolve();

async function state() { return chrome.storage.local.get(DEFAULTS); }
async function publicState() {
  const { collectorToken, ...current } = await state();
  return { ...current, bound: Boolean(collectorToken), version: chrome.runtime.getManifest().version };
}
async function postEvent(eventType, payload = {}) {
  try {
    const { collectorToken } = await state();
    if (!collectorToken) return;
    await fetch(`${API_BASE}/api/extension/events`, {
      method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${collectorToken}` },
      body: JSON.stringify({ event_type: eventType, ...payload }),
    });
  } catch (_) { /* Reporting must never block local navigation. */ }
}
async function ensureOffscreen() {
  if (!chrome.offscreen) throw new Error('请使用 Chrome / Edge 109 或更新版本');
  if (creatingOffscreen) return creatingOffscreen;
  creatingOffscreen = (async () => {
    if (!await chrome.offscreen.hasDocument()) {
      await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['CLIPBOARD'], justification: '在用户主动开启后读取复制的合约地址' });
    }
  })();
  try { await creatingOffscreen; } finally { creatingOffscreen = null; }
}
async function offscreenCommand(type) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await chrome.runtime.sendMessage({ target: 'offscreen', type });
      if (!response?.ok) throw new Error('剪贴板读取页面未就绪');
      return;
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}
async function setListening(enabled, restoring = false) {
  if (enabled) {
    const current = await state();
    if (!current.collectorToken) throw new Error('请先绑定采集码');
    // The first read can arrive before the start command returns.
    await chrome.storage.local.set({ enabled: true, lastError: '', ...(restoring ? {} : { lastObserved: '', clipboardStatus: 'starting' }) });
    try {
      await ensureOffscreen();
      await offscreenCommand('offscreen-start');
    } catch (error) {
      await chrome.storage.local.set({ enabled: false, clipboardStatus: 'error', lastError: error.message });
      throw error;
    }
  } else {
    await chrome.storage.local.set({ enabled: false, clipboardStatus: 'idle', lastError: '' });
    if (chrome.offscreen && await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
  }
  if (!restoring) void postEvent(enabled ? 'listener_started' : 'listener_stopped');
  return { enabled };
}
function queueListening(enabled, restoring = false) {
  const result = listenerQueue.then(() => setListening(enabled, restoring));
  listenerQueue = result.catch(() => {});
  return result;
}
async function restoreListening() {
  const current = await state();
  if (current.enabled && current.collectorToken) await queueListening(true, true);
}
// Never overwrite existing binding/settings on an extension update or reload.
chrome.runtime.onInstalled.addListener(() => {
  (async () => {
    const saved = await chrome.storage.local.get(null);
    const missing = Object.fromEntries(Object.entries(DEFAULTS).filter(([key]) => !(key in saved)));
    if (Object.keys(missing).length) await chrome.storage.local.set(missing);
    await restoreListening();
  })().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => { restoreListening().catch(() => {}); });

function parseClipboard(text, chainMode) {
  const normalized = String(text || '').trim();
  const gmgn = normalized.match(/https?:\/\/(?:www\.)?gmgn\.ai\/(sol|bsc|base|robinhood)\/token\/([1-9A-HJ-NP-Za-km-z]{32,44}|0x[a-fA-F0-9]{40})(?=[\s/?#]|$)/i);
  if (gmgn) return { chain: normalizeChain(gmgn[1]), address: gmgn[2] };
  const evm = normalized.match(/(?<![A-Za-z0-9])0x[a-fA-F0-9]{40}(?![A-Za-z0-9])/);
  const sol = normalized.match(/(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/);
  const lower = normalized.toLowerCase();
  const hinted = lower.includes('binance') || /\bbsc\b/.test(lower) ? 'bsc' : /\bbase\b/.test(lower) ? 'base' : lower.includes('robinhood') || /\brhood\b/.test(lower) ? 'robinhood' : null;
  if (sol && !evm) return { chain: 'sol', address: sol[0] };
  if (evm) return { chain: hinted || (['bsc', 'base', 'robinhood'].includes(chainMode) ? chainMode : 'bsc'), address: evm[0] };
  return null;
}
function normalizeChain(chain) { return ['auto', 'sol', 'bsc', 'base', 'robinhood'].includes(String(chain).toLowerCase()) ? String(chain).toLowerCase() : 'auto'; }
function gmgnUrl(result) { return `https://gmgn.ai/${result.chain}/token/${encodeURIComponent(result.address)}`; }
async function openGmgn(result) {
  const url = gmgnUrl(result);
  const current = await state();
  const tabs = current.reuseTab ? await chrome.tabs.query({ url: ['https://gmgn.ai/*', 'https://www.gmgn.ai/*'] }) : [];
  const target = tabs.find(tab => tab.active) || tabs[0];
  if (target?.id) {
    await chrome.tabs.update(target.id, { url, active: true });
    await chrome.windows.update(target.windowId, { focused: true });
  } else await chrome.windows.create({ url, focused: true, type: 'normal' });
  await chrome.storage.local.set({ lastClipboard: result.address, lastOpened: url, lastObserved: url });
  if (current.notifications && chrome.notifications) {
    chrome.notifications.create(`meme-${Date.now()}`, { type: 'basic', iconUrl: 'icon.png', title: 'Meme → GMGN', message: `${result.chain.toUpperCase()} 地址已定位` }).catch(() => {});
  }
  void postEvent('redirect', { chain: result.chain, address: result.address });
  return { url, reused: Boolean(target?.id) };
}
async function handleClipboard(message) {
  const current = await state();
  if (!current.enabled || !current.collectorToken) return { matched: false, ignored: true };
  const result = parseClipboard(message.text, current.chainMode);
  await chrome.storage.local.set({ lastReadAt: Date.now(), clipboardStatus: 'ready', lastError: '' });
  if (!result) {
    await chrome.storage.local.set({ lastObserved: '' });
    return { matched: false };
  }
  if (gmgnUrl(result) === current.lastObserved) return { matched: false, duplicate: true };
  try { return { matched: true, ...(await openGmgn(result)) }; }
  catch (error) {
    await chrome.storage.local.set({ lastError: `已读到 CA，但打开 GMGN 失败：${error.message}` });
    throw error;
  }
}
function queueClipboard(message) {
  const result = clipboardQueue.then(() => handleClipboard(message));
  clipboardQueue = result.catch(() => {});
  return result;
}
const HANDLED = new Set(['get-state', 'set-listening', 'clipboard-text', 'clipboard-error', 'clipboard-check', 'set-chain', 'set-setting', 'open-address']);
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target === 'offscreen' || !HANDLED.has(message.type)) return false;
  const fromOffscreen = sender.url === chrome.runtime.getURL('offscreen.html');
  const fromPopup = sender.url === chrome.runtime.getURL('popup.html');
  // Content scripts may request a fresh read, but cannot access the binding
  // token, change settings, or submit guessed/synthetic clipboard text.
  if (!fromPopup && !fromOffscreen && message.type !== 'clipboard-check') return false;
  (async () => {
    if (message.type === 'get-state') {
      // A reader failure should still leave the bound settings UI reachable.
      await restoreListening().catch(() => {});
      return publicState();
    }
    if (message.type === 'set-listening') return queueListening(Boolean(message.enabled));
    if (message.type === 'clipboard-text') return queueClipboard(message);
    if (message.type === 'clipboard-check') {
      const current = await state();
      if (current.enabled && current.collectorToken) {
        await ensureOffscreen();
        await offscreenCommand('offscreen-start');
      }
      return { ok: true };
    }
    if (message.type === 'clipboard-error') {
      const current = await state();
      if (!current.enabled) return { ignored: true };
      const error = `剪贴板读取失败：${String(message.message || '请检查扩展权限')}`;
      await chrome.storage.local.set({ clipboardStatus: 'error', lastError: error });
      if (current.lastError !== error) void postEvent('permission_error');
      return { recorded: true };
    }
    if (message.type === 'set-chain') {
      const chainMode = normalizeChain(message.chain);
      await chrome.storage.local.set({ chainMode });
      return { chainMode };
    }
    if (message.type === 'set-setting' && ['reuseTab', 'notifications'].includes(message.key)) {
      await chrome.storage.local.set({ [message.key]: Boolean(message.value) });
      return { [message.key]: Boolean(message.value) };
    }
    if (message.type === 'open-address') {
      const current = await state();
      if (!current.collectorToken) throw new Error('请先绑定采集码');
      const result = parseClipboard(message.text, current.chainMode);
      return result ? { matched: true, ...(await openGmgn(result)) } : { matched: false };
    }
  })().then(sendResponse, error => sendResponse({ error: error.message }));
  return true;
});
