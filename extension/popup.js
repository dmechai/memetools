const $ = (selector) => document.querySelector(selector);
const send = (message) => new Promise(resolve => chrome.runtime.sendMessage(message, resolve));

function showMain(show) { $('#bind-view').hidden = show; $('#main-view').hidden = !show; }
function render(state) {
  showMain(Boolean(state.collectorToken));
  if (!state.collectorToken) return;
  $('#collector-label').textContent = state.collectorLabel || '浏览器插件';
  $('#chain').value = state.chainMode || 'auto';
  $('#reuse').checked = state.reuseTab !== false;
  $('#notifications').checked = state.notifications !== false;
  $('#toggle').classList.toggle('active', Boolean(state.enabled));
  $('#toggle-label').textContent = state.enabled ? '剪贴板监听已开启' : '开启剪贴板监听';
  $('#toggle-help').textContent = state.enabled ? '复制合约地址后会自动定位 GMGN' : '点击后允许插件读取你复制的内容';
  $('#state-dot').classList.toggle('on', Boolean(state.enabled));
  $('#last-opened').textContent = state.lastOpened || '尚无记录';
  $('#status').textContent = state.lastError || '';
}
async function init() { render(await send({ type: 'get-state' })); }

$('#bind').addEventListener('click', async () => {
  const code = $('#code').value.trim(); $('#bind-error').textContent = '';
  if (!code) { $('#bind-error').textContent = '请输入采集码'; return; }
  $('#bind').disabled = true;
  try {
    const response = await fetch('https://meme.dmechai.com/api/extension/activate', { method: 'POST', headers: { 'X-Meme-Collector-Code': code } });
    const result = await response.json();
    if (!response.ok) throw new Error(result.detail || '绑定失败');
    await chrome.storage.local.set({ collectorToken: result.session_token, collectorLabel: result.label, enabled: false, chainMode: 'auto', reuseTab: true, notifications: true, lastError: '' });
    render(await send({ type: 'get-state' }));
    $('#bind-success').hidden = false;
    $('#status').textContent = '绑定成功。现在可以选择默认链并开启监听。';
  } catch (error) { $('#bind-error').textContent = error.message; } finally { $('#bind').disabled = false; }
});

$('#toggle').addEventListener('click', async () => {
  const state = await send({ type: 'get-state' });
  try {
    const result = await send({ type: 'set-listening', enabled: !state.enabled });
    if (result.error) throw new Error(result.error);
    render(await send({ type: 'get-state' }));
    $('#status').textContent = result.enabled ? '监听已启动。请复制一个合约地址测试。' : '监听已暂停。';
  } catch (error) { $('#status').textContent = error.message; }
});
$('#chain').addEventListener('change', async () => { await send({ type: 'set-chain', chain: $('#chain').value }); $('#status').textContent = `默认链已切换为 ${$('#chain').selectedOptions[0].textContent}`; });
$('#reuse').addEventListener('change', async () => { await send({ type: 'set-setting', key: 'reuseTab', value: $('#reuse').checked }); $('#status').textContent = $('#reuse').checked ? '会复用已打开的 GMGN 页面。' : '每次都会新开 GMGN 窗口。'; });
$('#notifications').addEventListener('change', async () => { await send({ type: 'set-setting', key: 'notifications', value: $('#notifications').checked }); });
$('#manual').addEventListener('click', async () => { const text = window.prompt('粘贴合约地址或带链名的文本'); if (!text) return; const result = await send({ type: 'open-address', text, chain: $('#chain').value }); $('#status').textContent = result?.matched ? '已定位到 GMGN。' : '没有识别到支持的地址。'; render(await send({ type: 'get-state' })); });
$('#unbind').addEventListener('click', async () => { if (!window.confirm('清除本地连接？后台连接仍会保留，之后需要新采集码。')) return; await send({ type: 'set-listening', enabled: false }); await chrome.storage.local.clear(); showMain(false); });
init();
