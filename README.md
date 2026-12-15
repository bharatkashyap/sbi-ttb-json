# SBI TT buying rates

Downloads the current forex rate PDF **directly from SBI**, validates it, and
publishes dated JSON consumed by the FX worker. Routine refreshes do not depend
on the third-party historical PDF scraper or the GitHub tree API.

## Output

- `data/by-date/YYYY-MM-DD.json`: dated TT buying rates with SBI source URL and publication time
- `data/currency/<CUR>.json`: per-currency time series used by `fx-worker`
- `data/latest.json`: latest known rate per currency
- `data/pdf/YYYY-MM-DD.pdf`: validated source PDF for each direct scrape date

## Local run

Install Node.js 22+, `curl`, and Poppler (`brew install poppler` on macOS or
`apt-get install poppler-utils` on Ubuntu), then run:

```sh
npm test
npm run build
```

The download uses a browser user agent, HTTPS, bounded timeouts and retries.
HTTP errors, HTML responses, malformed tables, missing USD/THB rates, or a
publication date older than seven days fail the job without publishing new rates.
Dates and times come from the PDF itself, including weekends and holidays.
An older publication cannot replace newer data. Per-100 currency quotes are
normalized to INR per unit.

Existing historical data is retained. Today's PDF cannot recover missing past
dates; no rates are fabricated for those gaps.

## Historical recovery only

For a one-time recovery from original SBI PDFs, download them into a local
directory and run:

```sh
node scripts/import-sbi-history.mjs <pdf-directory> <https-archive-base-url>
```

This validates every PDF and table before writing, uses each PDF's printed date
and latest publication time, and refuses to overwrite an existing date. Archived
PDFs, their SHA-256 checksums and retrieval URLs are retained for provenance.
It adds no scheduled dependency on the archive. Non-publishing days have no
invented rate row.

The manual backfill workflow and `npm run backfill` retain the legacy archive
importer for historical recovery. They are not used by routine refreshes.

Optional env vars:

- `MODE=incremental|full` (default `incremental`)
- `MAX_FILES=100` to cap processed files (useful for manual backfill)
- `UPSTREAM_REPO=owner/repo` (default `skbly7/sbi-tt-rates-historical`)
- `UPSTREAM_REF=branch-or-sha` (default `master`)

## GitHub Actions

- `daily.yml`: direct SBI refresh at 04:17, 08:17, 12:17 and 16:17 UTC, or manually dispatched; failed scrapes fail the job
- `backfill.yml`: manual full backfill
