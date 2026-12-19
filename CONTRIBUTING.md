# Contributing

## Branches and commits
- Work in a fork, branching from `main`: `fix/short-description`, `feat/…`, `docs/…`.
- One pull request, one task. If it is a site ticket, include its number: `DEV-31: …`.
- Commit messages in English (Russian is fine too), in the imperative mood: "Add chat filter".

## Code
- Node.js 24, ES modules, no TypeScript and no client-side frameworks.
- Strict CSP: no inline JS and no `innerHTML` with user text; use `textContent`.
- Site text is written in Russian; the English translation lives in `src/i18n/en.json`. Check for untranslated strings with `node scripts/i18n-extract.mjs`.
  Mark user content (messages, names) with `data-noi18n` so it is not translated.
- DB schema changes go to `src/db/schema.sql`, using only `CREATE … IF NOT EXISTS` and safe migrations: the server holds live data.
- ABM money and balances only through the `ledger`/`wallet` services, never a direct balance `UPDATE`.

## Before a pull request
```bash
npm test
npm run build
```
A new feature needs a new test in `test/`. Test helpers: `test/helpers.js` (`startApp`, `registerUser`, an agent with cookies and CSRF).

## Do not send
- Secrets, server addresses and passwords, real wallet keys, database dumps.
- Built files in `public/build/`: they are built on deploy.
