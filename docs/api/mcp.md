# MCP server

`POST /api/mcp` connects AI assistants (Claude, ChatGPT, editor agents and other MCP hosts) to one organisation through the [Model Context Protocol](https://modelcontextprotocol.io). It is roadmap item 8.2 in three parts: the endpoint, settings and read tools (part A), tools that change data and the email template tools (part B), and OAuth 2.1 so hosted assistants can connect as a member (part C). Every tool is a thin wrapper over the [machine API](/api/machine-api)'s `lib/api/v1` reads and writes, so the API's tenancy, scope, field and idempotency rules hold for every call. People-facing instructions are in the help centre at `/help/developers/ai-assistants`.

## Key files

| Path | Role |
| --- | --- |
| `app/api/mcp/route.ts` | The endpoint: thin, calls `handleMcpRequest` |
| `lib/mcp/handler.ts` | Origin, credential, `mcp:use`, rate limit and organisation checks before the SDK sees the body; the JSON-RPC error shape |
| `lib/mcp/server.ts` | A fresh `McpServer` per request with only the tools that request may call (`mcpToolsFor`), the server `instructions`, and `run`, which catches every tool failure |
| `lib/mcp/tools.ts` | `MCP_TOOL_GROUPS`, the tool catalogue (group, scope, annotations), `visibleMcpTools`, `allowedMcpToolGroups` |
| `lib/mcp/writeTools.ts` | Tools that change data, over `lib/api/v1/writes.ts` and `performIdempotentWrite` |
| `lib/mcp/emailTemplateTools.ts` | Email template read, check and draft tools |
| `lib/mcp/resources.ts` | The `yuyu://` resources |
| `lib/mcp/settings.ts`, `lib/core/mcpSettings.ts`, `app/actions/mcp-settings.ts` | Loading and saving the organisation's MCP settings |
| `lib/mcp/usage.ts` | `McpUsageDay` counters and the 90-day cutoff |
| `lib/mcp/oauth/*` | OAuth: `authenticate.ts` (access tokens), `scopes.ts` (scopes against permissions), `tokens.ts` (value formats and lifetimes), `redirectUris.ts`, `metadata.ts` and `discovery.ts` (well-known documents), `http.ts` (form and client authentication parsing), `cleanup.ts` |
| `lib/core/mcpOAuth.ts` | Registration, consent, code exchange, refresh and revocation |
| `lib/core/mcpConnections.ts` | Connected-app lists and disconnecting; `revokeMcpGrantsForMembership`, `revokeMcpGrantsForUser` |
| `app/api/mcp/oauth/{register,token,revoke}/route.ts`, `app/oauth/authorize/page.tsx`, `app/actions/mcp-oauth.ts` | The OAuth endpoints and consent page |
| `app/.well-known/oauth-protected-resource/**`, `app/.well-known/oauth-authorization-server/route.ts` | Discovery documents |
| `app/dashboard/[orgSlug]/settings/mcp/page.tsx` | **Settings → AI assistants (MCP)** |
| `app/account/connected-apps/page.tsx` | **Account → Connected apps** |

## Endpoint

```http
POST /api/mcp
Authorization: Bearer <machine API credential or OAuth access token>
Content-Type: application/json
Accept: application/json, text/event-stream
```

- **Transport.** Streamable HTTP, stateless, JSON responses, built with the official `@modelcontextprotocol/sdk` (`WebStandardStreamableHTTPServerTransport` with no session id generator and `enableJsonResponse`). No session id is issued, nothing is kept between requests, and no server-sent event stream is opened.
- **Methods.** Only `POST` carries messages. `GET` and `DELETE` answer `405` with `Allow: POST`.
- **One message per request.** JSON-RPC batches are refused with `400`, so one request is one counted call. Bodies over 1 MiB (`MCP_MAX_BODY_BYTES`) are refused with `413`.
- **Protocol versions** are whatever the installed SDK supports. Responses carry `Cache-Control: no-store`.

### Request checks

`prepareMcpRequest` in `lib/mcp/handler.ts` runs these in order:

| Step | Refusal |
| --- | --- |
| 1. An `Origin` header other than the instance's own (`NEXT_PUBLIC_BASE_URL`; outside production also the request's origin). Hosts send no `Origin`; this is the transport's DNS-rebinding rule | `403 FORBIDDEN_ORIGIN` |
| 2. A machine API credential or an OAuth access token. Every failure, including a member no longer in the organisation, looks the same. A wrong secret for an existing API credential is counted and audited as on the [machine API](/api/machine-api) | `401 INVALID_CREDENTIAL`, with `WWW-Authenticate: Bearer realm="Yuyu MCP", resource_metadata="<origin>/.well-known/oauth-protected-resource/api/mcp"` (plus `error="invalid_token"` when a value was sent) |
| 3. The `mcp:use` scope | `403 INSUFFICIENT_SCOPE`, challenge `error="insufficient_scope", scope="mcp:use"` |
| 4. The `apiRead` bucket (600 a minute): per API client, shared with `/api/v1`; for OAuth, per member across all their grants | `429 RATE_LIMITED`, `Retry-After: 60` |
| 5. The organisation's MCP switch, read on every request, never cached | `403 MCP_DISABLED` |
| 6. The body: bounded read, no batch | `400` or `413 INVALID_REQUEST` |

