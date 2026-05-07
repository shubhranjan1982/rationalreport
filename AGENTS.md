# AGENTS.md

## Cursor Cloud specific instructions

### Overview

TradeBot Pro is a single-service Node.js/Express monolith with a MySQL 8.0+ backend and vanilla HTML/CSS/JS frontend (no build step). The app runs on port 3000 and serves both the API (`/api/*`) and the SPA (`index.html`).

### Services

| Service | Port | Notes |
|---------|------|-------|
| Express app | 3000 | `npm run dev` — no hot reload, restart manually after code changes |
| MySQL 8.0 | 3306 | Must be started before the app; root user with empty password for dev |

### Starting MySQL

MySQL must be running before the Express app starts. In the Cloud VM:

```bash
sudo mkdir -p /var/run/mysqld && sudo chown mysql:mysql /var/run/mysqld
sudo mysqld --user=mysql --datadir=/var/lib/mysql --port=3306 --bind-address=127.0.0.1 --socket=/var/run/mysqld/mysqld.sock --pid-file=/var/run/mysqld/mysqld.pid &
sleep 3
```

If the database hasn't been initialized yet:
```bash
mysql -u root -h 127.0.0.1 -P 3306 -e "CREATE DATABASE IF NOT EXISTS tradebot_pro CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
mysql -u root -h 127.0.0.1 -P 3306 tradebot_pro < setup.sql
```

### Running the app

```bash
npm run dev
```

The `.env` file must exist (see `.env.example`). For local dev, use:
- `DB_HOST=127.0.0.1`, `DB_USER=root`, `DB_PASS=` (empty), `DB_NAME=tradebot_pro`

### Gotchas

- **No hot reload**: The `dev` script is just `node server.js`. You must restart the process after code changes.
- **MySQL `--skip-grant-tables` disables networking**: If you need to bypass auth, you must also pass `--skip-networking=OFF` or first set up root without a password, then start normally.
- **Admin login endpoint**: Use `POST /api/auth/owner-login` with `{"username":"admin","password":"Ranju_1212"}`. The generic `/api/auth/login` uses the `email` field.
- **Password auto-upgrade**: On first login, the plaintext seed password is auto-hashed with bcrypt. Subsequent logins require the original password (bcrypt comparison).
- **No linter or test suite**: The project has no ESLint config, no test framework, and no CI. Lint/test commands are not available.
- **Session store**: Uses `express-mysql-session` — sessions table is auto-created on first app start.
