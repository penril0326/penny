# penny

> *A penny saved is a penny earned.*

**penny** is a small, self-hosted web app for tracking your monthly expenses.
It runs as a single Node.js process with an embedded SQLite database and has
**zero npm dependencies**. It's built to run on a home server or NAS such as Synology.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Node.js >= 22.13](https://img.shields.io/badge/node-%3E%3D22.13-brightgreen)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-lightgrey)

## Why penny?

Every household has a Chief Financial Officer. In mine, she is also the Chief Shopping Officer.

penny was built in the hope that clear monthly numbers might gently restrain my wife's
spending urges. *("Darling, the trend chart says we spent 40% more on 日用品 this month.")*

Early results are mixed. The charts are beautiful, though, and she says the dark mode is cute.

> ⚠️ Side effects may include your own expenses being audited.
> The author accepts no responsibility for any marital disputes caused by this software
> (see the *"AS IS, WITHOUT WARRANTY OF ANY KIND"* clause in the [LICENSE](LICENSE)).

> **Note:** The user interface is currently in Traditional Chinese (繁體中文).
> Amounts are whole numbers. Each expense is recorded in JPY or TWD, and totals are kept separate per currency.

## Features

- **Monthly ledger**: add, edit and delete expenses for each month. See the monthly total,
  the change from last month, the daily average and a per-category breakdown.
- **Subcategories & split bills**: every category can have subcategories (e.g. 餐飲 › 午餐).
  One expense can be split into several line items, such as a rent bill made up of
  rent, a management fee and utilities. The total is the sum of its items and counts toward
  the main category, and the category breakdown expands to show each item.
- **Recurring expenses**: define fixed monthly costs such as rent, phone bills and
  subscriptions, then add them to any month with one click. They are never added twice.
- **Trends**: a bar chart of your spending over the last 12 months.
- **Categories**: create, rename, recolor and reorder categories. A category that is
  still in use is archived instead of deleted.
- **CSV export**: export everything to CSV. The file opens correctly in Excel (UTF-8 BOM).
- **Mobile-friendly**: responsive layout with automatic dark mode. You can add it to your home screen.
- **Optional password**: protect the app with HTTP Basic Auth through an environment variable.
- **Simple storage**: all data lives in a single SQLite file.

## Tech stack

