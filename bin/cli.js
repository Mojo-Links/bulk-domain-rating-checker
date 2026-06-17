#!/usr/bin/env node
/**
 * Bulk Domain Rating Checker CLI.
 *
 * Reads domains from file arguments and/or stdin, looks up Ahrefs Domain Rating
 * for each (bounded concurrency, per-request timeout, overall deadline), and
 * prints a sorted table plus an optional CSV. No API key: it uses Ahrefs' free
 * public DR endpoint.
 *
 *   bulk-dr domains.txt
 *   bulk-dr domains.txt --min-dr 30
 *   cat domains.txt | bulk-dr --min-dr 30 --csv out.csv
 */

import { readFileSync, writeFileSync } from 'node:fs'
import {
  parseTargets,
  assembleResult,
  bulkDrCsv,
  verdictLabel,
  AHREFS_ATTRIBUTION,
  MAX_TARGETS,
} from '../src/engine.js'

const AHREFS_DR_ENDPOINT = 'https://api.ahrefs.com/v3/public/domain-rating-free'
const FETCH_TIMEOUT_MS = 6000 // per-domain
const OVERALL_DEADLINE_MS = 45000 // stop dispatching new lookups past this
const CONCURRENCY = 8

function parseArgs(argv) {
  const opts = { files: [], minDr: null, csv: null, max: MAX_TARGETS }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') opts.help = true
    else if (a === '--min-dr') opts.minDr = clampDr(Number(argv[++i]))
    else if (a === '--csv') opts.csv = argv[++i]
    else if (a === '--max') opts.max = Math.max(1, Number(argv[++i]) || MAX_TARGETS)
    else if (a.startsWith('--min-dr=')) opts.minDr = clampDr(Number(a.split('=')[1]))
    else if (a.startsWith('--csv=')) opts.csv = a.split('=')[1]
    else if (a.startsWith('--max=')) opts.max = Math.max(1, Number(a.split('=')[1]) || MAX_TARGETS)
    else if (a.startsWith('-')) fail(`Unknown flag: ${a}`)
    else opts.files.push(a)
  }
  return opts
}

function clampDr(n) {
  if (!Number.isFinite(n)) return null
  return Math.min(100, Math.max(0, Math.round(n)))
}

function fail(msg) {
  process.stderr.write(`Error: ${msg}\n`)
  process.exit(1)
}

const HELP = `bulk-domain-rating-checker

Bulk-check Ahrefs Domain Rating (DR) for a list of domains. No API key needed.

Usage:
  bulk-dr [files...] [options]
  cat domains.txt | bulk-dr [options]

Options:
  --min-dr <0-100>   Flag each domain pass / review / reject against this floor
  --csv <path>       Also write a spreadsheet-ready CSV report
  --max <n>          Max domains to look up (default ${MAX_TARGETS})
  -h, --help         Show this help

Input may be newline- or comma-separated. URLs, www., and "domain:" prefixes
are normalized to registrable hosts; duplicates and junk are dropped.

DR values are fetched from Ahrefs' free public endpoint and are subject to the
Ahrefs Domain Rating License (attribution required):
https://ahrefs.com/legal/domain-rating-license
`

async function readStdin() {
  if (process.stdin.isTTY) return ''
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

async function lookupOne(host) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const url = `${AHREFS_DR_ENDPOINT}?target=${encodeURIComponent(host)}`
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })

    if (res.status === 429) {
      return { domain: host, source: host, dr: null, error: 'Rate limited by Ahrefs' }
    }
    if (!res.ok) {
      return { domain: host, source: host, dr: null, error: `Lookup failed (HTTP ${res.status})` }
    }

    const data = await res.json().catch(() => null)
    const dr = data?.domain_rating?.domain_rating
    if (typeof dr !== 'number' || !Number.isFinite(dr)) {
      return { domain: host, source: host, dr: null, error: 'No rating returned' }
    }

    return { domain: host, source: host, dr: Math.round(dr * 10) / 10 }
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError'
    return {
      domain: host,
      source: host,
      dr: null,
      error: aborted ? 'Timed out' : 'Could not reach Ahrefs',
    }
  } finally {
    clearTimeout(timer)
  }
}

/** Resolve DR for every host with bounded concurrency and an overall deadline. */
async function lookupAll(hosts) {
  const deadline = Date.now() + OVERALL_DEADLINE_MS
  const results = new Array(hosts.length)
  let cursor = 0

  async function worker() {
    while (true) {
      const i = cursor++
      if (i >= hosts.length) return
      const host = hosts[i]
      if (Date.now() >= deadline) {
        results[i] = { domain: host, source: host, dr: null, error: 'Timed out' }
        continue
      }
      results[i] = await lookupOne(host)
    }
  }

  const workers = Array.from({ length: Math.min(CONCURRENCY, hosts.length) }, worker)
  await Promise.all(workers)
  return results
}

function renderTable(result) {
  const rows = result.rows
  const domW = Math.max(6, ...rows.map((r) => r.domain.length))
  const head = `${'DOMAIN'.padEnd(domW)}  ${'DR'.padStart(5)}  VERDICT`
  const lines = [head, '-'.repeat(head.length)]
  for (const r of rows) {
    const dr = r.dr === null ? '  err' : String(r.dr).padStart(5)
    const v = r.dr === null ? r.error || 'error' : verdictLabel(r.verdict)
    lines.push(`${r.domain.padEnd(domW)}  ${dr}  ${v}`)
  }
  return lines.join('\n')
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write(HELP)
    return
  }

  let raw = ''
  for (const f of opts.files) {
    try {
      raw += readFileSync(f, 'utf8') + '\n'
    } catch {
      fail(`Could not read file: ${f}`)
    }
  }
  raw += await readStdin()

  const parsed = parseTargets(raw, opts.max)
  if (parsed.hosts.length === 0) {
    fail('No valid domains found. Pass a file or pipe hostnames like example.com, one per line.')
  }

  process.stderr.write(`Looking up ${parsed.hosts.length} domain(s)...\n`)
  const lookups = await lookupAll(parsed.hosts)
  const result = assembleResult(lookups, {
    minDr: opts.minDr,
    duplicatesRemoved: parsed.duplicatesRemoved,
    invalid: parsed.invalid,
    truncated: parsed.truncated,
  })

  process.stdout.write(renderTable(result) + '\n\n')

  const s = result.summary
  const bits = [`${s.ok} ok`, `${s.failed} failed`]
  if (s.avgDr !== null) bits.push(`avg DR ${s.avgDr}`)
  if (opts.minDr !== null) bits.push(`${s.pass} pass / ${s.review} review / ${s.reject} reject`)
  process.stdout.write(bits.join('  |  ') + '\n')

  if (parsed.duplicatesRemoved) process.stderr.write(`(${parsed.duplicatesRemoved} duplicate(s) removed)\n`)
  if (parsed.invalid.length) process.stderr.write(`(${parsed.invalid.length} unrecognized token(s) skipped)\n`)
  if (parsed.truncated) process.stderr.write(`(${parsed.truncated} domain(s) over the --max cap were skipped)\n`)
  if (lookups.some((l) => l.error === 'Rate limited by Ahrefs')) {
    process.stderr.write('(some lookups were rate-limited by Ahrefs; retry those later)\n')
  }

  if (opts.csv) {
    writeFileSync(opts.csv, bulkDrCsv(result))
    process.stderr.write(`CSV written to ${opts.csv}\n`)
  }

  process.stdout.write(`\n${AHREFS_ATTRIBUTION}\n`)
}

main().catch((err) => fail(err?.message || String(err)))
