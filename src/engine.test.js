import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeHost,
  parseTargets,
  classifyVerdict,
  assembleResult,
  bulkDrCsv,
} from './engine.js'

test('normalizeHost strips scheme, path, www, port, and domain: prefix', () => {
  assert.equal(normalizeHost('https://www.Example.com/path?q=1'), 'example.com')
  assert.equal(normalizeHost('domain:spam.co.uk'), 'spam.co.uk')
  assert.equal(normalizeHost('user:pass@site.net:8080/x'), 'site.net')
  assert.equal(normalizeHost('not a domain'), null)
  assert.equal(normalizeHost('# comment'), null)
})

test('parseTargets dedupes, caps, and reports invalid tokens', () => {
  const r = parseTargets('a.com\nA.com\nhttps://a.com/x\nbad token\nb.com', 10)
  assert.deepEqual(r.hosts, ['a.com', 'b.com'])
  assert.equal(r.duplicatesRemoved, 2)
  assert.deepEqual(r.invalid, ['bad token'])

  const capped = parseTargets('a.com, b.com, c.com', 2)
  assert.deepEqual(capped.hosts, ['a.com', 'b.com'])
  assert.equal(capped.truncated, 1)
})

test('classifyVerdict applies the floor and the review band', () => {
  assert.equal(classifyVerdict(40, 30), 'pass')
  assert.equal(classifyVerdict(25, 30), 'review') // within 10 below
  assert.equal(classifyVerdict(15, 30), 'reject')
})

test('assembleResult sorts by DR, sinks failures, and rolls up the summary', () => {
  const result = assembleResult(
    [
      { domain: 'low.com', source: 'low.com', dr: 10 },
      { domain: 'high.com', source: 'high.com', dr: 80 },
      { domain: 'dead.com', source: 'dead.com', dr: null, error: 'Timed out' },
      { domain: 'mid.com', source: 'mid.com', dr: 45 },
    ],
    { minDr: 40 },
  )
  assert.deepEqual(
    result.rows.map((r) => r.domain),
    ['high.com', 'mid.com', 'low.com', 'dead.com'],
  )
  assert.equal(result.summary.ok, 3)
  assert.equal(result.summary.failed, 1)
  assert.equal(result.summary.maxDr, 80)
  assert.equal(result.summary.pass, 2) // high + mid
  assert.equal(result.summary.reject, 1) // low
})

test('bulkDrCsv includes the required Ahrefs attribution', () => {
  const result = assembleResult([{ domain: 'a.com', source: 'a.com', dr: 50 }], { minDr: null })
  const csv = bulkDrCsv(result)
  assert.match(csv, /Domain,Domain Rating,Verdict,Source/)
  assert.match(csv, /ahrefs\.com\/legal\/domain-rating-license/)
})
