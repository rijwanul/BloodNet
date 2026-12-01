// Public developer API: /api/v1/... (API key required, per-developer limits).
// Kept separate from the website's own endpoints on purpose.
import { json, isValidBloodGroup, BLOOD_GROUPS } from "../lib/util.js";
import { normalizeBloodGroupParam, shortBloodGroupCode } from "../lib/blood-group.js";
import { getSettings } from "../lib/settings.js";
import { hashApiKey, devDefaults, usageSummary, blockedBy, recordHitStatements } from "../lib/developers.js";
import { resourcesPayload } from "./resources.js";
import { wakeSnoozedDonors } from "./seek.js";
import { DIVISIONS, SORT_MODES } from "../lib/resources.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "X-API-Key, Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

function reply(data, status = 200, extra = {}) {
  return json(data, { status, headers: { ...CORS, ...extra } });
}
function fail(status, code, message, extra = {}, headers = {}) {
  return reply({ ok: false, error: { code, message }, ...extra }, status, headers);
}

function readKey(request) {
  const direct = (request.headers.get("X-API-Key") || "").trim();
  if (direct) return direct;
  const auth = request.headers.get("Authorization") || "";
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : "";
}

// ---- endpoints ----
async function endpointResources(env, url) {
  const p = await resourcesPayload(env, url.searchParams);
  return reply({
    ok: true,
    page: p.page,
    hasMore: p.hasMore,
    sort: p.sort,
    resources: p.resources,
    categories: p.categories,
    divisions: p.divisions,
  });
}

async function endpointStatsDonors(env, url) {
  const raw = url.searchParams.get("bloodGroup");
  let wanted = null;
  if (raw !== null && raw.trim() !== "") {
    wanted = normalizeBloodGroupParam(raw);
    if (!isValidBloodGroup(wanted)) {
      return fail(400, "invalid_blood_group", "bloodGroup must be one of: " + BLOOD_GROUPS.join(", ") + " (encode + as %2B)");
    }
  }
  // Same "available" rule as the seek page: donors who are ON right now.
  await wakeSnoozedDonors(env.DB);
  const { results } = await env.DB
    .prepare("SELECT blood_group, COUNT(*) AS c FROM users WHERE is_donor = 1 AND eligibility_status = 'on' AND deleted = 0 GROUP BY blood_group")
    .all();
  const byGroup = {};
  for (const g of BLOOD_GROUPS) byGroup[g] = 0;
  let total = 0;
  for (const r of results) {
    if (r.blood_group in byGroup) { byGroup[r.blood_group] = r.c; total += r.c; }
  }
  // Link to the public seek page with the group pre-selected, in the same
  // form the app's share button makes (short bg code + a random cache id).
  const seekUrl = (g) => {
    const rnd = crypto.getRandomValues(new Uint32Array(1))[0].toString(36).padStart(4, "0").slice(0, 4);
    return `${url.origin}/seek?bg=${shortBloodGroupCode(g)}&i=${rnd}`;
  };
  if (wanted) return reply({ ok: true, bloodGroup: wanted, count: byGroup[wanted], url: seekUrl(wanted) });
  const urls = {};
  for (const g of BLOOD_GROUPS) urls[g] = seekUrl(g);
  return reply({ ok: true, total, byGroup, urls });
}

const ROUTES = {
  "/api/v1/resources": { id: "resources", run: endpointResources },
  "/api/v1/stats/donors": { id: "stats_donors", run: endpointStatsDonors },
};

export async function handleApiV1(request, env, ctx, path) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  // The API description is public and is not counted against anyone.
  if (path === "/api/v1/openapi.json" && request.method === "GET") {
    return reply(buildOpenApi(new URL(request.url).origin), 200, { "Cache-Control": "public, max-age=300" });
  }

  const route = ROUTES[path];
  if (!route) return fail(404, "not_found", "Unknown endpoint. See /api/v1/openapi.json");
  if (request.method !== "GET") return fail(405, "method_not_allowed", "Only GET is supported", {}, { Allow: "GET, OPTIONS" });

  const key = readKey(request);
  if (!key) return fail(401, "missing_api_key", "Send your API key in the X-API-Key header");

  const row = await env.DB
    .prepare(
      `SELECT k.id AS key_id, k.status AS key_status, d.*, d.status AS dev_status
         FROM api_keys k JOIN developers d ON d.id = k.developer_id
        WHERE k.key_hash = ?`
    )
    .bind(await hashApiKey(key))
    .first();
  if (!row || row.key_status !== "active") return fail(401, "invalid_api_key", "API key is invalid or disabled");
  if (row.dev_status !== "approved") return fail(403, "developer_not_active", "This developer account is not active");

  const settings = await getSettings(env.DB);
  if (!devDefaults(settings).enabled) return fail(503, "api_disabled", "The developer API is switched off right now");

  const summary = await usageSummary(env.DB, row, settings); // row.id is the developer id (d.*)
  const blocked = blockedBy(summary, route.id);
  if (blocked) {
    return fail(429, "limit_reached", `Usage limit reached: ${blocked}. Contact the site admin to raise it.`, {}, { "Retry-After": "86400" });
  }

  const resp = await route.run(env, new URL(request.url));
  if (resp.status < 400) {
    ctx.waitUntil(env.DB.batch(recordHitStatements(env.DB, row.key_id, row.id, route.id)).catch(() => {}));
  }
  return resp;
}

