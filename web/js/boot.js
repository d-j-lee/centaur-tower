// Runs before first paint (classic script): applies the saved theme and language so nothing flashes,
// and turns the one-time ticket in the link the tower printed into the access token, which it keeps in
// origin-scoped storage (D32). The address bar stops carrying the ticket either way.
(function () {
  var root = document.documentElement;
  var SECRET = /^[A-Za-z0-9_-]{16,128}$/;
  // The in-app address a link may land on, as the page writes it: "/s/<id escaped>" and the like (see IN_APP in src/server/auth.js).
  var IN_APP = /^\/(?!\/)[A-Za-z0-9\/_.~%!'()*-]{0,500}$/;

  /**
   * What the part after "#" carries: a ticket (the link the tower prints) and where to land. A `token=` is read only to
   * be cleared: the tower never prints its token, so such a link comes from somewhere else (a page on another site can
   * send this browser to one), and taking it would replace the token this browser holds.
   */
  function fromHash() {
    var hash = location.hash.replace(/^#/, '');
    if (!/(^|&)(ticket|token)=/.test(hash)) return null;
    var link = { ticket: null, next: null };
    var parts = hash.split('&');
    for (var i = 0; i < parts.length; i += 1) {
      var at = parts[i].indexOf('=');
      if (at < 0) continue;
      var key = parts[i].slice(0, at);
      var value = parts[i].slice(at + 1);
      if (key === 'ticket' && SECRET.test(value)) link.ticket = value;
      else if (key === 'next') {
        try { value = decodeURIComponent(value); } catch (e) { value = ''; }
        if (IN_APP.test(value)) link.next = value;
      }
    }
    return link;
  }

  /**
   * Claims a ticket for the token. Synchronous on purpose: the page's first module reads the token as it starts, and
   * a classic script at the top of the document can only finish before that by holding the parser. It asks this
   * page's own tower, on this page's own address.
   * @returns {string|null} null when the token was taken in; otherwise why not: 'used', 'expired', 'evicted' (newer links
   *   retired it), 'origin' (the page's address is not the tower's own, as behind a proxy that rewrites the Host) or 'unknown'
   */
  function claim(ticket) {
    var xhr = new XMLHttpRequest();
    xhr.open('POST', 'api/claim', false);
    xhr.setRequestHeader('x-centaur-ticket', ticket);
    try { xhr.send(null); } catch (e) { return 'unknown'; }   // the tower did not answer
    var body = {};
    try { body = JSON.parse(xhr.responseText); } catch (e) { /* not an answer from the tower */ }
    if (xhr.status === 200 && typeof body.token === 'string' && SECRET.test(body.token)) {
      localStorage.setItem('centaur.token', body.token);
      return null;
    }
    var why = { ticket_used: 'used', ticket_expired: 'expired', ticket_evicted: 'evicted', origin_refused: 'origin' };
    return Object.prototype.hasOwnProperty.call(why, body.code) ? why[body.code] : 'unknown';
  }

  /** @returns {boolean} whether the address carried a link at all (the page then starts over with what it holds now) */
  function takeLink() {
    var link = fromHash();
    if (!link) return false;
    // Whatever happens next, history keeps only the in-app address: a ticket is not left in the address bar.
    history.replaceState(null, '', location.pathname + location.search + '#' + (link.next || '/'));
    var failed = link.ticket ? claim(link.ticket) : 'unknown';
    // Why the link did not let this page in, for the page to say (it reads data-claim). A failed claim does not drop
    // a token this browser already holds: the board opens if that token still works.
    if (failed) sessionStorage.setItem('centaur.claim', failed);
    return true;
  }

  // A snapshot has no tower to claim from: it carries its data and nothing else.
  var tower = !window.__CENTAUR_SNAPSHOT__;
  try {
    if (tower) takeLink();
    var said = sessionStorage.getItem('centaur.claim');
    if (said) { sessionStorage.removeItem('centaur.claim'); root.setAttribute('data-claim', said); }
    var theme = localStorage.getItem('centaur.theme');
    if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme);
    var lang = localStorage.getItem('centaur.lang') || ((navigator.language || 'ko').toLowerCase().indexOf('ko') === 0 ? 'ko' : 'en');
    root.setAttribute('lang', lang);
  } catch (e) { /* storage blocked: defaults apply */ }
  // Pasting a link into a tab that already shows this page changes only the hash: nothing loads, so this script
  // does not run again. It claims the link here, and the page starts over with what it holds now.
  window.addEventListener('hashchange', function () {
    try { if (tower && takeLink()) location.reload(); } catch (e) { /* storage blocked: the page stays as it is */ }
  });
})();
