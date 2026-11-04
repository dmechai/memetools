const DEFAULTS = {
  enabled: false,
  chainMode: 'auto',
  reuseTab: true,
  notifications: false,
  lastClipboard: '',
  lastOpened: '',
  lastError: '',
  lastReadAt: 0,
  clipboardStatus: 'idle',
  lastResolution: '',
  lastObserved: '',
  nextResolutionAt: 0,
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
    await chrome.storage.local.set({ enabled: true, lastError: '', ...(restoring ? {} : { lastObserved: '', nextResolutionAt: 0, clipboardStatus: 'starting' }) });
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

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function isSolanaPubkey(value) {
  const address = String(value || '');
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) || !/[A-Za-z]/.test(address) || !/[1-9]/.test(address)) return false;
  const bytes = [0];
  for (const char of address) {
    let carry = BASE58.indexOf(char);
    if (carry < 0) return false;
    for (let index = 0; index < bytes.length; index += 1) {
      carry += bytes[index] * 58;
      bytes[index] = carry & 255;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 255);
      carry >>= 8;
    }
  }
  for (const char of address) {
    if (char !== '1') break;
    bytes.push(0);
  }
  return bytes.length === 32;
}
function normalizeChain(chain) {
  const value = String(chain || '').toLowerCase();
  if (value === 'ethereum') return 'eth';
  if (value === 'solana') return 'sol';
  return ['auto', 'sol', 'bsc', 'base', 'eth', 'robinhood'].includes(value) ? value : 'auto';
}
function parseClipboard(text, chainMode) {
  const normalized = String(text || '').trim();
  const gmgn = normalized.match(/https?:\/\/(?:www\.)?gmgn\.ai\/(sol|bsc|base|eth|ethereum|robinhood)\/token\/([1-9A-HJ-NP-Za-km-z]{32,44}|0x[a-fA-F0-9]{40})(?=[\s/?#]|$)/i);
  if (gmgn) return { chain: normalizeChain(gmgn[1]), address: gmgn[2] };
  const evm = normalized.match(/(?<![A-Za-z0-9])0x[a-fA-F0-9]{40}(?![A-Za-z0-9])/);
  const sol = normalized.match(/(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/);
  const lower = normalized.toLowerCase();
  const hinted = lower.includes('binance') || /\bbsc\b/.test(lower) ? 'bsc' : /\bbase\b/.test(lower) ? 'base' : lower.includes('ethereum') || /\beth\b/.test(lower) ? 'eth' : lower.includes('robinhood') || /\brhood\b/.test(lower) ? 'robinhood' : /\bsolana\b/.test(lower) || /\bsol\b/.test(lower) ? 'sol' : null;
  if (sol && !evm && isSolanaPubkey(sol[0])) return { chain: 'sol', address: sol[0], autoDetect: true };
  if (evm) return { chain: hinted && hinted !== 'sol' ? hinted : (['bsc', 'base', 'eth', 'robinhood'].includes(chainMode) ? chainMode : 'bsc'), address: evm[0], autoDetect: true };
  return null;
}
function gmgnUrl(result) { return `https://gmgn.ai/${result.chain}/token/${encodeURIComponent(result.address)}`; }
function numeric(value) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; }
function poolScore(pool, chain) {
  const attributes = pool?.attributes || pool || {};
  const volume = attributes.volume_usd ?? attributes.volume;
  const volume24h = numeric(typeof volume === 'object' ? volume?.h24 : volume ?? attributes.volume24h);
  const reserve = numeric(attributes.reserve_in_usd ?? attributes.liquidity?.usd ?? attributes.liquidity_usd);
  return {
    chain,
    // GeckoTerminal sometimes omits reserve_in_usd on recently indexed pools.
    // A matched pool with recent volume is still stronger CA evidence than a
    // bare address, so retain it with a small positive score.
    liquidity: reserve || (volume24h > 0 ? 1 : 0),
    volume: volume24h,
    reserve,
  };
}
function refersToAddress(value, address) {
  const ref = String(value || '');
  const target = String(address || '');
  if (!ref || !target) return false;
  if (ref === target || ref.endsWith(`_${target}`)) return true;
  const refLower = ref.toLowerCase();
  const targetLower = target.toLowerCase();
  return refLower === targetLower || refLower.endsWith(`_${targetLower}`);
}
function resolutionCandidates(payload, address = '', allowed = ['bsc', 'base', 'eth', 'robinhood']) {
  const data = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.pairs) ? payload.pairs : Array.isArray(payload) ? payload : [];
  const candidates = [];
  for (const item of data) {
    const relationships = item?.relationships || {};
    const refs = [
      relationships.base_token?.data?.id,
      relationships.quote_token?.data?.id,
      item?.baseToken?.address,
      item?.quoteToken?.address,
    ].filter(Boolean);
    if (!refs.length || !refs.some(value => refersToAddress(value, address))) continue;
    const rawChain = item?.attributes?.network_id || item?.chainId || String(item?.id || '').split('_')[0];
    const chain = normalizeChain(rawChain);
    if (!allowed.includes(chain)) continue;
    const scored = poolScore(item, chain);
    if (scored.liquidity > 0 || scored.volume > 0) candidates.push(scored);
  }
  return candidates;
}
async function fetchJson(url, timeout = 4000) {
  if (typeof fetch !== 'function') throw new Error('行情查询不可用');
  let timer;
  try {
    const response = await Promise.race([
      fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; MemeToolkit/0.2.6)' } }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('行情查询超时')), timeout); }),
    ]);
    if (!response.ok) throw new Error(`行情查询失败（${response.status}）`);
    return response.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function resolveTokenChain(address, expected = 'evm') {
  const encoded = encodeURIComponent(address);
  const allowed = expected === 'sol' ? ['sol'] : ['bsc', 'base', 'eth', 'robinhood'];
  const urls = [
    `https://api.geckoterminal.com/api/v2/search/pools?query=${encoded}`,
    `https://api.dexscreener.com/latest/dex/tokens/${encoded}`,
  ];
  const responses = await Promise.allSettled(urls.map(url => fetchJson(url)));
  const fulfilled = responses.filter(result => result.status === 'fulfilled');
  const candidates = fulfilled.flatMap(result => resolutionCandidates(result.value, address, allowed));
  candidates.sort((a, b) => b.liquidity - a.liquidity || b.volume - a.volume);
  const selected = candidates[0];
  if (selected) return { found: true, chain: selected.chain, source: '公开流动性数据', liquidity: selected.liquidity };
  return {
    found: false,
    queryFailed: fulfilled.length === 0,
    chain: expected === 'sol' ? 'sol' : 'bsc',
    source: fulfilled.length === 0 ? '行情查询失败，未跳转' : '未找到可用池或交易量，已忽略（钱包或非 CA）',
    liquidity: 0,
  };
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
  return { url, reused: Boolean(target?.id) };
}
async function confirmToken(result) {
  if (!result.autoDetect) return result;
  await chrome.storage.local.set({ clipboardStatus: 'resolving' });
  const resolved = await resolveTokenChain(result.address, result.chain === 'sol' ? 'sol' : 'evm');
  if (resolved.found) {
    result.chain = resolved.chain;
    result.resolution = `${resolved.source}${resolved.liquidity ? `（$${Math.round(resolved.liquidity).toLocaleString()} 流动性）` : ''}`;
    return result;
  }
  result.queryFailed = resolved.queryFailed;
  return null;
}
async function ignoreNonToken(result) {
  await chrome.storage.local.set({
    lastObserved: `ignored:${result.address}`,
    nextResolutionAt: Date.now() + (result.queryFailed ? 5000 : 15000),
    lastResolution: result.queryFailed ? '行情查询失败，5 秒后重试' : '未找到可用池或交易量，已忽略（钱包或非 CA），15 秒后重试',
    clipboardStatus: 'ready',
  });
  return { matched: false, ignored: true };
}
async function handleClipboard(message) {
  const current = await state();
  if (!current.enabled) return { matched: false, ignored: true };
  const result = parseClipboard(message.text, current.chainMode);
  await chrome.storage.local.set({ lastReadAt: Date.now(), clipboardStatus: 'ready', lastError: '' });
  if (!result) {
    await chrome.storage.local.set({ lastObserved: '', nextResolutionAt: 0 });
    return { matched: false };
  }
  if (current.lastObserved === gmgnUrl(result)) return { matched: false, duplicate: true };
  if (current.lastObserved === `ignored:${result.address}` && Date.now() < current.nextResolutionAt) return { matched: false, duplicate: true };
  try {
    const confirmed = await confirmToken(result);
    if (!confirmed) return ignoreNonToken(result);
    if (gmgnUrl(confirmed) === current.lastObserved) return { matched: false, duplicate: true };
    return { matched: true, ...(await openGmgn(confirmed)) };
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
      const confirmed = await confirmToken(result);
      if (!confirmed) return ignoreNonToken(result);
      return { matched: true, ...(await openGmgn(confirmed)) };
    }
  })().then(sendResponse, error => sendResponse({ error: error.message }));
  return true;
});
