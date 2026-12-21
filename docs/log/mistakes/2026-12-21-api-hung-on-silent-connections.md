## 2026-12-21 — API hung for ~2h on connections that went silent

**PR:** fix/bootstrap-api-connection-hang
**Caught by:** production (UptimeRobot DOWN, `/readyz` 503 with database and Redis both `down`)

**What happened:** On 2026-12-20, from 07:02 to 08:54 UTC, the single warm API instance stopped serving. CPU sat near zero, so it was waiting rather than working. The worker reached the same database and Redis without trouble. Sentry recorded 565 Gmail webhook 500s, and every one was thrown inside `NodePgSession.transaction`. The instance recovered only when a new revision replaced it.

Three gaps, each proven by a test that goes red without its fix:

- **No Postgres read deadline.** node-postgres had no `query_timeout`, so a query on a silent socket (no FIN, no RST) waited forever.
- **Transactions leaked pool slots.** Drizzle's `transaction()` runs BEGIN outside its try/finally. When BEGIN fails, the client is never released, and pg-pool never reclaims a checked-out client whose connection ended. Each failure lost one of the 10 slots for the life of the process.
- **No Redis socket deadline.** API Redis clients had no `commandTimeout` or `socketTimeout`, so a command on a silent socket also waited forever.

**Unverified:** The trigger itself is unverified. Production logs were not readable when this was written, and the Sentry errors carry no message. So it is not known whether existing sockets went silent or whether new connections were also failing.

**Correct approach:** Every client that a request waits on needs two bounds:

- a deadline on the reply, so the caller stops waiting;
- a way to replace the connection, so the next caller does not inherit the dead socket.

A pool also needs a path that returns a checkout whose holder will never release it.

**Rule:** For a new network client on a request path, test it against a peer that stops answering without closing the connection. A peer that closes cleanly (`pg_terminate_backend`) does not prove this.

**Enforcement update:** Tests `redis-fail-fast.spec.ts`, plus the silent-relay tests in `api-database.integration.spec.ts`.
