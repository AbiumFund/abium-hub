<p align="center">
  <a href="https://abiumhub.ru"><img src="https://raw.githubusercontent.com/AbiumFund/AbiumFund/main/assets/chain.gif" width="100%" alt="Abium"></a>
</p>

<h1 align="center">Abium Hub, first version</h1>

<p align="center">The code of the original community site, kept for reference.</p>

<p align="center">
  <a href="https://abiumhub.ru">Website</a> ·
  <a href="https://abiumhub.ru/developers">Developers</a> ·
  <a href="https://github.com/AbiumFund">Abium on GitHub</a> ·
  <a href="https://t.me/abiumhub">Telegram</a>
</p>

> [!NOTE]
> This code is from December 2026, when Abium was an EVM network. Since then the network has moved to its own Rust node, and the site has become an explorer and a wallet.
> To build for the current network, start with the [developer page](https://abiumhub.ru/developers). Nothing in `abium-node/` or `archive/` works with it.

## What's inside

| Folder | Contents |
| --- | --- |
| `src/` | Express 5 server: routes, services, database schema, translations |
| `views/` | EJS pages and shared partials |
| `public/` | Styles, client scripts and images |
| `test/` | Tests for `node --test` |
| `scripts/` | Asset build, first administrator, starter topics |
| `abium-node/` | Node of the former EVM network |
| `archive/contracts/` | **Do not use.** Smart contracts of the former EVM network: never audited, with [known problems](archive/contracts/README.md) |

The database is SQLite through the built-in `node:sqlite`, with no external services. The repository holds no keys, passwords or user data.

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
Four tests are known to fail: "registration", "forum", "wallet" and "roles".

## Security

Do not report vulnerabilities in public issues: contact the team via the "Support" section on the site or the contacts in [security.txt](https://abiumhub.ru/.well-known/security.txt).
Never commit `.env`, `*.db` databases, `*.key` keys or `keystore.json`; they are already in `.gitignore`.

## License

The code is open for study and for improvements via pull requests. Use in other projects requires agreement with the Abium team.
