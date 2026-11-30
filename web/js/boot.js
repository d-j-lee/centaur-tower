// Runs before first paint (classic script): applies the saved theme and language so nothing flashes,
// and moves the access token out of the address bar into origin-scoped storage.
(function () {
  var root = document.documentElement;
  try {
    var m = /[#&]token=([A-Za-z0-9_-]+)/.exec(location.hash);
    if (m) {
      localStorage.setItem('centaur.token', m[1]);
      history.replaceState(null, '', location.pathname + location.search + '#/');
    }
    var theme = localStorage.getItem('centaur.theme');
    if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme);
    var lang = localStorage.getItem('centaur.lang') || ((navigator.language || 'ko').toLowerCase().indexOf('ko') === 0 ? 'ko' : 'en');
    root.setAttribute('lang', lang);
  } catch (e) { /* storage blocked: defaults apply */ }
})();
