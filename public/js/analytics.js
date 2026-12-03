// GoatCounter visit counter settings. The path includes the domain so every
// site or subdomain is counted separately. (Kept in its own file because the
// security policy does not allow inline scripts.)
window.goatcounter = {
  path: function (p) { return location.host + p + location.hash; }
};
window.addEventListener('hashchange', function () {
  window.goatcounter.count({
    path: location.host + location.pathname + location.hash
  });
});
