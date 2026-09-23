// A real copy event is more reliable than background clipboard polling. The
// extension never sends the raw text anywhere except its own service worker.
document.addEventListener('copy', (event) => {
  const text = event.clipboardData?.getData('text/plain') || window.getSelection()?.toString() || '';
  if (text.trim()) chrome.runtime.sendMessage({ type: 'clipboard-text', text, source: 'copy-event' }).catch(() => {});
}, true);

// Some editors do not expose clipboardData on their copy event. After the
// user's copy gesture, ask the page clipboard API as a fallback when allowed.
document.addEventListener('keydown', (event) => {
  if (!(event.key.toLowerCase() === 'c' && (event.ctrlKey || event.metaKey))) return;
  window.setTimeout(async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) chrome.runtime.sendMessage({ type: 'clipboard-text', text, source: 'copy-keyboard' }).catch(() => {});
    } catch (_) { /* the copy event path remains available */ }
  }, 80);
}, true);
