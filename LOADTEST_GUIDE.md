# Accounting dashboard and concurrent load test

## Accounting dashboard

Start the application and sign in with an admin account that has the `analytics:read` permission. Open:

`http://localhost:3000/accounting.html`

The page reads live data from `GET /admin/accounting/report`. It is read-only. The report includes the trial balance, accounting equation, account balances, journal summary, recent journal entries, and reconciliation of wallet totals against customer liability ledger accounts (2001 Toman and 2002 USDT).

A balanced trial balance does not by itself prove that the accounting is correct. The wallet reconciliation and accounting equation must also pass.

## Isolated load-test setup

1. Create `.env.loadtest` from `.env.loadtest.example`. Use a dedicated MongoDB database named exactly `usdt_exchange_loadtest` and a dedicated Redis database (the example uses DB 1). Do not use production credentials or production databases.
2. Start Redis and confirm that the configured Redis database is reachable.
3. In terminal 2, prepare the isolated test users and system accounts (only if not already prepared):

   ```bash
   CONFIRM_LOADTEST_SEED=YES npx tsx scripts/seed-loadtest-users.ts
   CONFIRM_ACCOUNT_SEED=YES npx tsx scripts/seed-accounts.ts
   ```

4. Before each independent test run, make sure the API server is stopped, then reset the test database to a known baseline. The reset script defaults to dry-run and checks that the database contains exactly the 100 expected load-test users and wallets, with no transaction or journal records belonging to other users:

   ```bash
   npx tsx scripts/reset-loadtest-environment.ts
   ```

   Review the printed plan. To execute the reset, set `CONFIRM_LOADTEST_RESET=YES` in `.env.loadtest` and run the same command again. It deletes only load-test transactions, orders, deposits, withdrawals, and their journal records; retains users, wallets, system accounts, and transaction limits; sets every wallet to 20,000,000 Toman and 0 USDT; and creates one balanced opening journal entry in the same MongoDB transaction. Do not run the old opening-balance script after this reset.

5. In terminal 1, start the API using the dedicated test environment. The launcher loads `.env.loadtest` explicitly:

   ```bash
   npm run dev:loadtest
   ```

   Confirm that the server prints `Connected database: usdt_exchange_loadtest` and listens on port 3001.

6. Run a small preflight test first:

   ```bash
   npx tsx scripts/load-test.ts 100 all 20
   ```

   The runner first calls the protected `/wallet` endpoint with a generated token and checks that the API returns the exact same test user's ID. If the server and runner do not share the test JWT secret and database, the script aborts before sending any transaction load.

7. Run the requested full simultaneous test:

   ```bash
   CONFIRM_20K_LOADTEST=YES npx tsx scripts/load-test.ts 10000 all 10000
   ```

   This schedules 10,000 BUY requests and 10,000 WITHDRAW requests to start together: up to 10,000 in-flight workers per phase, 20,000 total. The runner uses 100 dedicated test users repeatedly; each request has a unique idempotency key. This is a high-impact stress test and may overload the local API process, MongoDB, Redis, or network. Run only against the isolated test environment.

8. After the run, verify wallet non-negativity, trial balance, accounting equation, and wallet-to-ledger reconciliation:

   ```bash
   npx tsx scripts/check-loadtest-state.ts
   ```

Reports are written under `reports/load-tests/`. Treat timeouts, network errors, authentication errors, and unexpected server errors as test failures; insufficient-funds rejections are expected when a wallet has no remaining balance.

## Interpretation

- `20,000 attempted` means the runner attempted both phases, not that 20,000 requests were successfully processed.
- `concurrencyPerPhase: 10000` means each phase has up to 10,000 worker requests in flight. It does not prove the server completed all requests at that concurrency.
- A successful result requires expected HTTP behavior plus the post-run state checks. Never infer correctness from a success percentage alone.


## Diagnosing server errors during load tests

- The API assigns every request an `X-Request-ID` before JSON parsing and routing.
- The load-test runner records that ID in each `requests.jsonl` result and includes it in `errors.log` samples.
- Every unexpected HTTP 500 and every `AppError` with status 500 is written as one JSON object per line to `logs/server-errors-YYYY-MM-DD.jsonl`.
- The diagnostic record includes request ID, method, path, authenticated user ID when available, duration, status, error name/message/stack, MongoDB error code/codeName, and transaction error labels when exposed by the driver.
- Caught errors in authentication and the auth rate limiter are also logged with their actual underlying error, even though their HTTP responses are 401 or 503.
- To investigate a failed request, copy its `requestId` from `requests.jsonl` and search for the same value in the server error log. Do not share `.env.loadtest`, JWTs, or authorization headers.