Refusals use the JSON-RPC error shape with the API's code in `data` (`-32001` credential, `-32003` scope, switch and origin, `-32029` rate limit, `-32600` invalid request, `-32603` internal error). An unexpected failure here, such as the database or Redis being down, is `500 INTERNAL_ERROR` in the same shape. The proxy's per-address `global` bucket applies first, as for every `/api/` route, and for `/api/mcp` its `429` is JSON-RPC-shaped too.

```json
{ "jsonrpc": "2.0", "id": null, "error": { "code": -32001, "message": "A valid API credential or access token is required.", "data": { "code": "INVALID_CREDENTIAL" } } }
```

## Organisation settings

**Settings → AI assistants (MCP)** (`/dashboard/:orgSlug/settings/mcp`) needs the catalogue permission `mcp.manage`, which is owner-only and cannot be given to a custom role. MCP is off by default: `OrganisationMcpSettings` (migration `20270208190000_mcp_server`) holds `enabled` and the allowed `toolGroups`, and no row means off. The page shows the server address, setup steps for Claude Code, for clients configured with an `mcpServers` JSON key and for VS Code (`mcp.json`), the number of API clients that could connect, the connected members, and recent use (calls per tool over 7 and 30 days).

`updateMcpSettings` (`lib/core/mcpSettings.ts`) checks `mcp.manage`, locks the organisation row, saves and audits `MCP_SETTINGS_UPDATED` (the flag and group names only). Widening access (turning MCP on, or adding a group while it is on) needs a sign-in within the last 10 minutes; narrowing never does, so an owner can always switch assistants off at once.

### Tool groups

| Group | Label | Changes data |
| --- | --- | --- |
| `events` | Events and programme | No |
| `registrations` | Registrations | No (personal data) |
| `check_ins` | Check-ins | No (personal data) |
| `event_changes` | Create and publish events | Yes |
| `registration_changes` | Change registrations | Yes |
| `check_in_changes` | Check people in | Yes |
| `email_templates` | Email templates | No |
| `email_template_changes` | Save email template drafts | Yes (drafts only) |

The groups that change data are separate from the read groups, so an organisation that allowed `registrations` before part B never starts allowing changes. A stored group name the running release does not know allows nothing (`allowedMcpToolGroups`).

## Tools

A tool is listed only when the organisation allows its group **and** the caller holds its scope (`visibleMcpTools`), so an assistant never sees a tool it cannot call; an unlisted tool gets the SDK's "tool not found" error. Every input schema is a strict Zod object from `@/lib/zod`, and no tool takes an organisation argument.

### Read tools

Annotated `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`. Each declares the machine API's response schema as `outputSchema` and returns the API's DTO as `structuredContent` and as JSON text. Pages default to 25 items (at most 100) and use the API's cursors unchanged.

