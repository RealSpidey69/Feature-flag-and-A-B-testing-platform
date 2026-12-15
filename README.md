# Signal

Signal manages feature flags and A/B experiments. The admin dashboard edits flags and reports experiment results. A dependency-free browser and Node.js SDK evaluates a cached copy of the configuration.

## Run locally

Use Node.js 24.4 or newer and OpenSSL.

```sh
npm ci
export ADMIN_TOKEN="$(openssl rand -hex 32)"
npm start
```

Open http://127.0.0.1:3200 and paste the value of ADMIN_TOKEN. Create a flag, enter its default rollout and add segment rules as needed. SQLite retains flags, experiments and events in `data/signal.sqlite`. Set DB_PATH to change the database path. HOST and PORT default to 127.0.0.1 and 3200.

```mermaid
flowchart LR
  Admin[Admin dashboard] -->|Authenticated writes and results| API[Node.js service]
  SDK -->|Poll configuration with ETag| API
  SDK -->|Exposure and conversion events| API
  SDK --> Cache[Local cache and evaluation]
  API --> SQLite[(SQLite)]
```

## Evaluate flags and run an experiment

In a same-origin browser module, import from `/sdk.js`. In another app, run `npm pack ./sdk` from the checkout and install the resulting tarball. Import from `@realspidey69/flags-sdk` in that app. For cross-origin browser usage, set ALLOWED_ORIGINS on the server to a comma-separated list of exact origins, including scheme and port. Serve the browser app through HTTPS or localhost so Web Crypto is available.

```js
import { FlagClient } from "/sdk.js";

const client = new FlagClient({
  baseUrl: location.origin,
  pollMs: 15000,
  storage: localStorage,
  onError: console.error,
});

await client.refresh();
client.start();

const userId = "account-42";
if (await client.isEnabled("checkout-banner", userId, { plan: "pro" })) {
  // Render the banner.
}

const variant = await client.variant("checkout-layout", userId);
if (variant) {
  // Render the assigned experience, then await exposure before tracking conversion.
  await client.expose("checkout-layout", userId);
}

// Call from the success handler for the metric you selected.
// await client.convert("checkout-layout", userId);
// Call client.stop() when your app no longer needs polling.
```

Create the referenced flag and experiment in the dashboard first. The SDK defaults to a 30-second poll and keeps the last successful configuration on a fetch failure. Passing storage persists configuration across page reloads. Handle errors from the optional initial refresh according to your application's fallback behavior. A missing flag evaluates to false. An unknown experiment returns null.

### Targeting

A disabled flag always returns false. For enabled flags, rules run in list order. Conditions within a rule use AND, and allowed values within a condition use exact, case-sensitive string matching with OR. The first matching rule supplies the rollout percentage. Users outside those segments receive the default rollout.

SHA-256 hashes the flag key and user ID into a stable bucket. Raising a rollout keeps existing eligible users in the rollout if their segment is unchanged. Experiment assignment uses a separate hash domain and the experiment key. Keep the user ID stable across sessions. To change an experiment allocation, create a new experiment key so existing assignments and results retain their meaning.

### Events and results

One unique exposed user and at most one conversion count per experiment. A conversion requires an existing exposure and returns 409 otherwise. The server recomputes the variant and stores an experiment-scoped digest of the user ID. Log exposure only after the user sees the assigned treatment or control. Delivery of event writes is the caller's responsibility. SDK calls surface failures and same-user retries are safe.

The dashboard reports unique exposed and converted users, conversion rates, and a two-sided pooled two-proportion z-test at α = 0.05. The test waits until each arm has at least five expected conversions and five expected non-conversions under the pooled rate. Choose a metric and stopping point before looking at significance. Repeatedly checking for a significant result or choosing which users to expose based on assignment can invalidate the interpretation.

## API

| Method and path | Purpose |
| --- | --- |
| GET /v1/config | Read flag and experiment definitions. Supports conditional requests via ETag. |
| POST /v1/events | Record an exposure or conversion with `{key,userId,type}`. |
| PUT /admin/flags/:key | Create or replace a flag with `{key,enabled,rollout,rules}`. |
| POST /admin/experiments | Create an experiment with `{key,treatmentPercent}`. Duplicate keys return 409. |
| GET /admin/results | Read experiment counts and significance results. |

Admin endpoints require an Authorization Bearer header. Each flag rule has `{rollout,conditions}`, where each condition has `{attribute,values}`.

## Design decisions and trade-offs

- Configuration is readable by SDK clients. Store only settings clients can see, and use server-side authorization for permissions and entitlements.
- The loopback default is intended for trusted development. Events accept caller-supplied IDs. For production measurement, send events through an authenticated application server that binds IDs to sessions and restrict direct access to ingestion. CORS limits browser access across origins.
- Cached values can stay stale through extended outages. Account for that behavior when selecting a client fallback.
- SQLite avoids a separate database service and fits a single host. Use shared storage designed for multiple writers before distributing the service across hosts.

## Verify

Run `npm test` for evaluation, assignment, statistics and API/SDK integration tests. CI also validates the SDK package. The layout is `src/` for the application and statistics, `sdk/` for the client library, `public/` for the admin UI, and `test/` for automated verification.
