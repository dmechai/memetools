const $ = selector => document.querySelector(selector);
async function send(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result) throw new Error('插件后台没有响应，请在扩展管理页重新加载插件');
  if (result.error) throw new Error(result.error);
  return result;
}
function showMain(show) { $('#bind-view').hidden = show; $('#main-view').hidden = !show; }
function render(state) {
  showMain(Boolean(state.bound));
  $('#version').textContent = `v${chrome.runtime.getManifest().version}`;
  if (!state.bound) return;
  $('#collector-label').textContent = state.collectorLabel || '浏览器插件';
  $('#chain').value = state.chainMode || 'auto';
  $('#reuse').checked = state.reuseTab !== false;
  $('#notifications').checked = state.notifications !== false;
  $('#toggle').classList.toggle('active', Boolean(state.enabled));
  $('#toggle-label').textContent = state.enabled ? '剪贴板监听已开启' : '开启剪贴板监听';
  $('#toggle-help').textContent = state.enabled ? '关闭弹窗后仍会读取，复制 CA 自动打开 GMGN' : '开启后读取系统剪贴板中的合约地址';
  $('#state-dot').classList.toggle('on', Boolean(state.enabled) && state.clipboardStatus === 'ready');
  $('#last-opened').textContent = state.lastOpened || '尚无记录';
  $('#read-status').textContent = state.lastError || (!state.enabled ? '读取状态：已暂停'
    : (state.lastReadAt ? `最近读取成功：${new Date(state.lastReadAt).toLocaleTimeString()}` : '读取状态：正在连接剪贴板…'));
}
async function refresh() { render(await send({ type: 'get-state' })); }
// Refresh actual read/error status even while the popup stays open. Reading
// local storage here avoids repeatedly starting the offscreen document.
chrome.storage.onChanged.addListener(async (_, area) => {
  if (area !== 'local') return;
  const current = await chrome.storage.local.get(null);
  render({ ...current, bound: Boolean(current.collectorToken) });
});

$('#bind').addEventListener('click', async () => {
  const code = $('#code').value.trim();
  $('#bind-error').textContent = '';
  if (!code) { $('#bind-error').textContent = '请输入采集码'; return; }
  $('#bind').disabled = true;
  try {
    const response = await fetch('https://meme.dmechai.com/api/extension/activate', {
      method: 'POST', headers: { 'X-Meme-Collector-Code': code }, signal: AbortSignal.timeout(15000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.detail || '绑定失败');
    await chrome.storage.local.set({ collectorToken: result.session_token, collectorLabel: result.label, enabled: false, lastError: '' });
    await refresh();
    $('#bind-success').hidden = false;
    $('#status').textContent = '绑定成功。选择默认链后开启监听即可。';
  } catch (error) { $('#bind-error').textContent = error.message; }
  finally { $('#bind').disabled = false; }
});
$('#toggle').addEventListener('click', async () => {
  $('#toggle').disabled = true;
  try {
    const state = await send({ type: 'get-state' });
    const result = await send({ type: 'set-listening', enabled: !state.enabled });
    await refresh();
    $('#status').textContent = result.enabled ? '已启动，读取结果会显示在下方。' : '监听已暂停。';
  } catch (error) { $('#status').textContent = error.message; }
  finally { $('#toggle').disabled = false; }
});
$('#chain').addEventListener('change', async () => {
  try { await send({ type: 'set-chain', chain: $('#chain').value }); }
  catch (error) { $('#status').textContent = error.message; }
});
for (const [id, key] of [['reuse', 'reuseTab'], ['notifications', 'notifications']]) {
  $(`#${id}`).addEventListener('change', async () => {
    try { await send({ type: 'set-setting', key, value: $(`#${id}`).checked }); }
    catch (error) { $('#status').textContent = error.message; }
  });
}
$('#manual').addEventListener('click', async () => {
  const text = window.prompt('粘贴合约地址或带链名的文本');
  if (!text) return;
  try {
    const result = await send({ type: 'open-address', text });
    await refresh();
    $('#status').textContent = result.matched ? '已定位到 GMGN。' : '没有识别到支持的地址。';
  } catch (error) { $('#status').textContent = error.message; }
});
$('#unbind').addEventListener('click', async () => {
  if (!window.confirm('清除本地连接？后台连接仍会保留，之后需要新采集码。')) return;
  try {
    await send({ type: 'set-listening', enabled: false });
    await chrome.storage.local.clear();
    showMain(false);
  } catch (error) { $('#status').textContent = error.message; }
});
refresh().catch(error => { $('#bind-error').textContent = error.message; $('#status').textContent = error.message; });
