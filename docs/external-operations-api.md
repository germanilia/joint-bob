# External Operations API

The API prefix is `/api/external/v1` on the Joint Bob node that owns the automations. Use HTTPS. Send the bearer key from your application's server.

Set `JOINT_BOB_EXTERNAL_API_GRANTS_FILE` to an absolute path readable by the Joint Bob service. The file contains a JSON array. Each entry has an integration `id`, one `projectId`, the key's lowercase hexadecimal SHA-256 digest in `sha256`, and its `scopes`. Generate each key with at least 32 random bytes and store its base64url value in the application's secret store. To revoke a key, replace the grants file atomically with a copy that omits the grant. Give dev and production separate grants. A dev grant may read the production project for comparison. Use a test project for dev edits.

| Route | Scope |
| --- | --- |
| `GET /projects` | Any grant |
| `GET /projects/{projectId}/automations` and `GET /projects/{projectId}/automations/{id}` | `automations:read` |
| `GET /projects/{projectId}/executions` and `GET /projects/{projectId}/statistics` | `executions:read` |
| `GET /projects/{projectId}/changes` | `automations:read` |
| `PATCH /projects/{projectId}/automations/{id}` | `automations:toggle` or `instructions:write`, according to the fields sent |
| `GET /system/health` | `machine:read` |
| `GET /projects/{projectId}/snapshot` | `snapshot:read` and a local `snapshotFile` in the grant |

`instructions:read` adds agent instructions to automation reads. Grant `instructions:write` only to a trusted server. The edited agent runs with the tools and accounts already configured for that automation.

Execution history accepts `since` as an ISO timestamp, `status`, and `limit` between 1 and 500. The default time range covers 30 days. Pass the returned `nextCursor` with the same filters to get the next page. Statistics include the last 24 hours and any still-queued or running executions.

An edit accepts `enabled`, `instructions`, or both, plus an optional `actor` with `id` and `name`. Send the automation's quoted `revision` in `If-Match`. Reuse the same `Idempotency-Key` and request when retrying an uncertain response. A stale revision returns 412. Reusing a key for a different edit returns 409. The response includes the saved automation metadata and its audit record.

The snapshot route serves the configured project collector's JSON file. Publish it by atomic rename and give Joint Bob its final path. The collector must scope and redact its own output before publishing it.
