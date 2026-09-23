let timer = null;
async function readClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (text) chrome.runtime.sendMessage({ type: 'clipboard-text', text });
  } catch (error) {
    chrome.runtime.sendMessage({ type: 'clipboard-error', message: error.message });
  }
}
chrome.runtime.onMessage.addListener(message => {
  if (message.type === 'offscreen-start' && !timer) { readClipboard(); timer = setInterval(readClipboard, 1200); }
  if (message.type === 'offscreen-stop' && timer) { clearInterval(timer); timer = null; }
});
