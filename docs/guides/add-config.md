# Add configuration

## Goal

Add a new configuration value as either:

- an **environment variable**, read at process start or at use, and set by the operator in `.env` or the deployment Secret, or
- an **instance setting**, stored in the `InstanceSetting` singleton row and changed by the super admin at `/super-admin/...` without a restart.

Choose the instance setting when an operator should be able to change the value at runtime on every replica, and especially for credentials of external services (SMTP and Google SSO already work this way). Choose an environment variable for infrastructure wiring, process-level secrets and anything needed before the database is reachable.

## Before you start

- Read [Configuration](/reference/configuration) and `docs/CONFIGURATION.md`.
- Never read, print or commit real `.env` values. Use `.env.example` for names and redacted examples (`AGENTS.md`).
- `NEXT_PUBLIC_*` variables are **build-visible**: changing them needs a rebuild (the `Dockerfile` passes `NEXT_PUBLIC_BASE_URL` as a build `ARG`). Don't add a build-visible flag for something an operator should toggle. `AGENTS.md` specifically forbids reintroducing one for Google SSO.
- Some values are read both at build time and at runtime. `ALLOWED_ACTION_ORIGINS` is frozen into Next's Server Actions setting by `next build` and also checked by `proxy.ts` on every page `POST`, so a host missing from either is refused. Secrets never reach `docker build` as `--build-arg`, because build arguments are stored in the image history. The runtime `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` does not reach the build at all: the build gets a separate, stable `NEXT_BUILD_ACTION_SALT` as the BuildKit secret `next_build_action_salt`, which Next.js stores in the image, and `lib/env.ts` refuses to start when the runtime key equals it. Anything a build stores ends up in the image, so a real secret belongs in the runtime environment only.

## Environment variable: steps

### 1. Add it to `.env.example`

Use a comment that says what it does, its default, and whether it is development-only. Existing entries look like this:

```bash
# Sent email queue records are removed by the scheduler after this many days.
OUTBOX_RETENTION_DAYS="30"
# Development and tests only: let organisation webhooks reach http:// and
# private/loopback receivers. Ignored by a production server (except the CI
# production-build test mode) and refused by `npm run production:check`.
# WEBHOOKS_ALLOW_PRIVATE_TARGETS="1"
# The operational alerts webhook (Super admin -> Settings) follows the same
# public-host rules. Set this only when the alert chat server (for example a
# self-hosted Mattermost) is on your own private network; it is honoured in
# production and affects only the alerts webhook, never organisation webhooks.
# Link-local addresses (cloud metadata) and, in production, loopback stay refused.
# OPS_WEBHOOK_ALLOW_PRIVATE_TARGETS="1"
```

Never put a working secret value in `.env.example` or any other shipped file: `AUTH_SECRET` is blank in the template on purpose. `PUBLISHED_SECRET_VALUES` in `scripts/production-secret-rules.mjs` lists every value the repository ships or has shipped for one of the five application secrets, and `tests/unit/production-check-script.test.ts` scans the templates, workflows, Compose files and chart and fails when a literal value is missing from that list.

The Helm chart mounts one operator-created Secret (`existingSecret`, default `yuyu-runtime`) with `envFrom` on every app pod. `charts/yuyu/values.yaml` says that Secret "must contain every production runtime variable in .env.example". The chart doesn't list app variables one by one, so a variable the app reads needs no chart change. The migration Job is different: it receives only `DATABASE_URL` (plus `MFA_ENCRYPTION_KEY` when `checkInstanceSecrets` is on) from that Secret or from `migration.existingSecret`, so a variable the migration step needs is a chart change. Mention the new variable in the release notes, so operators add it to the Secret.

### 2. Add a format rule to `lib/env.ts`

`envSchema` format-checks values when they are present. Blank strings count as unset (`environmentValues` filters them out), so `.env.example` placeholders never fail validation.

