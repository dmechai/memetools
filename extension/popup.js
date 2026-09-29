const $ = selector => document.querySelector(selector);
async function send(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result) throw new Error('插件后台没有响应，请在扩展管理页重新加载插件');
  if (result.error) throw new Error(result.error);
  return result;
}
function render(state) {
  $('#version').textContent = `v${state.version || chrome.runtime.getManifest().version}`;
  $('#toggle').classList.toggle('active', Boolean(state.enabled));
  $('#toggle-label').textContent = state.enabled ? '读取已开启' : '开启读取';
  $('#toggle-help').textContent = state.enabled ? '关闭弹窗后仍会读取并自动跳转' : '点击后启用剪贴板读取';
  $('#state-dot').classList.toggle('on', Boolean(state.enabled) && state.clipboardStatus === 'ready');
  $('#last-opened').textContent = state.lastOpened || '尚无记录';
  $('#read-status').textContent = state.lastError || state.lastResolution || (!state.enabled ? '读取状态：已暂停' : state.lastReadAt ? `最近读取成功：${new Date(state.lastReadAt).toLocaleTimeString()}` : '读取状态：正在连接剪贴板…');
}
async function refresh() { render(await send({ type: 'get-state' })); }
chrome.storage.onChanged.addListener(async (_, area) => { if (area === 'local') refresh().catch(() => {}); });
$('#toggle').addEventListener('click', async () => {
  $('#toggle').disabled = true;
  try { const current = await send({ type: 'get-state' }); const result = await send({ type: 'set-listening', enabled: !current.enabled }); await refresh(); $('#status').textContent = result.enabled ? '读取已启动。复制 CA 后会自动跳转。' : '读取已暂停。'; }
  catch (error) { $('#status').textContent = error.message; }
  finally { $('#toggle').disabled = false; }
});
refresh().catch(error => { $('#status').textContent = error.message; });
