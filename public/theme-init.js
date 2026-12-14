// Applies the saved color theme before first paint (avoids a light/dark flash).
// Kept as an external same-origin script so the app can enforce `script-src 'self'` CSP.
(function () {
  try {
    var saved = localStorage.getItem('substracker_theme');
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.setAttribute('data-theme', saved);
    }
  } catch (e) {}
})();
