let timer = null;
let reading = null;
const input = document.querySelector('#clipboard');

function pasteClipboard() {
  // Unlike navigator.clipboard.readText(), the extension's clipboardRead
  // permission permits paste in an unfocused offscreen document.
  input.value = '';
  input.focus();
  input.select();
  if (!document.execCommand('paste')) throw new Error('浏览器拒绝剪贴板粘贴权限');
  return input.value;
}
function readClipboard() {
  if (reading) return reading;
  reading = (async () => {
    let text;
    try {
      try { text = pasteClipboard(); }
      catch (_) { text = await navigator.clipboard.readText(); }
    } catch (error) {
      await chrome.runtime.sendMessage({ type: 'clipboard-error', message: error.message }).catch(() => {});
      return;
    }
    // Include empty/non-CA values so copying CA A, other text, then CA A can
    // navigate again. Retrying each poll also recovers a failed navigation.
    await chrome.runtime.sendMessage({ type: 'clipboard-text', text, source: 'offscreen' }).catch(() => {});
  })().finally(() => { reading = null; });
  return reading;
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== 'offscreen') return false;
  if (message.type === 'offscreen-start') {
    if (!timer) timer = setInterval(readClipboard, 1000);
    void readClipboard();
    sendResponse({ ok: true });
  }
  return false;
});
