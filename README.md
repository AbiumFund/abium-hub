# Abium Hub

Community site for the Abium network: forum, messenger, leaderboard, ABM wallet and developer tickets.
Live version: [abiumhub.ru](https://abiumhub.ru).

This repository is the open copy of the code for developers: fork it, build a feature or a fix, and send a pull request.
It contains no secrets: keys, passwords, the database and server settings live only on the server.

## What's inside

| Folder | Contents |
| --- | --- |
| `src/` | server: Express 5, routes (`routes/`), business logic (`services/`), DB schema (`db/schema.sql`), translations (`i18n/`) |
| `views/` | EJS templates: pages and shared partials |
| `public/` | styles, client scripts, images, emoji |
| `test/` | tests (`node --test`) |
| `scripts/` | asset build, admin creation, starter topics |
| `abium-node/` | Abium network node (PoA EVM, chain id 7177) |
| `contracts/` | ABM, WABM, AbiumVault and other smart contracts (Hardhat) |

The database is SQLite via the built-in `node:sqlite`, no external services required.

## Running locally

Requires Node.js 24 or newer.

```bash
git clone https://github.com/<your-username>/abium-hub.git
cd abium-hub
npm install             # required: installs express, esbuild and the other dependencies
cp .env.example .env    # set APP_SECRET to a random string
npm run build
npm run dev             # http://localhost:3100
```

On Windows PowerShell use `copy .env.example .env` instead of `cp`.
If you see `ERR_MODULE_NOT_FOUND: Cannot find package 'express'` (or `'esbuild'`), the dependencies are not installed: run `npm install` in the project folder first.

First administrator and starter topics:

```bash
npm run admin:create -- admin admin@example.test
npm run seed -- admin
```

Without SMTP, emails (address confirmation, password reset) are not sent but saved to `data/outbox`; you can read them in the admin panel → "Mail".

## Tests

```bash
npm test
```

Tests start the app with an in-memory database, no setup needed.
Four old tests currently fail ("registration", "forum", "wallet", "roles"): fixing them is a good first task.

## Proposing a change

Details are in [CONTRIBUTING.md](CONTRIBUTING.md). In short:

1. Fork → branch `fix/…` or `feat/…`.
2. Changes + a test; `npm test` and `npm run build` with no new failures.
3. A pull request describing what was done and how to check it.

Found a bug or have an idea? Open an issue using a template. Site tickets (DEV-N) are tracked on the site itself; you can reference the number in an issue.

## Security

Do not report vulnerabilities in public issues: contact the team via the "Support" section on the site or the contacts in [security.txt](https://abiumhub.ru/.well-known/security.txt).
Never commit `.env`, `*.db` databases, `*.key` keys or `keystore.json`; they are already in `.gitignore`.

## License

The code is open for study and for improvements via pull requests. Use in other projects requires agreement with the Abium team.