| Layer    | Choice                                                                    |
|----------|---------------------------------------------------------------------------|
| Backend  | Node.js built-in `http` module + [`node:sqlite`](https://nodejs.org/api/sqlite.html) |
| Frontend | Plain HTML / CSS / JavaScript, no build step                              |
| Database | SQLite (WAL mode)                                                         |
| Deploy   | Docker / Docker Compose                                                   |

Because penny relies only on Node.js built-ins, nothing has to be compiled natively.
That makes it painless to run on ARM-based NAS devices.

## Quick start

### With Docker (recommended)

Prebuilt images for `linux/amd64` and `linux/arm64` are published to the GitHub Container Registry
as `ghcr.io/penril0326/penny`. All you need is [`docker-compose.yml`](docker-compose.yml):

```bash
mkdir penny && cd penny
curl -O https://raw.githubusercontent.com/penril0326/penny/main/docker-compose.yml
docker compose up -d
```

Then open <http://localhost:3000>.

To build from source instead (for development):

```bash
git clone https://github.com/penril0326/penny.git
cd penny
docker compose -f compose.dev.yml up -d --build
```

### With Node.js

Requires **Node.js 22.13 or later**.

```bash
git clone https://github.com/penril0326/penny.git
cd penny
npm start
```

The database is created at `./data/expense.db` on first run.

## Configuration

penny is configured through environment variables. In Docker, set them in `docker-compose.yml`.

| Variable       | Description                                                       | Default                 |
|----------------|-------------------------------------------------------------------|-------------------------|
| `PORT`         | Port to listen on                                                 | `3000`                  |
| `DB_PATH`      | Path to the SQLite database file                                  | `./data/expense.db` (`/data/expense.db` in Docker) |
| `APP_PASSWORD` | Turns on HTTP Basic Auth. Any username works; only the password is checked. | *(disabled)* |
| `TZ`           | Time zone used to decide the current month                        | system default          |

## Deploying on Synology NAS

1. Install **Container Manager** from the Package Center (DSM 7.2+).
2. Create a folder such as `/docker/penny` and put only [`docker-compose.yml`](docker-compose.yml) in it.
3. In Container Manager, go to **Project**, click **Create**, choose that folder, and select
   *Use existing docker-compose.yml*. The image is downloaded from GHCR, so nothing is built on the NAS.
4. Open `http://<your-nas-ip>:3000`.

**Remote access.** If you want to reach penny from outside your home network, either:
- put it behind DSM's reverse proxy with HTTPS and set `APP_PASSWORD`, or
- keep it private and connect over a VPN such as Tailscale.

## Backup

All data is stored in the `data/` directory. Because SQLite runs in WAL mode, back up the
**whole directory** (`expense.db`, `expense.db-wal` and `expense.db-shm`), not only the
`.db` file. On Synology, Hyper Backup works well for this.

## Updating

```bash
docker compose pull
docker compose up -d
```

On Synology: **Container Manager → Project → penny → Action → Build** pulls the latest image.
Your data in `data/` is not affected. Database migrations run automatically on startup.

## Releases

Pushing a tag such as `v1.2.0` builds and publishes `ghcr.io/penril0326/penny:1.2.0`, `:1.2` and `:latest`.
Every push to `main` publishes `:main` for testing. See [`.github/workflows/docker.yml`](.github/workflows/docker.yml).

## API

penny exposes a small JSON API, which the frontend uses.

| Method              | Endpoint                               | Description                                   |
|---------------------|----------------------------------------|-----------------------------------------------|
| `GET`               | `/api/expenses?month=YYYY-MM`          | List the expenses for a month                 |
| `POST`              | `/api/expenses`                        | Create an expense `{date, category_id, note, amount}` or `{..., items: [{category_id, amount}]}` |
| `PUT` / `DELETE`    | `/api/expenses/:id`                    | Update or delete an expense                   |
| `GET`               | `/api/summary?month=YYYY-MM`           | Monthly total, previous month's total, per-category totals |
| `GET`               | `/api/trend?month=YYYY-MM&months=12`   | Totals per month                              |
| `GET` / `POST`      | `/api/categories`                      | List or create categories                     |
| `PUT` / `DELETE`    | `/api/categories/:id`                  | Update or delete (archive) a category         |
| `GET` / `POST`      | `/api/recurring`                       | List or create recurring expenses             |
| `PUT` / `DELETE`    | `/api/recurring/:id`                   | Update or delete a recurring expense          |
| `POST`              | `/api/recurring/apply`                 | Add recurring expenses to a month `{month}`   |
| `GET`               | `/api/export.csv`                      | Export all expenses as CSV                    |

## Project structure

```
penny/
├── server.js            # HTTP server, JSON API and SQLite schema
├── public/
│   ├── index.html       # Single-page UI
│   ├── app.js           # Frontend logic
│   └── style.css        # Styles (light / dark)
├── Dockerfile
├── docker-compose.yml   # deploy: pulls the image from GHCR
├── compose.dev.yml      # development: builds from source
├── .github/workflows/   # builds and publishes the Docker image
└── package.json
```

## Data model

- **categories**: `id, name, color, sort_order, archived, parent_id` (two levels: main category → subcategory)
- **expenses**: `id, date, amount, currency, category_id, note, recurring_id, created_at` (`currency` is `JPY` or `TWD`; `category_id` is always a main category)
- **expense_items**: `id, expense_id, category_id, amount` (optional line items, each a subcategory of the expense's category; `amount` of the expense is their sum)
- **recurring** / **recurring_items**: the same shape for monthly templates

If a recurring expense's day is later than the last day of a month (for example the 31st
in November), it is recorded on that month's last day.

### Migrations

The schema version is stored in SQLite's `PRAGMA user_version`. On startup, penny applies any
pending migrations in `server.js`. Before upgrading a database that already holds data, it
writes a backup next to it (`expense.db.bak-v<old>-<timestamp>`).

## Contributing

This is a personal side project, but issues and pull requests are welcome.

## License

Released under the [MIT License](LICENSE).
