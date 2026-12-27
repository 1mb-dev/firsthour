# Changelog

All notable changes to this project are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.2.0] - 2026-12-27

### Added

- The filter takes `+term` for words a row must have, and a space is enough before `+` or `-`
- An open tab refreshes when you come back to it, and every five minutes while visible

### Changed

- The filter treats US and United States, UK and United Kingdom, EU and European Union, and UAE and United Arab Emirates as the same
- A board's role in several places is one row, with a link for each
- Company names on board roles show the part that matches the board address, or the address itself
- A snapshot run reads at most 150 boards, and lists at most 25 roles from each and 150 in all
- A first visit counts rows the filter hid, so they are not marked new later
- A visit lasts until you have been away for half an hour
- The tagline names the seven-day window, and shows on phones
- The status line names a failed source without its error code
- A second workflow starts snapshots about every 2 hours; the GitHub schedule is the backup
- CI also runs on main daily and on manual dispatch, and tests Node 22 and 24

### Fixed

- A slow Hacker News lookup gets more time, and a failed one keeps the last good rows on the page
- The page gives up on a request after 15 seconds, and recovers after a malformed answer
- The status line says when a refresh failed or a source is incomplete, and dates older lists
- An empty list says when a source is missing data
- New and read marks survive source outages and page reloads
- The next-thread line stays on this month until its thread is out
- Typing in the filter no longer rebuilds the status line
- The filter no longer uses a pattern that Safari before 16.4 rejects
- A company's name no longer makes its Greenhouse roles count as remote
- Board job links are built from job ids, not read from the snapshot

## [0.1.0] - 2026-10-11

First release, live at https://firsthour.1mb.dev.

### Added

- Sources: the HN "Who is hiring?" thread, HN job stories, and the Ashby, Greenhouse and Lever boards of companies that posted in the last three threads.
- Selection: posting shape, deny list, remote gate, seven-day window, newest first.
- Board roles that ATS data marks remote but list by city read `Remote (New York)`.
- Page: groups by age (first hour, last 24 hours, this week), a filter mirrored in `?q=`, new-since-last-visit ticks, dimmed rows once read, auto/light/dark theme, and the expected time of the next thread. Job links open in a new tab.
- Logbook design language with a self-hosted font and one token block; see `docs/design.md`.
- Scheduled job (every 2 hours, hourly on days 1-5) that publishes the boards snapshot and the HN baseline to GitHub Pages; a Worker cron copies them into KV every 15 minutes.
- `/api/posts` cached for 5 minutes with a 24-hour last-good fallback, and an HN path that serves the baseline plus postings since its watermark.
- A strict CSP (same-origin only, plus a per-response nonce for the scripts Cloudflare injects).
- Deploy by workflow with a check that the active Worker deployment is this commit; `scripts/probe.mjs` for live checks.

[Unreleased]: https://github.com/1mb-dev/firsthour/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/1mb-dev/firsthour/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/1mb-dev/firsthour/releases/tag/v0.1.0
