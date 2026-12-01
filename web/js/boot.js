// Runs before first paint (classic script): applies the saved theme and language so nothing flashes,
// and moves the access token out of the address bar into origin-scoped storage.
(function () {
  var root = document.documentElement;
  // The link the tower prints carries the token after "#". Returns true when one was taken in.
  function takeToken() {
    var m = /[#&]token=([A-Za-z0-9_-]+)/.exec(location.hash);
    if (!m) return false;
    localStorage.setItem('centaur.token', m[1]);
    history.replaceState(null, '', location.pathname + location.search + '#/');
    return true;
  }
  try {
    takeToken();
    var theme = localStorage.getItem('centaur.theme');
    if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme);
    var lang = localStorage.getItem('centaur.lang') || ((navigator.language || 'ko').toLowerCase().indexOf('ko') === 0 ? 'ko' : 'en');
    root.setAttribute('lang', lang);
  } catch (e) { /* storage blocked: defaults apply */ }
  // Pasting the link into a tab that already shows this page changes only the hash: nothing loads,
  // so this script does not run again. The page starts over with the new token instead.
  window.addEventListener('hashchange', function () {
    try { if (takeToken()) location.reload(); } catch (e) { /* storage blocked: the page stays as it is */ }
  });
})();
