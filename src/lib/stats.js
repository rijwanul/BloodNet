// Tiny daily event counters kept in D1 (table stat_counters, see schema.sql
// and arc/migration_seek_list_view.sql). Used for the admin dashboard's seek
// list view card - e.g. how often a tapped donor turned out to be unavailable.
//
// Both functions swallow errors on purpose: a missing table (migration not
// run yet) or a transient D1 error must never break the request that was only
// trying to record a statistic.

export async function bumpStat(db, key) {
  try {
    await db
      .prepare("INSERT INTO stat_counters (day, key, count) VALUES (date('now'), ?, 1) ON CONFLICT(day, key) DO UPDATE SET count = count + 1")
      .bind(key)
      .run();
  } catch {
    /* statistics only - see header comment */
  }
}

// { key: total } over the last `days` days (today included).
export async function getStatTotals(db, days = 7) {
  try {
    const { results } = await db
      .prepare("SELECT key, SUM(count) AS total FROM stat_counters WHERE day >= date('now', ?) GROUP BY key")
      .bind(`-${Math.max(1, days) - 1} days`)
      .all();
    const out = {};
    for (const r of results) out[r.key] = r.total;
    return out;
  } catch {
    return null;
  }
}
