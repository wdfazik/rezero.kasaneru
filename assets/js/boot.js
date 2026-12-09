/* Runs in <head> before first paint: applies saved reading preferences so the
   page never flashes the wrong theme, and marks that scripts are available. */
(function () {
  var root = document.documentElement;
  root.classList.add('js');
  var prefs = {};
  try { prefs = JSON.parse(localStorage.getItem('kasaneru:prefs') || '{}') || {}; } catch (e) {}
  // Migrate preferences from the first version of the site.
  try {
    var oldSize = localStorage.getItem('kasaneru-size');
    var oldWidth = localStorage.getItem('kasaneru-width');
    if (oldSize && !prefs.size) prefs.size = +oldSize;
    if (oldWidth && !prefs.width) prefs.width = +oldWidth;
  } catch (e) {}
  var theme = prefs.theme || 'night';
  root.dataset.theme = theme;
  root.dataset.font = prefs.font || 'serif';
  if (prefs.size) root.style.setProperty('--read-size', prefs.size + 'px');
  if (prefs.width) root.style.setProperty('--read-width', prefs.width + 'px');
  if (prefs.leading) root.style.setProperty('--read-leading', prefs.leading);
  var colors = { night: '#0b0e0d', paper: '#f4f0e6', sepia: '#ebdfc6' };
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta && colors[theme]) meta.setAttribute('content', colors[theme]);
})();
