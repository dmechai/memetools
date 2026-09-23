// A real copy event is more reliable than background clipboard polling. The
// extension never sends the raw text anywhere except its own service worker.
document.addEventListener('copy', (event) => {
  const text = event.clipboardData?.getData('text/plain') || window.getSelection()?.toString() || '';
  if (text.trim()) chrome.runtime.sendMessage({ type: 'clipboard-text', text, source: 'copy-event' }).catch(() => {});
}, true);
