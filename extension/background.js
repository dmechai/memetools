const API_BASE = 'https://meme.dmechai.com';
const DEFAULTS = { enabled: false, chainMode: 'auto', reuseTab: true, notifications: true, lastClipboard: '', lastOpened: '', lastError: '' };

chrome.runtime.onInstalled.addListener(() => chrome.storage.local.set(DEFAULTS));
chrome.runtime.onStartup.addListener(async () => {
  const current = await state();
  if (current.enabled && (await chrome.storage.local.get('collectorToken')).collectorToken) {
    try { await ensureOffscreen(); await chrome.runtime.sendMessage({ type: 'offscreen-start' }); } catch (_) { /* popup can restart it after browser policy changes */ }
  }
});

async function state() { return { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) }; }
async function authHeaders() {
  const { collectorToken } = await chrome.storage.local.get('collectorToken');
  return collectorToken ? { Authorization: `Bearer ${collectorToken}` } : {};
}
async function postEvent(eventType, payload = {}) {
  try { await fetch(`${API_BASE}/api/extension/events`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await authHeaders()) }, body: JSON.stringify({ event_type: eventType, ...payload }) }); } catch (_) { /* offline is safe; local navigation still works */ }
}
async function ensureOffscreen() {
  if (!chrome.offscreen) throw new Error('当前浏览器不支持 Offscreen 剪贴板监听');
  const exists = await chrome.offscreen.hasDocument();
  if (!exists) await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['CLIPBOARD'], justification: '在用户主动开启后读取复制的合约地址' });
}
async function closeOffscreen() {
  if (chrome.offscreen && await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
}
async function setListening(enabled) {
  if (enabled) { await ensureOffscreen(); await chrome.runtime.sendMessage({ type: 'offscreen-start' }).catch(() => {}); await postEvent('listener_started'); }
  else { await chrome.runtime.sendMessage({ type: 'offscreen-stop' }).catch(() => {}); await closeOffscreen(); await postEvent('listener_stopped'); }
  await chrome.storage.local.set({ enabled });
  return { enabled };
}

function parseClipboard(text, chainMode) {
  const normalized = String(text || '').trim();
  const gmgn = normalized.match(/https?:\/\/(?:www\.)?gmgn\.ai\/([a-z0-9_-]+)\/token\/([^\s/?#]+)/i);
  if (gmgn) return { chain: normalizeChain(gmgn[1]), address: gmgn[2], url: normalized };
  const evm = normalized.match(/0x[a-fA-F0-9]{40}/);
  const sol = normalized.match(/(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/);
  const lower = normalized.toLowerCase();
  const hinted = lower.includes('solana') || /\bsol\b/.test(lower) ? 'sol' : lower.includes('binance') || /\bbsc\b/.test(lower) ? 'bsc' : lower.includes('base') ? 'base' : lower.includes('robinhood') || /\brhood\b/.test(lower) ? 'robinhood' : null;
  if (sol && !evm) return { chain: 'sol', address: sol[0] };
  if (evm) return { chain: normalizeChain(hinted || (chainMode === 'auto' ? 'bsc' : chainMode) || 'bsc'), address: evm[0] };
  return null;
}
function normalizeChain(chain) { return ['auto', 'sol', 'bsc', 'base', 'robinhood'].includes(String(chain).toLowerCase()) ? String(chain).toLowerCase() : 'auto'; }
function gmgnUrl(result) { return `https://gmgn.ai/${normalizeChain(result.chain)}/token/${encodeURIComponent(result.address)}`; }

async function openGmgn(result) {
  const url = gmgnUrl(result);
  const current = await state();
  const tabs = current.reuseTab ? await chrome.tabs.query({ url: ['https://gmgn.ai/*', 'https://www.gmgn.ai/*'] }) : [];
  const target = tabs.find(tab => tab.active) || tabs.find(tab => tab.windowId);
  if (target?.id) await chrome.tabs.update(target.id, { url, active: true });
  else await chrome.windows.create({ url, focused: true, type: 'normal' });
  await chrome.storage.local.set({ lastClipboard: result.address, lastOpened: url });
  if (current.notifications && chrome.notifications) {
    chrome.notifications.create(`meme-${Date.now()}`, { type: 'basic', iconUrl: 'icon.svg', title: 'Meme → GMGN', message: `${result.chain.toUpperCase()} 地址已定位` }).catch(() => {});
  }
  await postEvent('redirect', { chain: result.chain, address: result.address });
  return { url, reused: Boolean(target?.id) };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message.type === 'get-state') return sendResponse(await state());
    if (message.type === 'set-listening') return sendResponse(await setListening(Boolean(message.enabled)));
    if (message.type === 'clipboard-text') {
      const current = await state();
      const { collectorToken } = await chrome.storage.local.get('collectorToken');
      if (!current.enabled || !collectorToken) return sendResponse({ matched: false, ignored: true });
      const result = parseClipboard(message.text, current.chainMode);
      if (!result || result.address === current.lastClipboard) return sendResponse({ matched: false });
      return sendResponse({ matched: true, ...(await openGmgn(result)) });
    }
    if (message.type === 'clipboard-error') {
      await chrome.storage.local.set({ lastError: `剪贴板权限未生效：${String(message.message || '请使用网页复制事件')}` });
      await postEvent('permission_error');
      return sendResponse({ recorded: true });
    }
    if (message.type === 'set-chain') { await chrome.storage.local.set({ chainMode: normalizeChain(message.chain) }); return sendResponse({ chainMode: normalizeChain(message.chain) }); }
    if (message.type === 'set-setting' && ['reuseTab', 'notifications'].includes(message.key)) { await chrome.storage.local.set({ [message.key]: Boolean(message.value) }); return sendResponse({ [message.key]: Boolean(message.value) }); }
    if (message.type === 'open-address') { const result = parseClipboard(message.text, message.chain || 'bsc'); if (!result) return sendResponse({ matched: false }); return sendResponse({ matched: true, ...(await openGmgn(result)) }); }
  })().catch(error => sendResponse({ error: error.message }));
  return true;
});
