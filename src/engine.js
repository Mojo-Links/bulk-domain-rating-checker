/**
 * Bulk Domain Rating Checker engine.
 *
 * Turns a messy paste of domains and URLs into a clean, de-duplicated list of
 * registrable hosts, then assembles looked-up Domain Rating (DR) values into a
 * sortable report with a per-domain prospect verdict.
 *
 * Pure functions only: no network access lives here so the engine stays
 * testable. The actual DR lookups happen in the CLI, which calls Ahrefs' free
 * public Domain Rating endpoint (no API key) and hands the results to
 * `assembleResult`.
 *
 * DR is Ahrefs' 0-100 logarithmic measure of a site's backlink-profile
 * strength. It is a first gate for qualifying link prospects, not a final
 * verdict, which is why the verdict here is framed against a DR floor the user
 * sets rather than a generic "good / bad" label.
 */

/** Hard cap on how many domains a single run will look up by default. */
export const MAX_TARGETS = 100

/**
 * Domains within this many DR points below the floor are flagged "review"
 * rather than "reject", since DR alone is too blunt to hard-reject a prospect
 * sitting just under the line.
 */
export const REVIEW_BAND = 10

// example.com, www.spam.co.uk, sub.site.net -- a registrable-looking host.
const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/**
 * Reduce a single pasted token to its registrable host. Strips a `domain:`
 * prefix, scheme, userinfo, port, path, query, and a leading `www.`. Returns
 * null when the token does not contain a valid-looking host.
 */
export function normalizeHost(token) {
  let s = String(token ?? '').trim()
  if (!s) return null

  // Drop anything from the first inline `#` comment marker.
  const hash = s.indexOf('#')
  if (hash !== -1) s = s.slice(0, hash).trim()
  if (!s) return null

  // Tolerate a leading `domain:` prefix (people paste from disavow files).
  s = s.replace(/^domain:/i, '').trim()

  // Strip scheme://
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')

  // Cut host from the first path / query / fragment delimiter.
  const delim = s.search(/[/?#]/)
  const rawHost = delim === -1 ? s : s.slice(0, delim)

  // Drop userinfo (user:pass@) and any :port, then lower-case and de-www.
  const host = rawHost
    .replace(/^[^@]*@/, '')
    .replace(/:\d+$/, '')
    .toLowerCase()
    .replace(/^www\./, '')

  return HOST_RE.test(host) ? host : null
}

/**
 * Parse a raw paste (newline- or comma-separated) into a unique, capped list of
 * registrable hosts plus diagnostics. Order of first appearance is preserved.
 */
export function parseTargets(raw, max = MAX_TARGETS) {
  const tokens = String(raw ?? '')
    .split(/[\n,]+/)
    .map((t) => t.trim())
    .filter(Boolean)

  const hosts = []
  const invalid = []
  const seen = new Set()
  let duplicatesRemoved = 0
  let truncated = 0

  for (const token of tokens) {
    const host = normalizeHost(token)
    if (!host) {
      invalid.push(token)
      continue
    }
    if (seen.has(host)) {
      duplicatesRemoved++
      continue
    }
    seen.add(host)
    if (hosts.length >= max) {
      truncated++
      continue
    }
    hosts.push(host)
  }

  return { hosts, invalid, duplicatesRemoved, truncated }
}

/** Classify a DR value against the user's DR floor: 'pass' | 'review' | 'reject'. */
export function classifyVerdict(dr, minDr) {
  if (dr >= minDr) return 'pass'
  if (dr >= minDr - REVIEW_BAND) return 'review'
  return 'reject'
}

/**
 * Turn resolved lookups into the final report: attach a verdict to each row,
 * sort by DR (highest first, failed rows last), and roll up the summary.
 *
 * Each lookup is { domain, source, dr (number|null), error? }.
 */
export function assembleResult(lookups, opts) {
  const minDr = opts.minDr

  const rows = lookups.map((l) => ({
    ...l,
    status: l.dr === null ? 'error' : 'ok',
    verdict: l.dr !== null && minDr !== null ? classifyVerdict(l.dr, minDr) : null,
  }))

  // Highest DR first; failed lookups sink to the bottom; ties break by domain.
  rows.sort((a, b) => {
    if (a.dr === null && b.dr === null) return a.domain.localeCompare(b.domain)
    if (a.dr === null) return 1
    if (b.dr === null) return -1
    if (b.dr !== a.dr) return b.dr - a.dr
    return a.domain.localeCompare(b.domain)
  })

  const scored = rows.filter((r) => r.dr !== null)
  const drValues = scored.map((r) => r.dr)
  const avgDr =
    drValues.length > 0
      ? Math.round((drValues.reduce((s, n) => s + n, 0) / drValues.length) * 10) / 10
      : null

  const summary = {
    total: rows.length,
    ok: scored.length,
    failed: rows.length - scored.length,
    avgDr,
    maxDr: drValues.length > 0 ? Math.max(...drValues) : null,
    minDrValue: drValues.length > 0 ? Math.min(...drValues) : null,
    pass: rows.filter((r) => r.verdict === 'pass').length,
    review: rows.filter((r) => r.verdict === 'review').length,
    reject: rows.filter((r) => r.verdict === 'reject').length,
  }

  return {
    rows,
    summary,
    minDr,
    duplicatesRemoved: opts.duplicatesRemoved ?? 0,
    invalid: opts.invalid ?? [],
    truncated: opts.truncated ?? 0,
  }
}

export const VERDICT_LABEL = {
  pass: 'Above floor',
  review: 'Review',
  reject: 'Below floor',
}

export function verdictLabel(v) {
  return v ? VERDICT_LABEL[v] : ''
}

function csvCell(v) {
  const s = String(v ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** Attribution required by the Ahrefs Domain Rating License. Keep with the data. */
export const AHREFS_ATTRIBUTION =
  'Domain Rating by Ahrefs (https://ahrefs.com/). Provided as is, without warranty. ' +
  'Subject to the Ahrefs Domain Rating License: https://ahrefs.com/legal/domain-rating-license'

/** Build a spreadsheet-ready CSV of the report (opens in Sheets / Excel). */
export function bulkDrCsv(result) {
  const rows = []
  rows.push('Bulk Domain Rating Report')
  if (result.minDr !== null) rows.push(['DR floor', result.minDr].join(','))
  rows.push(['Domains checked', result.summary.ok].join(','))
  if (result.summary.avgDr !== null) rows.push(['Average DR', result.summary.avgDr].join(','))
  rows.push('')
  rows.push(['Domain', 'Domain Rating', 'Verdict', 'Source'].join(','))
  for (const r of result.rows) {
    rows.push(
      [
        csvCell(r.domain),
        r.dr === null ? 'error' : r.dr,
        csvCell(r.verdict ? VERDICT_LABEL[r.verdict] : ''),
        csvCell(r.source),
      ].join(','),
    )
  }
  rows.push('')
  rows.push(AHREFS_ATTRIBUTION)
  return rows.join('\n') + '\n'
}
