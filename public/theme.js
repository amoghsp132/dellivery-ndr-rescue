// Loaded in <head> so the saved theme is set before the first paint.
(() => {
  const root = document.documentElement;
  let saved = null;
  try { saved = localStorage.getItem('rescueos-theme'); } catch { /* private mode */ }
  root.dataset.theme = saved === 'light' ? 'light' : 'dark';
  const label = (b) => {
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    b.setAttribute('aria-label', `Switch to ${next} mode`);
    b.title = `Switch to ${next} mode`;
  };
  document.addEventListener('DOMContentLoaded', () => {
    for (const b of document.querySelectorAll('[data-theme-toggle]')) {
      b.innerHTML = '<svg class="sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg><svg class="moon" viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
      label(b);
      b.addEventListener('click', () => {
        root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
        try { localStorage.setItem('rescueos-theme', root.dataset.theme); } catch { /* private mode */ }
        document.querySelectorAll('[data-theme-toggle]').forEach(label);
      });
    }
  });
})();