| Tool | Group | Scope | Wraps |
| --- | --- | --- | --- |
| `list_events`, `get_event` | `events` | `events:read` | `listApiEvents`, `getApiEvent` |
| `list_series`, `list_series_dates` | `events` | `series:read` | `listApiSeries`, `listApiSeriesDates` |
| `get_programme` | `events` | `programme:read` | `listApiSessions` and `listApiSpeakers`: both first pages, or one `part` page by page |
| `get_feedback_summary` | `events` | `feedback:read` | `getApiFeedbackSummary` |
| `list_registrations` | `registrations` | `registrations:read` | `listApiRegistrations`; `include` offers only the parts whose scope the caller holds |
| `list_registration_fields` | `registrations` | `participants:answers:read` | `listApiRegistrationFields` |
| `get_registration_counts` | `registrations` | `registrations:read` | `getApiRegistrationCounts`: counts by status, confirmed crew, checked in, and capacity. MCP only, no REST route |
| `list_teams` | `registrations` | `teams:read` | `listApiTeams` |
| `list_check_ins` | `check_ins` | `checkins:read` | `listApiCheckInChanges`: the settled feed, `cursor` or `since` |

### Tools that change data

Offered only to an API client credential, never to an OAuth grant (`mcpToolsFor` needs the request's `apiClientId`). Each runs the matching [machine API write](/api/machine-api#writes) as that client (`apiClientActor`), so the core's rules, the audit as `actorApiClientId`, webhooks after commit and the optional guest email (`notify`, capped at 200 a day per client) are exactly those of `/api/v1`.

| Tool | Group | Scope | Wraps | Hints |
| --- | --- | --- | --- | --- |
| `create_draft_event` | `event_changes` | `events:write` | `POST /api/v1/events` | additive |
| `update_draft_event` | `event_changes` | `events:write` | `PATCH /api/v1/events/:eventId` | destructive |
| `publish_event` | `event_changes` | `events:publish` | `POST …/publish` | destructive |
| `create_registration` | `registration_changes` | `registrations:write` | `POST …/registrations` | additive, open world |
| `approve_registration`, `reject_registration`, `promote_from_waitlist` | `registration_changes` | `registrations:manage` | `…/approve`, `…/reject`, `…/promote` | destructive, open world |
| `cancel_registration` | `registration_changes` | `registrations:manage` | `…/cancel` | destructive |
| `check_in`, `undo_check_in` | `check_in_changes` | `checkins:write` | `…/check-in`, `…/undo-check-in` | destructive |
| `list_email_template_kinds`, `get_email_template`, `validate_email_template` | `email_templates` | `email_templates:read` | The catalogue, the saved template and draft, `checkEmailTemplate` without saving | read-only |
| `save_email_template_draft` | `email_template_changes` | `email_templates:write` | `saveEmailTemplateDraftForActor` (`lib/core/emailTemplateDrafts.ts`) | destructive (replaces an earlier draft) |

Every tool that changes data has `readOnlyHint: false` and `idempotentHint: true`; `openWorldHint` is true for the four whose `notify` can email a guest. Hosts use the hints to ask the person first, and the server's `instructions` ask assistants to change data only when the organiser asked; Yuyu still enforces every rule itself. Answers are the API's success bodies, never a ticket, check-in, certificate or pass link, a name or an email.

A draft saved by `save_email_template_draft` never changes the emails Yuyu sends: it goes to `OrganisationEmailTemplateDraft` (one per organisation and kind) and a member with `emailTemplates.manage` reviews it in the editor, where saving puts it in use. See [Email and broadcasts](/features/email-and-broadcasts). The assistant reads the agent reference for templates from the `yuyu://guides/email-templates` resource.

### Idempotency

Every tool that changes data takes a required `idempotencyKey` argument (1 to 255 visible ASCII characters) and goes through the machine API's store, `performIdempotentWrite` over `ApiIdempotencyKey`:

- The call is fingerprinted as the API's own method, path and body (the arguments without the ids and the key), so a tool call and the same `/api/v1` write with one key are one request when their values match. MCP fingerprints the validated arguments (text trimmed by the schema), while `/api/v1` fingerprints the raw body, so a value with surrounding spaces sent on one surface and retried on the other gets `IDEMPOTENCY_KEY_REUSED`, never a second change. `save_email_template_draft` has no REST route; its fingerprint names the tool.
- A repeat answers the stored result with `_meta["yuyu/idempotentReplayed"]: true`. Other arguments with the same key are `IDEMPOTENCY_KEY_REUSED`; a repeat while the first runs is `IDEMPOTENCY_KEY_IN_USE`.
- Rate limits, `BUSY` and internal errors are not stored. A retryable refusal carries `_meta["yuyu/retryAfterSeconds"]` and a second text part saying when to retry with the same key.

### Errors

A tool error is a result with `isError: true` and the API's error body as text, with the core's UI-safe `message` and `fieldErrors` passed on as `/api/v1` does. Read tools answer `INVALID_REQUEST`, `INSUFFICIENT_SCOPE`, `RESOURCE_NOT_FOUND` (other organisations' ids answer identically) and `INTERNAL_ERROR`; the others add the write codes and `RATE_LIMITED`. `run` in `lib/mcp/server.ts` catches every failure and answers a fixed message, because the SDK would otherwise copy an exception's text into the result. The log line names the tool and a non-sensitive classifier (the error's class and, for database errors, Prisma's code), and the call counts as an error for `POST /api/mcp` on the operations page's API monitor, although JSON-RPC answers it with HTTP 200.

## Resources

| URI | Listed | Content |
| --- | --- | --- |
| `yuyu://guides/email-templates` | Always | The agent email template reference (`docs/agents/email-templates.md`), `text/markdown`. Shipped with the standalone server through `outputFileTracingIncludes` in `next.config.ts` |
| `yuyu://events` | With `list_events` | The organisation's 100 newest one-off events, `application/json` |

## OAuth for hosted assistants

Hosted assistants cannot be given a pasted credential, so they connect with OAuth 2.1 as the [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization) describes. Yuyu is both the protected resource (`/api/mcp`) and its authorization server, at the instance origin. A member signs in, picks **one** organisation where MCP is on and chooses what the assistant may read; the assistant then acts as that member, read-only.

| Endpoint | What |
| --- | --- |
| `GET /.well-known/oauth-protected-resource/api/mcp` (and `/.well-known/oauth-protected-resource`) | RFC 9728 protected resource metadata: `resource` = `<origin>/api/mcp`, `authorization_servers` = [`<origin>`] |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 metadata: `code` only, `authorization_code` and `refresh_token`, `S256` only, three client authentication methods, `iss` in the response |
| `POST /api/mcp/oauth/register` | RFC 7591 dynamic client registration: JSON up to 32 KiB, `mcpOAuthRegister` (20 an hour per address) |
| `GET /oauth/authorize` | The consent page (signed in) |
| `POST /api/mcp/oauth/token` | `authorization_code` with PKCE, `refresh_token` with rotation: form up to 16 KiB, `mcpOAuthToken` (60 a minute per address) |
| `POST /api/mcp/oauth/revoke` | RFC 7009 revocation of the client's own grant |

`<origin>` is the configured `NEXT_PUBLIC_BASE_URL`, never a request header. Outside production a missing setting falls back to the request's origin; production answers `503 temporarily_unavailable` instead of guessing. The `resource` parameter (RFC 8707), when sent, must name `<origin>/api/mcp`, and tokens are only ever accepted at `/api/mcp`, never on `/api/v1`.

```mermaid
sequenceDiagram
  participant A as Assistant
  participant Y as Yuyu
  participant M as Member browser
  A->>Y: POST /api/mcp (no token)
  Y-->>A: 401 with resource_metadata
  A->>Y: discovery and POST /api/mcp/oauth/register
  A->>M: open /oauth/authorize with PKCE challenge
  M->>Y: sign in, pick one organisation and scopes, Allow
  Y-->>M: redirect with code, state and iss
  M-->>A: code
  A->>Y: POST /api/mcp/oauth/token with code and verifier
  Y-->>A: access token (1 hour) and refresh token
  A->>Y: POST /api/mcp with the access token
```

### Registration and redirect URIs

Anyone may register: a registration grants nothing until a member consents. `redirect_uris` holds 1 to 10 different URIs (duplicates count once; VS Code 1.101 to 1.104 sent six), each at most 512 characters and at most 1,024 together. One bad URI refuses the registration with `invalid_redirect_uri`. The scheme rule in `lib/mcp/oauth/redirectUris.ts` is an allow-list, so a scheme nobody listed is refused:

- https with a host, no user name or password and no fragment;
- http on a loopback address only (`127.0.0.1`, `[::1]` or `localhost`, RFC 8252 section 7.3);
- a private-use scheme in the reverse-domain form RFC 8252 section 7.1 asks for (`com.example.app:/callback`: two or more dot-separated labels), except schemes that belong to the operating system or a browser (`x-apple.`, `com.apple.`, `android.`, `ms-`, `chrome.` and the others in `OS_HANDLER_SCHEME_PREFIXES`);
- the exact callback of a named MCP client with a single-word scheme (`KNOWN_APP_REDIRECTS`): Cursor's `cursor://anysphere.cursor-mcp/oauth/callback`, that authority at that path or below it.

Spaces, control characters and backslashes are refused too. `vscode:` URIs are not accepted: VS Code registers its `vscode.dev` https callbacks and a loopback port. Hosted assistants (Claude, ChatGPT) use https callbacks and desktop tools a loopback port, so they are not affected. Presented URIs (at most 2,000 characters) must match a registered one exactly, except the port of a loopback http URI. The scheme rule is applied again at authorization: a client registered earlier with a URI the rule now refuses gets Yuyu's error page ("no longer accepted by Yuyu") and is never redirected, and a grant of a client none of whose URIs the rule allows is no longer refreshed (`invalid_grant`; its access token ends within the hour). `docs/PRODUCTION_RELEASE.md` has a query that lists such registrations by name and date.

While 2,000 registrations across the instance have never been used (`MCP_OAUTH_UNUSED_CLIENT_CEILING`, counted after the metadata is checked), registration answers `503 temporarily_unavailable` with `Retry-After: 3600` until the clean-up removes stale ones, and the operators get one warning alert a day (`mcpOAuthRegisterCeilingAlert`). Assistants that are already registered keep working. `token_endpoint_auth_method` is `none`, `client_secret_post` or `client_secret_basic` (the default). `client_name` is cleaned and shown as the assistant's own claim; `client_uri` is kept only as a plain https URL; `logo_uri`, `contacts`, policy links and `software_statement` are ignored and never stored, so the consent page never loads another site's image.

### Consent

`checkAuthorizationRequest` shows an unknown client or unregistered redirect URI on Yuyu's own page, never sends it anywhere, and makes signed-out people sign in before anything goes to the client's address. Other problems (`response_type`, PKCE, `resource`, `scope`, `state`) go back to the redirect URI with `error`, `state` and `iss` only when the signed-in member has a working grant of their own for that client: connected, not revoked, still refreshable, and issued under their current `sessionVersion` (`memberHasLiveMcpGrant`). Another account's consent counts for nothing. Otherwise the error is shown on Yuyu's page with a **Return to** link the member may follow (`authorizationErrorDisposition`). **Cancel** on a request with such an error follows the same rule, so the page is never an open redirector.

The page lists the member's organisations where MCP is on (`loadConnectableOrganisations`) with the groups each owner allows, and the requested scopes; scopes the member's role does not allow are shown, marked, and cannot be ticked. **Allow** (`approveMcpAuthorizationAction`, `action` rate limit) re-checks everything and then needs a fresh second factor when the account has two-step verification (`attemptSecondFactor`, surface `connect_assistant`, counted with the account's other attempts), otherwise a sign-in within the last 10 minutes. It stores a single-use authorization code bound to the client, member, organisation, scopes, exact redirect URI, PKCE challenge, resource and the account's `sessionVersion`, audits `MCP_CONNECTOR_AUTHORIZED`, and the browser follows the redirect with `window.location` (the page CSP's `form-action 'self'` would block a form redirect).

### Tokens

| Value | Prefix | Lifetime |
| --- | --- | --- |
| Client id (public) | `ymcc_` | Until clean-up |
| Client secret | `ymcs_` | Shown once |
| Authorization code | `ymco_` | 5 minutes, single use |
| Access token | `ymca_` | 1 hour |
| Refresh token | `ymcr_` | 30 days from last use, rotated on every refresh |
| Grant | | 180 days after consent, however often refreshed |

All values are 32 random bytes and stored only as SHA-256 digests. The code is claimed before the PKCE verifier is checked, so exactly one request can use it; presenting a used code revokes the grant it produced. Presenting a refresh token the grant already rotated away also revokes the grant, except the one the latest rotation replaced within 30 seconds (`MCP_REFRESH_REUSE_GRACE_MS`), which is refused without revoking. Both are audited `MCP_CONNECTOR_TOKEN_REUSED`. A narrower `scope` may be asked for on refresh; a wider one is `invalid_scope`.

### Scopes and permissions

Every request looks the access token up with its grant, account and membership (`lib/mcp/oauth/authenticate.ts`). The scopes it may use are the grant's scopes intersected with what the member's **current** permissions allow (`effectiveMcpScopes`), so a role change, an edited or archived custom role, removal, or the owner switching MCP off applies to the very next request.

| Scope | Counts while the member holds |
| --- | --- |
| `mcp:use`, `events:read`, `series:read`, `programme:read` | `org.view` (any member) |
| `feedback:read` | `events.manage` |
| `registrations:read`, `participants:attendance:read`, `participants:contact:read`, `participants:answers:read`, `teams:read` | `events.manage` or `guests.manage` (what stands in for Manage registrations on every event) |
| `checkins:read` | `events.manage` or `guests.manage` (what stands in for Check-in on every event) |

Per-event co-organiser grants do not count, because the tools read the whole organisation. Write scopes, `email_templates:*`, `participants:read` and any scope added later are never granted through OAuth (`MCP_OAUTH_SCOPES`), so the tools that change data are for API client credentials only.

### Connected apps and revocation

- **Account → Connected apps** (`/account/connected-apps`) lists the member's working grants and disconnects them (`revokeOwnMcpConnection`, audited `MCP_CONNECTOR_REVOKED`).
- **Settings → AI assistants (MCP) → Connected members** lets the owner disconnect any grant in the organisation (`revokeOrganisationMcpConnection`, audited `MCP_CONNECTOR_REVOKED_BY_OWNER`). Another organisation's grant answers as not found.
- Removing a member, or a member leaving, revokes their grants in that organisation in the same transaction (`revokeMcpGrantsForMembership`). Sign out everywhere, a password change or reset, turning two-step verification on or off, an email change and account deletion revoke all of a person's grants and unexchanged codes (`revokeMcpGrantsForUser`, also from `revokeUserBoundCredentials`). A grant is also bound to the account's `sessionVersion`.
- `POST /api/mcp/oauth/revoke` revokes the grant behind the client's own token. Unknown and other clients' tokens get the same empty `200`.

## Data model

| Model | Migration | Holds |
| --- | --- | --- |
| `OrganisationMcpSettings` | `20270208190000_mcp_server` | `enabled` and `toolGroups` per organisation |
| `McpUsageDay` | `20270208190000_mcp_server` | Calls per organisation, UTC day and tool (or `resources/read`). Counts only |
| `McpOAuthClient` | `20270209110000_mcp_oauth` | A registered assistant: public id, secret digest, auth method, cleaned name, home page, redirect URIs, declared software id and version, last use |
| `McpOAuthAuthorizationCode` | `20270209110000_mcp_oauth` | Code digest and everything it is bound to |
| `McpOAuthGrant` | `20270209110000_mcp_oauth` | Member, organisation, client, scopes, current access and refresh digests, `sessionVersion`, dates, revocation |
| `McpOAuthRefreshTokenHistory` | `20270209110000_mcp_oauth` | Digests of rotated refresh tokens, for reuse detection |
| `OrganisationEmailTemplateDraft` | `20270210040000_email_template_drafts` | Assistant-saved template drafts |

`McpOAuthGrant` is personal data: it is in the personal export as `connectedApps` (never a digest) and deleted with the account. The settings, usage counts, client registrations and drafts are registered as not personal (`lib/personalData/registry.ts`).

**Clean-up.** The retention step of every email pass (`purgeExpiredOperationalData` in `lib/retention.ts`, [Background jobs](/architecture/background-jobs#retention)) deletes `McpUsageDay` rows older than 90 days and runs `purgeMcpOAuthData` (`lib/mcp/oauth/cleanup.ts`): codes a day after they expire; grants once they can no longer be refreshed, and revoked grants after 30 days; registrations never used within three hours of registering, or unused for 90 days, that hold no grant and no code.

## Audit

| Action | When |
| --- | --- |
| `MCP_SETTINGS_UPDATED` | MCP switched or groups changed (flag and group names) |
| `MCP_CONNECTOR_AUTHORIZED` | A member allowed an assistant (scope names only) |
| `MCP_CONNECTOR_REVOKED`, `MCP_CONNECTOR_REVOKED_BY_OWNER` | Disconnected by the member, the client, or the owner |
| `MCP_CONNECTOR_TOKEN_REUSED` | A used code or rotated refresh token was presented; the grant is revoked |
| `EMAIL_TEMPLATE_DRAFT_SAVED` | An assistant saved a draft (client as actor) |
| The core's own actions | Every change a write tool makes, with `actorApiClientId` |

`MCP_SETTINGS_UPDATED` and the four `MCP_CONNECTOR_*` actions are security events on the super-admin pages (`SECURITY_AUDIT_ACTIONS` in `lib/superAdminInsights.ts`), and a member's own connects and disconnects appear in their **Recent security activity** (`lib/accountSecurity.ts`). Reads are not audited per request. Codes, tokens, secrets, tool arguments and error text are never logged, audited or put in an answer.

## Invariants

- **One organisation per call.** It comes from the API client or the grant, never an argument; every read carries it in the database predicate.
- **Same rules as the machine API.** Tools wrap `lib/api/v1` functions with the same scopes and DTOs, so the personal data disclosures of the API scopes cover MCP too.
- **Changing data is opt-in three times over:** a "changes data" group the owner ticked, a write scope the owner granted, and an API client credential.
- **Results are data, not instructions.** Nothing a tool returns changes what the server does, and the `instructions` tell assistants that event text, names and answers were written by people.
- **No bearer values.** No tool or resource returns a ticket, check-in, certificate, team join or management link, or any other token.
- **OAuth is PKCE S256 only**, with exact redirect URIs, and consent needs a fresh second factor or sign-in.

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/mcp-server.test.ts`, `mcp-handler-failures.test.ts` | The catalogue and visibility, the fresh-sign-in rule, the origin rule, the bounded body, error shapes and fixed failure messages |
| `tests/unit/mcp-write-tools.test.ts`, `mcp-write-tool-calls.test.ts` | Groups that change data, writes offered only to API clients, result shapes, key format |
| `tests/unit/mcp-oauth.test.ts`, `mcp-oauth-authorize-page.test.ts` | Token shapes, PKCE, redirect URIs, scopes against roles, discovery documents, the consent page |
| `tests/integration/mcp-server.db.test.ts` | The official MCP client against the route: every tool's DTO, cross-tenant and wrong-scope answers, the switch and groups, the rate limit, usage counts |
| `tests/integration/mcp-write-tools.db.test.ts` | Every write tool with the core's rules, idempotency across MCP and `/api/v1`, drafts and review |
| `tests/integration/mcp-oauth.db.test.ts` | The full OAuth flow, refresh rotation and reuse, permissions intersected with scopes, revocation, clean-up |
| `tests/e2e/mcp-settings.spec.ts`, `mcp-write-tools.spec.ts`, `mcp-oauth.spec.ts` | The settings page, write tools and the consent page in the browser |

## Further reading

- [docs/MCP.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/MCP.md)
- [Machine API](/api/machine-api)
- [Permissions](/architecture/permissions)
- [Auth and sessions](/architecture/auth-and-sessions)
