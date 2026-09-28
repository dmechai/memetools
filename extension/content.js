// Read the real system clipboard after the browser/page has finished copying.
// Guessing from the selection or reading on keydown can open a stale CA.
for (const type of ['copy', 'cut']) {
  document.addEventListener(type, event => {
    if (!event.isTrusted) return;
    setTimeout(() => {
      try { chrome.runtime.sendMessage({ type: 'clipboard-check' }).catch(() => {}); }
      catch (_) { /* A reloaded extension invalidates scripts in older tabs. */ }
    }, 50);
  }, true);
}
// Sites using navigator.clipboard.writeText() do not emit copy events;
// offscreen polling covers those buttons and copies from desktop apps.