// ---- OpenAPI description (also feeds Swagger UI) ----
function buildOpenApi(origin) {
  return {
    openapi: "3.0.3",
    info: {
      title: "BloodNet Developer API",
      version: "1.0.0",
      description:
        "Read-only API of the BloodNet blood donor platform.\n\n" +
        "Send your API key in the `X-API-Key` header (or as `Authorization: Bearer <key>`). " +
        "Get a key by registering as a developer in the BloodNet app (More > Developers).\n\n" +
        "Each developer account has a monthly and an optional all-time usage limit. Only successful (2xx) calls are counted. " +
        "When a limit is reached the API answers `429`. No personal donor data is exposed.",
    },
    servers: [{ url: origin + "/api/v1" }],
    security: [{ ApiKeyAuth: [] }],
    tags: [{ name: "Resources" }, { name: "Stats" }],
    paths: {
      "/resources": {
        get: {
          tags: ["Resources"],
          summary: "List approved resources",
          description: "Apps, websites, clubs and organizations shared by the community. 20 items per page.",
          parameters: [
            { name: "category", in: "query", schema: { type: "string" }, description: "Category id or exact category name, e.g. `Website`." },
            { name: "division", in: "query", schema: { type: "string", enum: DIVISIONS }, description: "Division name (in Bengali). Nationwide resources always match." },
            { name: "sort", in: "query", schema: { type: "string", enum: SORT_MODES }, description: "Sort order. Defaults to the site's default." },
            { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          ],
          responses: {
            200: {
              description: "A page of resources",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      page: { type: "integer" },
                      hasMore: { type: "boolean" },
                      sort: { type: "string" },
                      resources: {
                        type: "array",
                        items: {
                          type: "object",
                          properties: {
                            id: { type: "integer" },
                            name: { type: "string" },
                            url: { type: "string" },
                            description: { type: "string" },
                            logoUrl: { type: "string" },
                            categoryId: { type: "integer" },
                            categoryName: { type: "string" },
                            division: { type: "string" },
                            area: { type: "string" },
                            isNew: { type: "boolean" },
                            contributor: { type: "string", nullable: true },
                          },
                        },
                      },
                      categories: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" } } } },
                      divisions: { type: "array", items: { type: "string" } },
                    },
                  },
                },
              },
            },
            401: { description: "Missing, invalid or disabled API key" },
            429: { description: "Usage limit reached" },
          },
        },
      },
      "/stats/donors": {
        get: {
          tags: ["Stats"],
          summary: "Number of available donors",
          description: "Donors who are switched ON right now (same rule as the seek page). Without `bloodGroup` returns the total and the count for every group.",
          parameters: [
            { name: "bloodGroup", in: "query", schema: { type: "string", enum: BLOOD_GROUPS }, description: "Optional. Encode `+` as `%2B`, e.g. `A%2B`." },
          ],
          responses: {
            200: {
              description: "Donor counts",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      total: { type: "integer", description: "Only without bloodGroup" },
                      byGroup: { type: "object", additionalProperties: { type: "integer" }, description: "Only without bloodGroup" },
                      bloodGroup: { type: "string", description: "Only with bloodGroup" },
                      count: { type: "integer", description: "Only with bloodGroup" },
                      url: { type: "string", description: "Only with bloodGroup. Seek page link for that group, e.g. https://example.org/seek?bg=an&i=4fbn" },
                      urls: { type: "object", additionalProperties: { type: "string" }, description: "Only without bloodGroup. Seek page link for every group." },
                    },
                  },
                },
              },
            },
            400: { description: "Invalid bloodGroup" },
            401: { description: "Missing, invalid or disabled API key" },
            429: { description: "Usage limit reached" },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        ApiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
      },
    },
  };
}
