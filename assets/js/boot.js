/* Runs in <head> before first paint: applies saved reading preferences so the
   page never flashes the wrong theme, and marks that scripts are available. */
(function () {
  var root = document.documentElement;
  root.classList.add('js');
  var prefs = {};
  try {
    var raw = localStorage.getItem('reif:prefs')
      || localStorage.getItem('kasaneru:prefs')
      || localStorage.getItem('ayamatsu:prefs');
    prefs = JSON.parse(raw || '{}') || {};
  } catch (e) {}
  try {
    var oldSize = localStorage.getItem('kasaneru-size');
    var oldWidth = localStorage.getItem('kasaneru-width');
    if (oldSize && !prefs.size) prefs.size = +oldSize;
    if (oldWidth && !prefs.width) prefs.width = +oldWidth;
  } catch (e) {}

  var rawTheme = prefs.theme || 'night';
  var resolved = rawTheme === 'system'
    ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'paper' : 'night')
    : rawTheme;

  root.dataset.themePref = rawTheme;
  root.dataset.theme = resolved;
  root.dataset.sepiaAccent = prefs.sepiaAccent === 'brown' ? 'brown' : 'route';
  root.dataset.font = prefs.font || 'serif';
  if (prefs.justify) root.dataset.align = 'justify';
  if (prefs.indent) root.dataset.indent = 'on';
  if (prefs.size) root.style.setProperty('--read-size', prefs.size + 'px');
  if (prefs.width) root.style.setProperty('--read-width', prefs.width + 'px');
  if (prefs.leading) root.style.setProperty('--read-leading', prefs.leading);
  if (prefs.paraGap) root.style.setProperty('--read-para-gap', prefs.paraGap + 'em');

  var colors = { night: '#0b0e0d', oled: '#000000', paper: '#f4f0e6', sepia: '#ebdfc6' };
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta && colors[resolved]) meta.setAttribute('content', colors[resolved]);
})();