```ts
export const envSchema = z.object({
  // ...
  // Development/test only; ignored by a production server outside CI test mode (lib/webhooks/urlSafety.ts).
  WEBHOOKS_ALLOW_PRIVATE_TARGETS: z.enum(["0", "1"]).optional(),
  // The operator's own alert chat server on a private address (lib/opsWebhookTransport.ts); honoured in production.
  OPS_WEBHOOK_ALLOW_PRIVATE_TARGETS: z.enum(["0", "1"]).optional(),
  // ...
  OUTBOX_RETENTION_DAYS: z.coerce.number().int().positive().max(365).optional(),
});
```

### 3. If production requires it, enforce it in two places

1. `runtimeEnvironmentProblems()` in `lib/env.ts` runs when a production server starts (through `enforceRuntimeEnvironment()`, called from `register()` in `instrumentation.ts`). It collects every problem rather than stopping at the first, and a refused configuration exits the process with status 1. Add the name to its `missing` list, and push any cross-field rule onto `problems` as one message that names the variable, never its value:

   ```ts
   const missing = ["AUTH_URL", "NEXT_PUBLIC_BASE_URL", "REDIS_URL", "CRON_SECRET", "HEALTHCHECK_SECRET", "NEXT_SERVER_ACTIONS_ENCRYPTION_KEY", "MFA_ENCRYPTION_KEY", "TRUSTED_PROXY_IP_HEADER", "S3_BUCKET", "S3_REGION"]
     .filter((key) => !process.env[key]?.trim());
   ```

2. `scripts/check-production-env.mjs` (`npm run production:check`) is the operator's preflight. It is a standalone `.mjs` script that doesn't import `lib/env.ts`, so add the variable to its `required` array and copy any format rule there too.

Keep the two in step. Values that can also come from the super-admin panel (SMTP, Google) must **not** be required in either place.

Rules that both places share live in standalone `.mjs` modules that `lib/env.ts` and the preflight both import, so they can't disagree:

