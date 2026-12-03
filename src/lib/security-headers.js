// Security headers for every response (OWASP A02). Static files served
// straight from the assets binding get the same headers from
// public/_headers - keep the two in sync.
//
// What they do:
//  - Strict-Transport-Security: browsers always use https for this host.
//  - Content-Security-Policy: where pages may load scripts, styles, fonts,
//    images and data from; anything else is blocked by the browser, so even
//    an injected script tag cannot run. The app's own pages load scripts
//    only from this site (Lucide is self-hosted). Images may come from any
//    https host because users and admins add logos and pictures by URL.
//    static.cloudflareinsights.com is allowed only for Cloudflare Web
//    Analytics, if it is ever turned on for the zone. gc.zgo.at and
//    *.goatcounter.com are allowed for the GoatCounter visit counter.
//  - frame-ancestors / X-Frame-Options: other sites cannot frame BloodNet
//    (clickjacking); the developer page still frames /api-docs.html.
//  - X-Content-Type-Options, Referrer-Policy, Permissions-Policy: no MIME
//    sniffing, only the origin is sent to other sites, and camera,
//    microphone, location and payment APIs are switched off.

export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self' https://static.cloudflareinsights.com https://gc.zgo.at",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://cloudflareinsights.com https://*.goatcounter.com",
  "frame-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

// /api-docs.html: Swagger UI from unpkg (pinned with SRI) and one inline
// script, allowed by its hash. Re-hash if that script changes.
export const DOCS_CSP = [
  "default-src 'self'",
  "script-src 'self' https://unpkg.com 'sha256-aZYfYULGkvs7jhfTLmdn+ThQu+zEdARWWlp397oioyg='",
  "style-src 'self' 'unsafe-inline' https://unpkg.com",
  "img-src 'self' data: https:",
  "connect-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

// API responses are data, never pages.
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

const COMMON = {
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

export function withSecurityHeaders(response, pathname) {
  if (!response || response.status === 101) return response;
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(COMMON)) out.headers.set(k, v);
  if (pathname.startsWith("/api/")) {
    out.headers.set("Content-Security-Policy", API_CSP);
    out.headers.set("X-Frame-Options", "DENY");
  } else {
    out.headers.set("Content-Security-Policy", (pathname === "/api-docs.html" || pathname === "/api-docs") ? DOCS_CSP : APP_CSP);
    out.headers.set("X-Frame-Options", "SAMEORIGIN");
  }
  return out;
}
