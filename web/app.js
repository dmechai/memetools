const $ = (selector) => document.querySelector(selector);
const api = async (path, options = {}) => {
  const response = await fetch(path, { credentials: 'include', ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}), 'X-Meme-External-Auth': 'cloudflare' } });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || `请求失败（${response.status}）`);
  return response.json();
};
const formatDate = (value) => value ? new Date(value).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' }) : '—';

async function load() {
  try {
    const [overview, collectors] = await Promise.all([api('/api/admin/overview'), api('/api/admin/collectors')]);
    const stats = overview.stats;
    $('#metrics').innerHTML = `<div class="metric"><span>活跃采集端</span><strong>${stats.bound || 0}</strong><small>已绑定连接总数</small></div><div class="metric"><span>待绑定采集码</span><strong>${stats.pending || 0}</strong><small>一次性连接凭据</small></div><div class="metric"><span>累计定位次数</span><strong>${stats.scans || 0}</strong><small>插件主动上报</small></div>`;
    renderCollectors(collectors);
  } catch (error) { $('#collector-table').innerHTML = `<tr><td colspan="6" class="empty">${error.message}</td></tr>`; }
}
function renderCollectors(rows) {
  if (!rows.length) { $('#collector-table').innerHTML = '<tr><td colspan="6" class="empty">还没有采集连接，先生成一枚采集码。</td></tr>'; return; }
  $('#collector-table').innerHTML = rows.map(row => {
    const status = row.revoked_at ? ['已撤销', 'off'] : row.bound_at ? ['已绑定', 'good'] : ['待绑定', 'wait'];
    return `<tr><td><strong>${escapeHtml(row.label)}</strong><br><small>${escapeHtml(row.code_prefix)}••••</small></td><td><span class="badge ${status[1]}">${status[0]}</span></td><td>${formatDate(row.created_at)}</td><td>${formatDate(row.last_seen)}</td><td>${row.scans || 0}</td><td>${row.revoked_at ? '—' : `<button class="revoke-button" data-id="${row.id}" type="button">撤销连接</button>`}</td></tr>`;
  }).join('');
  document.querySelectorAll('.revoke-button').forEach(button => button.addEventListener('click', async () => {
    if (!window.confirm('撤销后插件将无法继续上报，确定撤销这条连接吗？')) return;
    button.disabled = true;
    try { await api(`/api/admin/collectors/${button.dataset.id}`, { method: 'DELETE' }); await load(); } catch (error) { alert(error.message); button.disabled = false; }
  }));
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c])); }
$('#create-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const button = event.currentTarget.querySelector('button'); button.disabled = true;
  try { const result = await api('/api/admin/collectors', { method: 'POST', body: JSON.stringify({ label: $('#label').value.trim() || '浏览器插件' }) }); $('#new-code').hidden = false; $('#new-code').innerHTML = `<div><small>只显示这一次 · 请立即复制到插件</small><br><code>${escapeHtml(result.code)}</code></div><button class="copy-button" type="button">复制采集码</button>`; $('#new-code .copy-button').addEventListener('click', async () => { await navigator.clipboard.writeText(result.code); $('#new-code .copy-button').textContent = '已复制'; }); await load(); } catch (error) { alert(error.message); } finally { button.disabled = false; }
});
load();