| Module | Checks |
| --- | --- |
| `scripts/production-secret-rules.mjs` | The five application secrets (`APPLICATION_SECRET_NAMES`: `AUTH_SECRET`, `CRON_SECRET`, `HEALTHCHECK_SECRET`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, `MFA_ENCRYPTION_KEY`): no published value, no placeholder wording, no predictable value, no value shared by two secrets. Messages name the variable, never the value |
| `scripts/database-tls-rules.mjs` | A remote `DATABASE_URL` needs `sslmode=require&sslaccept=strict` (Prisma's spelling), refuses `verify-ca`/`verify-full` and repeated TLS or `host` parameters; `DATABASE_TLS_ALLOW_UNVERIFIED=1` is a warned opt-out |
| `scripts/transport-relaxations.mjs` | The two ways to skip transport checks: insecure test mode (`CI=true` with `ALLOW_INSECURE_PRODUCTION_TESTS=1`, accepted only on a GitHub Actions runner or with `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY=1`, and which `production:check` refuses unless run with `--allow-insecure-test-mode`; `proxy.ts`, `lib/rateLimit.ts` and `lib/webhooks/urlSafety.ts` use its `insecureTestModeEnabled` helper rather than their own copies) and `ALLOW_PLAINTEXT_LOCAL_SERVICES=1` (plaintext only to loopback or single-label service hosts) |

A new application secret belongs in `APPLICATION_SECRET_NAMES`. A new URL for an external service should follow the existing transport rule: TLS in production, relaxed only by these two switches.

### 4. Read it in one place

Read the variable in the module that owns the behaviour, with a safe default and bounds. Treat blank as unset. From `lib/retention.ts`:

```ts
const outboxRetentionDays = Math.min(
  Math.max(Number(process.env.OUTBOX_RETENTION_DAYS || 30), 1),
  365,
);
```

`lib/instanceSettings.ts` has a private `envValue(...names)` helper that trims and skips blanks for its own fallbacks.

When a value has both a panel setting and an environment fallback, resolve it in one function that also says where it came from. `resolveEmailSendRate` in `lib/email/sendRate.ts` returns `{ perMinute, source: "database" | "environment" | "default" }`: a valid saved value wins, then a valid `EMAIL_SEND_RATE_PER_MINUTE`, then the default of 20, and a blank or invalid environment value counts as unset.

For a secret, never log it or put it in an error message, an audit row or a UI prop.

### 5. Document and test

- Add a row to the right table in `docs/CONFIGURATION.md` (`| Variable | Production | Purpose |`). Production is `Required`, `Recommended`, `Optional`, `Optional fallback`, `Legacy fallback`, `Provider-dependent`, `Development only` or `Never`.
- `tests/unit/env.test.ts` covers `validateRuntimeEnvironment` and the exit path of `enforceRuntimeEnvironment`. Add a case for a missing or malformed value if production requires it.
- `tests/unit/production-check-script.test.ts` covers `scripts/check-production-env.mjs`. Add the matching case there.

## Instance setting: steps

### 1. Add a column to `InstanceSetting`

```prisma
/// Instance-wide, super-admin-managed controls. The singleton row is created
/// on first change; absence deliberately preserves the secure default below.
model InstanceSetting {
  id                    String   @id
  allowNewUserSignups   Boolean  @default(true)
  // ...
  opsWebhookUrlEncrypted String?
  opsWebhookEnabled      Boolean  @default(false)
  // ...
  emailSendRatePerMinute Int?
  // ...
}
```

Recent additions follow the same shape: the email sending rate, the hosting credit, instance branding (`instanceName`, `instanceLogoKey`, `instanceHomePath`), the privacy page settings (`privacyOperatorName`, `privacyContactEmail`, `privacyChildrenText`, `privacyChildrenEnabled`, `privacyUpdatedAt`) and the legal page texts (`privacyPolicyBody`, `termsBody` and their dates). Each is nullable or has a constant default, so an instance that saved nothing looks exactly as before.

The row may not exist (it is created on the first save), so your reader must return the right default when it is missing. Make the column nullable or give it a constant default, and follow [Change the schema](/guides/change-the-schema) for the migration. Put a range rule in a CHECK constraint, as `InstanceSetting_email_send_rate_range` does for 1 to 600. Add the column, and any constraint, to the lists in `scripts/verify-production-schema.mjs` if the app depends on them, so `npm run db:verify` reports them missing.

### 2. Add a reader to `lib/instanceSettings.ts`

Read at use time, with no caching, so every replica sees a change on its next request:

```ts
/** A missing singleton row intentionally preserves the historical default. */
export async function isNewUserRegistrationEnabled(): Promise<boolean> {
  const settings = await prisma.instanceSetting.findUnique({
    where: { id: INSTANCE_SETTINGS_ID },
    select: { allowNewUserSignups: true },
  });
  return settings?.allowNewUserSignups ?? true;
}
```

If the setting has an environment fallback, follow the existing rule: **the database overrides the environment**. Don't mix sources field by field. Saved SMTP replaces every `SMTP_*` variable together (`resolveEmail`), and a saved Google client ID is used only with the saved secret (`resolveGoogle`). Expose a secret-free status function for the UI, as `getEmailSettingsStatus` and `getGoogleSsoStatus` do.

### 3. Secrets: encrypt, write-only

Store secrets with `encryptInstanceConfigSecret` and read them with `decryptInstanceConfigSecret` (`lib/instanceConfigSecrets.ts`). These use domain-separated key material from `MFA_ENCRYPTION_KEY`. Name the column `...Encrypted`. Never return the value to the browser. The UI receives only "has a value" and "unreadable" flags, and an empty input means "keep the current one". `scripts/check-instance-secrets.mjs` checks that the current key can decrypt saved secrets.

A kept secret is bound to the destination it was entered for. `saveInstanceServiceSettings` refuses a blank SMTP password when the service, host, port, TLS setting or username changed (`smtpDestinationKey`), and a blank Google client secret when the client ID changed; otherwise the blank field would send the stored secret to whichever server the form now names. The audit row records `smtpServerChanged` and `googleClientIdChanged`. Apply the same rule to any new secret that belongs to a host or account.

### 4. Add the Server Action

Put it in `app/actions/instance-settings.ts`. The order is the same for every action there: fresh-MFA super-admin gate, rate limit, Zod, upsert on the singleton id, audit, revalidate.

```ts
export async function setNewUserRegistrationEnabled(input: unknown): Promise<ActionResult> {
  const session = await requireSuperAdminMfa();
  if (await isActionRateLimited("action", session.user.id)) return { ok: false, error: "Too many requests. Try again shortly." };
  const parsed = signupSettingSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid account creation setting." };

  await prisma.instanceSetting.upsert({
    where: { id: INSTANCE_SETTINGS_ID },
    create: { id: INSTANCE_SETTINGS_ID, allowNewUserSignups: parsed.data.allowNewUserSignups },
    update: { allowNewUserSignups: parsed.data.allowNewUserSignups },
  });
  await recordAuditEvent({
    action: "NEW_USER_REGISTRATION_SETTING_UPDATED",
    actorUserId: session.user.id,
    targetType: "InstanceSetting",
    targetId: INSTANCE_SETTINGS_ID,
    metadata: { allowNewUserSignups: parsed.data.allowNewUserSignups },
  });
  revalidatePath("/login");
  revalidatePath("/super-admin/auth");
  return { ok: true };
}
```

Audit metadata records *that* a secret changed (`smtpPasswordChanged: true`), never its value. The same goes for free text: `PRIVACY_SETTINGS_UPDATED` records booleans and `LEGAL_PAGE_UPDATED` records the page, length, section count and whether the date changed, never the text.

`app/actions/instance-branding.ts` and `app/actions/legal-pages.ts` follow the same order. A setting with a built-in default can offer a reset action, audited separately (`HOSTING_CREDIT_RESET`, `PRIVACY_SETTINGS_RESET`, `LEGAL_PAGE_RESET`). An upload, such as the instance logo, uses the `"upload"` bucket and the usual image checks instead of a URL field.

### 5. Add the control

Put the client control in `components/super-admin/`, modelled on `AccountCreationControl.tsx`. Render it from a super-admin page that calls `await requireSuperAdminMfa()` itself, as `app/super-admin/auth/page.tsx` does. Pass only secret-free status into props. See [Super admin](/features/super-admin).

### 6. Document and test

- Document the setting in `docs/CONFIGURATION.md` ("Panel settings and environment fallbacks") and in the help centre (`content/help/instance/settings.mdx`).
- Reader: extend `tests/unit/instance-settings.test.ts`. It mocks `@/lib/db` and `@/lib/instanceConfigSecrets` and asserts the missing-row default:

  ```ts
  it("allows new registrations when no singleton setting exists", async () => {
    findUnique.mockResolvedValue(null);
    await expect(isNewUserRegistrationEnabled()).resolves.toBe(true);
  ```

- Action: extend `tests/unit/instance-admin-actions.test.ts` (fresh MFA gate, no plaintext secret reaching Prisma).

## Checklist

- [ ] Environment variable: in `.env.example` with a comment; format rule in `envSchema`; blank treated as unset
- [ ] Production-required: added to `runtimeEnvironmentProblems` in `lib/env.ts` **and** `scripts/check-production-env.mjs`; tests in `env.test.ts` and `production-check-script.test.ts`
- [ ] No working secret in a shipped file; a new application secret added to `scripts/production-secret-rules.mjs`
- [ ] Migration Job: chart changed if the migration step needs the new variable
- [ ] Not build-visible unless it truly must be (`NEXT_PUBLIC_*` needs a rebuild)
- [ ] Row added to `docs/CONFIGURATION.md`; release notes tell operators to add it to the Helm Secret
- [ ] Instance setting: missing-row default preserved; additive migration; reader reads at use time
- [ ] Database overrides environment as a whole, never per field
- [ ] Secrets encrypted with `encryptInstanceConfigSecret`, write-only, absent from props, logs and audit metadata; re-entry required when the destination changes
- [ ] Action uses `requireSuperAdminMfa`, rate limit, Zod, upsert on `INSTANCE_SETTINGS_ID`, audit, `revalidatePath`
- [ ] Super-admin page calls `await requireSuperAdminMfa()` itself

## Verify

```bash
npx vitest run tests/unit/env.test.ts tests/unit/production-check-script.test.ts
npx vitest run tests/unit/instance-settings.test.ts tests/unit/instance-admin-actions.test.ts
npx vitest run tests/unit/super-admin-page-guards.test.ts
npm run production:check     # with a production-like environment loaded
npm run db:verify            # if you added an InstanceSetting column
npx next typegen && npx tsc --noEmit
npm run build
```
