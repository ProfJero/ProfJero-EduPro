/* ProfJero Edu boot watchdog — plain ES5 on purpose so it runs on any phone.
   If the app has not started 8 seconds after the page loads (old iPhone, blocked
   script, broken cache), show a friendly message instead of a white screen. */
(function () {
  var errors = [];
  function note(msg) { if (errors.length < 3 && msg) errors.push(String(msg).slice(0, 160)); }
  window.addEventListener('error', function (e) { note(e && (e.message || (e.target && e.target.src))); }, true);
  window.addEventListener('unhandledrejection', function (e) { note(e && e.reason && (e.reason.message || e.reason)); });

  function iosVersion() {
    var m = navigator.userAgent.match(/OS (\d+)_(\d+)(?:_(\d+))? like Mac OS X/);
    return m ? m[1] + '.' + m[2] + (m[3] ? '.' + m[3] : '') : null;
  }
  function show() {
    if (window.__pjeBooted) return;
    var root = document.getElementById('root');
    if (root && root.children && root.children.length > 0) return;
    var ios = iosVersion();
    var box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.style.cssText = 'position:fixed;inset:0;top:0;left:0;right:0;bottom:0;display:block;padding:32px 20px;background:#f7f9fc;color:#0f172a;' +
      'font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;text-align:center;z-index:99999;overflow:auto';
    box.innerHTML =
      '<div style="max-width:420px;margin:40px auto 0">' +
      '<img src="/brand/mark.webp" alt="" width="64" height="64" style="display:inline-block">' +
      '<h1 style="font-size:20px;margin:16px 0 8px">This page could not load on your phone</h1>' +
      '<p style="margin:0 0 8px;color:#334155">Update iOS, or open the site in Chrome.' + (ios ? ' Your iPhone is on <b>iOS ' + ios + '</b> — ProfJero Edu needs iOS 14 or newer.' : '') + '</p>' +
      '<p style="margin:0 0 20px;color:#64748b;font-size:14px">If you opened this link inside WhatsApp or Facebook, tap the menu and choose <b>Open in browser</b>.</p>' +
      '<button type="button" id="pje-reload" style="font:inherit;font-weight:700;color:#fff;background:#1554d6;border:0;border-radius:12px;padding:12px 28px">Reload</button>' +
      '<p style="margin:20px 0 0;color:#94a3b8;font-size:12px" id="pje-err"></p></div>';
    document.body.appendChild(box);
    report();
    var err = document.getElementById('pje-err');
    if (err) err.appendChild(document.createTextNode(errors.length ? 'Details: ' + errors.join(' · ') : ''));
    document.getElementById('pje-reload').onclick = function () {
      // Clear a possibly broken offline cache, then reload.
      try {
        if (window.caches && caches.keys) caches.keys().then(function (ks) { for (var i = 0; i < ks.length; i++) caches['delete'](ks[i]); });
      } catch (err) { void err; }
      setTimeout(function () { location.reload(); }, 300);
    };
  }
  function report() {
    try {
      var dev = null;
      try { dev = localStorage.getItem('pje:device'); } catch (e1) { void e1; dev = null; }
      var body = JSON.stringify({ message: 'Boot failed: ' + (errors.length ? errors.join(' | ') : 'app did not start in 8s'), url: location.pathname, device: dev });
      if (navigator.sendBeacon) navigator.sendBeacon('/api/client-error', new Blob([body], { type: 'application/json' }));
      else { var x = new XMLHttpRequest(); x.open('POST', '/api/client-error'); x.setRequestHeader('Content-Type', 'application/json'); x.send(body); }
    } catch (e2) { void e2; }
  }
  setTimeout(show, 8000);
})();
