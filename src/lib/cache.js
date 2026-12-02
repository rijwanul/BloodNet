// Short edge caching for public, anonymous GET responses (Cache API), so a
// burst of requests to the same URL costs one Worker run's D1 reads instead
// of one per request. The cache is per Cloudflare data centre and is not
// available on *.workers.dev hosts, where this simply does nothing.
// Only use it for responses that are the same for every visitor.
export async function cachedResponse(request, ctx, seconds, produce) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const key = new Request(request.url, { method: "GET" });
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const resp = await produce();
  if (!cache || resp.status !== 200) return resp;
  const out = new Response(resp.body, resp);
  out.headers.set("Cache-Control", `public, s-maxage=${seconds}`);
  if (ctx && ctx.waitUntil) ctx.waitUntil(cache.put(key, out.clone()));
  return out;
}
