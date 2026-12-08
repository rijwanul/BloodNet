// GoatCounter visit counter. The path includes the domain so every site or
// subdomain is counted separately. Kept in its own file because the security
// policy does not allow inline scripts.
//
// The GoatCounter code of this project is user123 (see GOATCOUNTER_URL below).
(function () {
  var GOATCOUNTER_URL = 'https://user123.goatcounter.com/count';

  // Admin panel pages are not counted (the counter is not even loaded there).
  if (location.pathname === '/admin' || location.pathname.indexOf('/admin/') === 0) return;

  window.goatcounter = {
    path: function (p) { return location.host + p + location.hash; }
  };
  window.addEventListener('hashchange', function () {
    if (window.goatcounter.count) {
      window.goatcounter.count({ path: location.host + location.pathname + location.hash });
    }
  });

  var s = document.createElement('script');
  s.async = true;
  s.src = 'https://gc.zgo.at/count.js';
  s.setAttribute('data-goatcounter', GOATCOUNTER_URL);
  document.head.appendChild(s);
})();
