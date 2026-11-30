// Runs before first paint (classic script): applies the saved theme and language so nothing flashes.
(function () {
  var root = document.documentElement;
  try {
    var theme = localStorage.getItem('centaur.theme');
    if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme);
    var lang = localStorage.getItem('centaur.lang') || ((navigator.language || 'ko').toLowerCase().indexOf('ko') === 0 ? 'ko' : 'en');
    root.setAttribute('lang', lang);
  } catch (e) { /* storage blocked: defaults apply */ }
})();
