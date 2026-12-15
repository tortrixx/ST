// Applies the browser/OS colour scheme before first paint (avoids a light/dark flash).
// Kept as an external same-origin script so the app can enforce `script-src 'self'` CSP.
(function () {
  var theme = 'light';
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      theme = 'dark';
    }
  } catch (e) {}
  document.documentElement.setAttribute('data-theme', theme);
  try {
    // The old manual theme override would otherwise linger after this release.
    localStorage.removeItem('substracker_theme');
  } catch (e) {}
})();
