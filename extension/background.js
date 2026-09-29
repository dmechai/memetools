const DEFAULTS = {
  enabled: false,
  chainMode: 'auto',
  reuseTab: true,
  notifications: true,
  lastClipboard: '',
  lastOpened: '',
  lastError: '',
  lastReadAt: 0,
  clipboardStatus: 'idle',
  lastResolution: '',
  lastObserved: '',
};
let creatingOffscreen;
let clipboardQueue = Promise.resolve();
let listenerQueue = Promise.resolve();

async function state() { return chrome.storage.local.get(DEFAULTS); }
async function publicState() { return { ...(await state()), version: chrome.runtime.getManifest().version }; }

async function ensureOffscreen() {
  if (!chrome.offscreen) throw new Error('请使用 Chrome / Edge 109 或更新版本');
  if (creatingOffscreen) return creatingOffscreen;
  creatingOffscreen = (async () => {
    if (!await chrome.offscreen.hasDocument()) {
      await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['CLIPBOARD'], justification: '在用户主动开启后读取剪贴板中的合约地址' });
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
  return { enabled };
}
function queueListening(enabled, restoring = false) {
  const result = listenerQueue.then(() => setListening(enabled, restoring));
  listenerQueue = result.catch(() => {});
  return result;
}
async function restoreListening() {
  const current = await state();
  if (current.enabled) await queueListening(true, true);
}
chrome.runtime.onInstalled.addListener(() => {
  (async () => {
    const saved = await chrome.storage.local.get(null);
    const missing = Object.fromEntries(Object.entries(DEFAULTS).filter(([key]) => !(key in saved)));
    if (Object.keys(missing).length) await chrome.storage.local.set(missing);
    await restoreListening();
  })().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => { restoreListening().catch(() => {}); });

function normalizeChain(chain) {
  const value = String(chain || '').toLowerCase();
  if (value === 'ethereum') return 'eth';
  return ['auto', 'sol', 'bsc', 'base', 'eth', 'robinhood'].includes(value) ? value : 'auto';
}
function parseClipboard(text, chainMode) {
  const normalized = String(text || '').trim();
  const gmgn = normalized.match(/https?:\/\/(?:www\.)?gmgn\.ai\/(sol|bsc|base|eth|ethereum|robinhood)\/token\/([1-9A-HJ-NP-Za-km-z]{32,44}|0x[a-fA-F0-9]{40})(?=[\s/?#]|$)/i);
  if (gmgn) return { chain: normalizeChain(gmgn[1]), address: gmgn[2] };
  const evm = normalized.match(/(?<![A-Za-z0-9])0x[a-fA-F0-9]{40}(?![A-Za-z0-9])/);
  const sol = normalized.match(/(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/);
  const lower = normalized.toLowerCase();
  const hinted = lower.includes('binance') || /\bbsc\b/.test(lower) ? 'bsc' : /\bbase\b/.test(lower) ? 'base' : lower.includes('ethereum') || /\beth\b/.test(lower) ? 'eth' : lower.includes('robinhood') || /\brhood\b/.test(lower) ? 'robinhood' : null;
  if (sol && !evm) return { chain: 'sol', address: sol[0] };
  if (evm) return { chain: hinted || (['bsc', 'base', 'eth', 'robinhood'].includes(chainMode) ? chainMode : 'bsc'), address: evm[0], autoDetect: !hinted && chainMode === 'auto' };
  return null;
}
function gmgnUrl(result) { return `https://gmgn.ai/${result.chain}/token/${encodeURIComponent(result.address)}`; }
function numeric(value) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; }
function poolScore(pool, chain) {
  const attributes = pool?.attributes || pool || {};
  const volume = attributes.volume_usd;
  return {
    chain,
    liquidity: numeric(attributes.reserve_in_usd ?? attributes.liquidity?.usd ?? attributes.liquidity_usd),
    volume: numeric(typeof volume === 'object' ? volume?.h24 : volume ?? attributes.volume24h),
  };
}
function resolutionCandidates(payload, address = '') {
  const data = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.pairs) ? payload.pairs : Array.isArray(payload) ? payload : [];
  const candidates = [];
  const target = String(address).toLowerCase();
  for (const item of data) {
    const relationships = item?.relationships || {};
    const relationshipIds = [relationships.base_token?.data?.id, relationships.quote_token?.data?.id].filter(Boolean).map(value => String(value).toLowerCase());
    const tokenAddresses = [item?.baseToken?.address, item?.quoteToken?.address].filter(Boolean).map(value => String(value).toLowerCase());
    if (target && (relationshipIds.length || tokenAddresses.length) && !relationshipIds.some(value => value.endsWith(`_${target}`) || value === target) && !tokenAddresses.includes(target)) continue;
    const rawChain = item?.attributes?.network_id || item?.chainId || String(item?.id || '').split('_')[0];
    const chain = normalizeChain(rawChain);
    if (!['bsc', 'base', 'eth', 'robinhood'].includes(chain)) continue;
    const scored = poolScore(item, chain);
    if (scored.liquidity > 0) candidates.push(scored);
  }
  return candidates;
}
async function fetchJson(url, timeout = 2200) {
  if (typeof fetch !== 'function') throw new Error('行情查询不可用');
  let timer;
  try {
    const response = await Promise.race([
      fetch(url, { headers: { Accept: 'application/json' } }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('行情查询超时')), timeout); }),
    ]);
    if (!response.ok) throw new Error(`行情查询失败（${response.status}）`);
    return response.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function resolveEvmChain(address) {
  const encoded = encodeURIComponent(address);
  const urls = [
    `https://api.geckoterminal.com/api/v2/search/pools?query=${encoded}`,
    `https://api.dexscreener.com/latest/dex/tokens/${encoded}`,
  ];
  const responses = await Promise.allSettled(urls.map(url => fetchJson(url)));
  const candidates = responses.flatMap(result => result.status === 'fulfilled' ? resolutionCandidates(result.value, address) : []);
  candidates.sort((a, b) => b.liquidity - a.liquidity || b.volume - a.volume);
  const selected = candidates[0];
  return selected ? { chain: selected.chain, source: '公开流动性数据', liquidity: selected.liquidity } : { chain: 'bsc', source: '无可用池，回退 BSC', liquidity: 0 };
}
async function openGmgn(result) {
  const url = gmgnUrl(result);
  const current = await state();
  const tabs = current.reuseTab ? await chrome.tabs.query({ url: ['https://gmgn.ai/*', 'https://www.gmgn.ai/*'] }) : [];
  const target = tabs.find(tab => tab.active) || tabs[0];
  if (target?.id) {
    await chrome.tabs.update(target.id, { url, active: true });
    await chrome.windows.update(target.windowId, { focused: true });
  } else await chrome.windows.create({ url, focused: true, type: 'normal' });
  await chrome.storage.local.set({ lastClipboard: result.address, lastOpened: url, lastObserved: url, lastResolution: result.resolution || '', clipboardStatus: 'ready' });
  if (current.notifications && chrome.notifications) chrome.notifications.create(`meme-${Date.now()}`, { type: 'basic', iconUrl: 'icon.png', title: 'Meme Toolkit', message: `${result.chain.toUpperCase()} 地址已定位` }).catch(() => {});
  return { url, reused: Boolean(target?.id) };
}
async function handleClipboard(message) {
  const current = await state();
  if (!current.enabled) return { matched: false, ignored: true };
  const result = parseClipboard(message.text, current.chainMode);
  await chrome.storage.local.set({ lastReadAt: Date.now(), clipboardStatus: 'ready', lastError: '' });
  if (!result) {
    await chrome.storage.local.set({ lastObserved: '' });
    return { matched: false };
  }
  try {
    if (result.autoDetect) {
      await chrome.storage.local.set({ clipboardStatus: 'resolving', lastResolution: '正在检测有流动性的链…' });
      const resolved = await resolveEvmChain(result.address);
      result.chain = resolved.chain;
      result.resolution = `${resolved.source}${resolved.liquidity ? `（$${Math.round(resolved.liquidity).toLocaleString()} 流动性）` : ''}`;
    }
    if (gmgnUrl(result) === current.lastObserved) return { matched: false, duplicate: true };
    return { matched: true, ...(await openGmgn(result)) };
  }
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
  if (!fromPopup && !fromOffscreen && message.type !== 'clipboard-check') return false;
  (async () => {
    if (message.type === 'get-state') { await restoreListening().catch(() => {}); return publicState(); }
    if (message.type === 'set-listening') return queueListening(Boolean(message.enabled));
    if (message.type === 'clipboard-text') return queueClipboard(message);
    if (message.type === 'clipboard-check') {
      const current = await state();
      if (current.enabled) { await ensureOffscreen(); await offscreenCommand('offscreen-start'); }
      return { ok: true };
    }
    if (message.type === 'clipboard-error') {
      if (!(await state()).enabled) return { ignored: true };
      const error = `剪贴板读取失败：${String(message.message || '请检查扩展权限')}`;
      await chrome.storage.local.set({ clipboardStatus: 'error', lastError: error });
      return { recorded: true };
    }
    if (message.type === 'set-chain') { const chainMode = normalizeChain(message.chain); await chrome.storage.local.set({ chainMode }); return { chainMode }; }
    if (message.type === 'set-setting' && ['reuseTab', 'notifications'].includes(message.key)) { await chrome.storage.local.set({ [message.key]: Boolean(message.value) }); return { [message.key]: Boolean(message.value) }; }
    if (message.type === 'open-address') {
      const result = parseClipboard(message.text, (await state()).chainMode);
      if (!result) return { matched: false };
      if (result.autoDetect) {
        const resolved = await resolveEvmChain(result.address);
        result.chain = resolved.chain;
        result.resolution = `${resolved.source}${resolved.liquidity ? `（$${Math.round(resolved.liquidity).toLocaleString()} 流动性）` : ''}`;
      }
      return { matched: true, ...(await openGmgn(result)) };
    }
  })().then(sendResponse, error => sendResponse({ error: error.message }));
  return true;
});
