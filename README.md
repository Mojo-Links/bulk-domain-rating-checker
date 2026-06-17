# Bulk Domain Rating Checker

Bulk-check [Ahrefs Domain Rating](https://ahrefs.com/domain-rating) (DR) for a list of domains from the command line. Paste in a messy list of domains or URLs, get back a clean, sorted table of DR values with an optional pass/review/reject verdict against a DR floor you set.

No API key. It uses Ahrefs' free public Domain Rating endpoint.

Built and maintained by [Mojo Links](https://mojolinks.com), a link-building and semantic SEO agency. There's also a hosted, no-install version here: **[mojolinks.com/tools/bulk-domain-rating-checker](https://mojolinks.com/tools/bulk-domain-rating-checker/)**.

## Why

DR is a fast first gate when qualifying link prospects. Checking domains one at a time is slow, and most bulk checkers want a paid API key. This does a list at once, locally, with sensible defaults: it normalizes URLs and `www.`/`domain:` prefixes to registrable hosts, drops duplicates and junk, runs lookups with bounded concurrency, and sorts the strongest domains to the top.

## Install

Requires Node.js 18+ (for built-in `fetch`).

```bash
# run without installing
npx bulk-domain-rating-checker domains.txt

# or install globally for the `bulk-dr` command
npm install -g bulk-domain-rating-checker
```

## Usage

```bash
# from a file
bulk-dr domains.txt

# flag each domain against a DR floor of 30
bulk-dr domains.txt --min-dr 30

# pipe from stdin and also save a CSV
cat domains.txt | bulk-dr --min-dr 30 --csv report.csv
```

Input can be newline- or comma-separated, and tolerates full URLs, `www.`, and `domain:` prefixes (handy when pasting from a disavow file).

### Example

```
$ bulk-dr --min-dr 40 <<EOF
ahrefs.com
https://www.smashingmagazine.com/blog
some-tiny-blog.example
ahrefs.com
EOF
Looking up 3 domain(s)...
DOMAIN                   DR  VERDICT
-----------------------------------------
ahrefs.com             90.0  Above floor
smashingmagazine.com   88.0  Above floor
some-tiny-blog.example  err  No rating returned

2 ok  |  1 failed  |  avg DR 89  |  2 pass / 0 review / 0 reject
(1 duplicate(s) removed)

Domain Rating by Ahrefs (https://ahrefs.com/). Provided as is, without warranty. Subject to the Ahrefs Domain Rating License: https://ahrefs.com/legal/domain-rating-license
```

(DR values above are illustrative.)

## Options

| Flag | Description |
| --- | --- |
| `--min-dr <0-100>` | Flag each domain `pass` / `review` / `reject` against this floor. Domains within 10 DR below the floor are `review`. |
| `--csv <path>` | Also write a spreadsheet-ready CSV report. |
| `--max <n>` | Max domains to look up (default 100). |
| `-h`, `--help` | Show help. |

## Use as a library

The parsing and reporting logic is exported as pure, network-free functions:

```js
import { parseTargets, assembleResult, bulkDrCsv } from 'bulk-domain-rating-checker'

const { hosts } = parseTargets('ahrefs.com\nhttps://moz.com/')
// ...fetch DR for each host however you like, then:
const result = assembleResult(lookups, { minDr: 30 })
console.log(bulkDrCsv(result))
```

## Data, attribution, and rate limits

Domain Rating values are fetched from Ahrefs' free public endpoint and remain the property of Ahrefs. Their use is governed by the [Ahrefs Domain Rating License](https://ahrefs.com/legal/domain-rating-license), which **requires attribution to Ahrefs wherever DR is shown**. This tool prints that attribution with its output and writes it into the CSV; please keep it intact.

The free endpoint is rate-limited. The tool caps a run at 100 domains by default and runs at modest concurrency to stay polite; if you see "rate limited," retry those domains later.

## License

[MIT](./LICENSE) for the code in this repository. The DR data it fetches is Ahrefs' and carries Ahrefs' own license (see above).
