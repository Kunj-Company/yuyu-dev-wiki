# Kubernetes with Helm

The chart in `charts/yuyu/` (chart `0.3.1`, `appVersion` `0.1.0`, `kubeVersion >=1.25.0-0`) deploys the Yuyu application as a Deployment with a Service, its own ServiceAccount, a NetworkPolicy (on by default since 0.3.0), an optional Ingress, HPA and PodDisruptionBudget, and a Helm hook Job that runs database migrations. It does not deploy PostgreSQL, Redis, storage or SMTP, and it creates no Secret. The value table is in [Deployment](/reference/deployment#helm-chart). This page walks through an install and an upgrade. The authority is `charts/yuyu/README.md` and `charts/yuyu/values.yaml`.

## What the chart renders

| Template | Object | Condition |
| --- | --- | --- |
| `deployment.yaml` | Deployment `<release>-yuyu`, one container on port 3000 | Always |
| `service.yaml` | Service, `ClusterIP`, port 80 to the named port `http` | Always |
| `serviceaccount.yaml` | ServiceAccount for the application pods | `serviceAccount.create` (default `true`) |
| `ingress.yaml` | Ingress. Refuses to render without `ingress.tls` unless `ingress.tlsTerminatedUpstream=true` | `ingress.enabled` |
| `hpa.yaml` | HorizontalPodAutoscaler (`autoscaling/v2`), CPU and memory | `autoscaling.enabled` |
| `poddisruptionbudget.yaml` | PodDisruptionBudget (`policy/v1`) | `podDisruptionBudget.enabled` |
| `networkpolicy.yaml` | Two NetworkPolicies: one for the application pods, one (a hook) for the migration Job | `networkPolicy.enabled` (default `true`; the peers must be stated, see [Network policy](#network-policy)) |
| `migration-job.yaml` | Job `<release>-yuyu-migrate`, a `pre-install,pre-upgrade` hook | `migration.enabled` (default `true`) |
| `migration-serviceaccount.yaml` | The migration Job's own ServiceAccount, a hook created just before the Job and deleted with it when the migration succeeds; no API token | `migration.enabled` and `migration.serviceAccount.create` (default `true`, since chart 0.3.1) |

Object names are `<release>-yuyu` unless you set `fullnameOverride`. With release name `yuyu` the Deployment is `yuyu-yuyu` and the migration Job `yuyu-yuyu-migrate`, which is what the commands on this page use. With `fullnameOverride: yuyu` they become `yuyu` and `yuyu-migrate`; adjust the commands if you set it.

`NOTES.txt` reminds you after an install when the Ingress has no `tls` entry, when the root filesystem is writable, when no NetworkPolicy was created, when a NetworkPolicy opt-out is in use, and when DNS egress is not narrowed with `networkPolicy.egress.dnsTo`.

## Pod hardening

Every item is a value, so a cluster with other requirements can change it:

| Value | Default | Meaning |
| --- | --- | --- |
| `podSecurityContext` | `runAsNonRoot: true`, `runAsUser: 1001`, `runAsGroup: 1001`, `seccompProfile: RuntimeDefault` | 1001 is the `nextjs` user and `nodejs` group of the `runner` image |
| `securityContext` | `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]` | Container level. `readOnlyRootFilesystem` is added from the block below |
| `automountServiceAccountToken` | `false` | Yuyu never calls the Kubernetes API, so no token is mounted into application pods or the migration Job |
| `serviceAccount.create`, `.name`, `.annotations` | `true`, `""`, `{}` | Application pods run under their own ServiceAccount. `create=false` with an empty name goes back to the namespace's `default` account. If your cluster attaches pull secrets to `default`, list them in `imagePullSecrets` |
| `readOnlyRootFilesystem.enabled` | `true` | Read-only root filesystem, plus the `emptyDir` volumes below |
| `readOnlyRootFilesystem.writablePaths` | `/app/.next/cache` (1Gi), `/tmp` (256Mi) | Name, mount path and optional `sizeLimit` of each writable volume |
| `image.digest`, `migration.image.digest` | `""` | A `sha256:...` digest. When set, the image is referenced as `repository@digest` and the tag is ignored |
| `uvThreadpoolSize` | `"16"` | `UV_THREADPOOL_SIZE` for the application container. Empty leaves the image's own value (also 16) |

With the read-only root filesystem, Next.js writes its fetch and image cache under `/app/.next/cache`. When a prerendered metadata route (`/sitemap.xml`, `/robots.txt`, `/manifest.webmanifest`, `/icon.svg`, `/apple-icon.png`) is regenerated, Next.js also tries to write under `/app/.next/server/app`, which stays read-only, and logs `Failed to update prerender cache` instead of failing the request. If a future release needs another writable path, add it to `writablePaths`, or set `enabled=false` while investigating. The volumes are `emptyDir`, so they are lost on restart and count against the pod's ephemeral storage.

The chart sets `NODE_ENV`, `PORT`, `HOSTNAME` and `UV_THREADPOOL_SIZE` itself. Everything else comes from the runtime Secret.

## 1. Images

Publish two images from one commit with one immutable tag: the `runner` target (application) and the `migrator` target. See [Docker on a single host](/deploy/docker#_1-get-the-images) for build commands, or [CI/CD](/deploy/ci-cd) for automated publishing. The chart defaults point at `ghcr.io/your-org/...` placeholders and a blank tag falls back to the chart `appVersion` (`0.1.0`), so always set both repositories and both tags, or pin both digests.

If the registry is private, create a pull secret and list it under `imagePullSecrets`. It applies to the app pods and the migration Job.

The `runner` image is built with the stable build-only `NEXT_BUILD_ACTION_SALT` and does not contain the runtime `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, which goes in the runtime Secret only and must differ from the salt ([Docker on a single host](/deploy/docker#_1-get-the-images)). Rotating the runtime key needs no new image: update the Secret and restart every pod.

## 2. The runtime Secret

Create the namespace and a Secret outside Helm. It must hold every production variable. The chart mounts it with `envFrom` on the app pods, so they all share one `MFA_ENCRYPTION_KEY`.

```bash
kubectl create namespace yuyu
kubectl -n yuyu create secret generic yuyu-runtime --from-env-file=/secure/path/yuyu.env
```

`yuyu-runtime` is the chart's default `existingSecret`. For a real cluster prefer External Secrets or Sealed Secrets, and never commit the manifest. The variables are the same as in [Docker on a single host](/deploy/docker#_2-write-the-environment-file). Differences:

- The Secret must contain `HEALTHCHECK_SECRET`, because the readiness probe reads it from the container environment.
- `--from-env-file` takes `KEY=value` lines. Check how your tooling treats quotes before reusing a file written for another tool.
- Never put `ALLOW_PLAINTEXT_LOCAL_SERVICES` in it. In a cluster a single-label host name is a Service whose pods may run on another node, and with a DNS search domain it can resolve to another machine.
- `ALLOWED_ACTION_ORIGINS`, if used, must be in the Secret **and** in the image build (see [Configuration](/reference/configuration#server-action-origins)).

`envFrom` is read once at pod start. After changing the Secret, restart every pod together (`kubectl -n yuyu rollout restart deployment/yuyu-yuyu`). A pod holding a different `MFA_ENCRYPTION_KEY` still starts and passes probes, but email, Google sign-in, alerts and MFA fail on it.

The migration Job does **not** get the whole Secret. See [Migration hook](#migration-hook).

SMTP, the sending rate, Google sign-in and the alert webhook saved in Super admin, Settings are stored in PostgreSQL and read on each send or sign-in, so they reach every replica with no rollout.

### Database CA and connection pool

`DATABASE_URL` must verify the database server: `sslmode=require&sslaccept=strict`, or the server refuses to start. Providers that sign with their own certificate authority (the chart names Amazon RDS, Google Cloud SQL and Azure) need that bundle as `sslcert`:

```bash
kubectl -n yuyu create secret generic yuyu-db-ca --from-file=ca.pem=./provider-ca-bundle.pem
```

Set `database.caSecret.name=yuyu-db-ca` (and `database.caSecret.key` if the key is not `ca.pem`), then append `&sslcert=/etc/yuyu/db-ca/ca.pem` to `DATABASE_URL`. The chart mounts the file read-only at that path in the application pods and the migration Job.

Size Prisma's pool per pod in the same URL, for example `...?sslmode=require&sslaccept=strict&connection_limit=10&pool_timeout=20`. Without `connection_limit` each pod opens up to `2 × CPUs + 1` connections. Keep `replicas × connection_limit`, plus one for the migration Job, below the database's `max_connections` minus what other clients use. With the HPA, count `autoscaling.maxReplicas`.

### Client address per ingress controller

`TRUSTED_PROXY_IP_HEADER` (and `TRUSTED_PROXY_HOPS` with `x-forwarded-for`) in the Secret must match what the outermost proxy you trust writes. The topology table is in [Reverse proxy and TLS](/deploy/reverse-proxy#what-to-set-for-each-topology). The chart README adds:

- ingress-nginx with its default settings overwrites `X-Real-IP` and `X-Forwarded-For` with the address it saw, so `x-real-ip` fits. With `use-forwarded-headers` or `compute-full-forwarded-for` (common behind a cloud load balancer) it passes the client's values on, and the load balancer in front must overwrite them.
- Traefik keeps and appends to `X-Forwarded-For` for peers listed in `forwardedHeaders.trustedIPs`.
- Behind Cloudflare use `cf-connecting-ip` and accept origin traffic from Cloudflare only.

After each deployment, check that repeated sign-in attempts with a changing, made-up `X-Forwarded-For` header still end in HTTP 429 (the [forged-header check](/deploy/reverse-proxy#verify)).

## 3. A values file

Keep `values-production.yaml` outside source control. This is an example, adapted from the chart README. Replace the registry, tag and host:

```yaml
# Example only
image:
  repository: registry.example.com/yuyu
  tag: "VERSION"
  # digest: "sha256:..."   # pin the exact tested image; the tag is then ignored
migration:
  image:
    repository: registry.example.com/yuyu-migrator
    tag: "VERSION"
  checkInstanceSecrets: true

# Required since chart 0.3.0 (see "Network policy"): who may call Yuyu, and
# where PostgreSQL and Redis are.
networkPolicy:
  ingress:
    from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: ingress-nginx
        podSelector:
          matchLabels:
            app.kubernetes.io/name: ingress-nginx
            app.kubernetes.io/component: controller
  egress:
    backingServices:
      to:
        - ipBlock:
            cidr: 10.20.0.0/24 # your database and Redis subnet

imagePullSecrets:
  - name: registry-pull

database:
  caSecret:
    name: yuyu-db-ca

ingress:
  enabled: true
  className: nginx
  annotations:
    # The live ticket stream must not be buffered.
    nginx.ingress.kubernetes.io/proxy-buffering: "off"
    nginx.ingress.kubernetes.io/proxy-read-timeout: "60"
  hosts:
    - host: events.example.com
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: events-example-com-tls
      hosts: [events.example.com]

autoscaling:
  enabled: true
  minReplicas: 2
  maxReplicas: 6

podDisruptionBudget:
  enabled: true
  minAvailable: 1
```

The default `ingress.hosts` is the placeholder `events.example.com`. Overriding `hosts` replaces the whole list. `AUTH_URL` and `NEXT_PUBLIC_BASE_URL` in the Secret must be the same HTTPS origin as the ingress host. The chart does not provision TLS certificates. `tls[].secretName` must exist, for example through cert-manager. If TLS ends at a load balancer in front of the ingress controller instead, leave `tls` empty and set `ingress.tlsTerminatedUpstream: true`; otherwise the chart fails with `ingress.enabled needs ingress.tls (Yuyu requires an HTTPS origin), or ingress.tlsTerminatedUpstream=true ...`.

### Ingress annotations and the ticket stream

`GET /api/ticket/:token/events` is a long-lived `text/event-stream`. The route sends `X-Accel-Buffering: no` and a heartbeat comment every 25 s, but the ingress must not buffer it and must allow idle reads of at least 30 s. Otherwise an open ticket tears only on its 15 s status poll.

The chart's `ingress.annotations` is empty by default. The two ingress-nginx annotations above are the ones the chart documents. They apply to every path on the host, which is harmless for Yuyu's other responses. To scope them, serve `/api/ticket/` from a separate Ingress object. Other controllers (Traefik, cloud load balancers) need their own unbuffered-streaming and idle-timeout settings, and the repository does not document those. More in [Reverse proxy and TLS](/deploy/reverse-proxy).

## 4. Install

```bash
helm lint charts/yuyu
helm upgrade --install yuyu charts/yuyu \
  --namespace yuyu --create-namespace \
  --values /secure/path/values-production.yaml \
  --wait --timeout 10m

kubectl -n yuyu rollout status deployment/yuyu-yuyu
```

On a first install the hook Job runs before the Deployment exists. A failed migration therefore blocks the install.

## Migration hook

`templates/migration-job.yaml` is a Helm hook with these annotations:

| Annotation | Value |
| --- | --- |
| `helm.sh/hook` | `pre-install,pre-upgrade` |
| `helm.sh/hook-weight` | `-5` |
| `helm.sh/hook-delete-policy` | `before-hook-creation,hook-succeeded` |

| Setting | Command the Job runs |
| --- | --- |
| `migration.checkInstanceSecrets: false` (default) | `npx prisma migrate deploy` |
| `migration.checkInstanceSecrets: true` | `sh -c "npx prisma migrate deploy && node scripts/check-instance-secrets.mjs"` |

Turn `checkInstanceSecrets` on. The release then fails before any pod rolls if `MFA_ENCRYPTION_KEY` cannot decrypt secrets already saved in the panel. It needs a migrator image built from this repository's Dockerfile at a version that copies the script.

### Job settings (chart 0.2.0)

| Value | Default | Meaning |
| --- | --- | --- |
| `migration.existingSecret` | `""` (use `existingSecret`) | Secret the Job reads from. Point it at a Secret of its own to keep session, scheduler, SMTP and storage secrets away from the Job. It must hold every key the Job receives: `DATABASE_URL`, plus `MFA_ENCRYPTION_KEY` (the same value as the runtime Secret) when `checkInstanceSecrets` is true. It can also carry the migrator-only `lock_timeout` URL option |
| `migration.secretKeys` | `[DATABASE_URL]` | Keys passed as environment variables. `MFA_ENCRYPTION_KEY` is added when `checkInstanceSecrets` is true. A key missing from the Secret stops the Job with `CreateContainerConfigError` |
| `migration.envFromSecret` | `false` | `true` loads the whole Secret with `envFrom`, as chart 0.1.0 did |
| `migration.podSecurityContext`, `migration.securityContext` | Non-root uid and gid 1000 (the migrator image's `node` user), `RuntimeDefault` seccomp, no privilege escalation, all capabilities dropped | `readOnlyRootFilesystem` is added from the block below; do not set it here |
| `migration.readOnlyRootFilesystem.enabled` | `true` (chart 0.3.1) | Read-only root filesystem for the Job. `npx prisma migrate deploy` writes only npm's cache and logs under the home directory and temporary files under `/tmp` |
| `migration.readOnlyRootFilesystem.writablePaths` | `/tmp` (64Mi), `/home/node` (64Mi) | `emptyDir` volumes. Set `enabled=false` for a migrator image that writes elsewhere (one built from an older or changed Dockerfile) |
| `migration.serviceAccount.create`, `.name` | `true`, `""` (chart 0.3.1) | The Job's own hook ServiceAccount, with no API token. `create=false` with an empty name uses the namespace's `default` account, as charts before 0.3.1 did; `create=false` with a name uses an account you manage |
| `migration.resources` | Requests 100m and 256Mi, limits 1 CPU and 1Gi | Raise the memory limit if a migration is `OOMKilled` |
| `migration.ttlSecondsAfterFinished` | `86400` | A failed Job is kept this long for its log. `null` keeps it |
| `migration.backoffLimit`, `migration.activeDeadlineSeconds` | `1`, `300` | |

The Job's pod carries the labels `app.kubernetes.io/name: <name>-migrate` and `app.kubernetes.io/component: migration`, not the application's selector labels, so the Service, PodDisruptionBudget and HPA never count it. Since chart 0.3.1 it runs under its own ServiceAccount, created as a `pre-install,pre-upgrade` hook (weight `-10`, before the Job) because a pre-install hook runs before the chart's normal resources exist, with no API token mounted (`automountServiceAccountToken: false`). With `database.caSecret` set it mounts the CA bundle too.

A successful Job is deleted. A failed one stays for `ttlSecondsAfterFinished` so you can read its logs:

```bash
kubectl -n yuyu get jobs
kubectl -n yuyu logs job/yuyu-yuyu-migrate
```

The Job needs only PostgreSQL and DNS egress. Set `migration.enabled: false` only if you run migrations some other way.

### A lock timeout for the migration only

Some release notes suggest a lock timeout on the migrator's `DATABASE_URL` only (see [Operations](/deploy/operations#locks)). With chart 0.2.0, give the Job a Secret of its own and set `migration.existingSecret` to it. The application pods keep the runtime Secret. The Job's Secret must hold every key the Job receives (`templates/migration-job.yaml`): `DATABASE_URL`, and with `migration.checkInstanceSecrets: true` (recommended above) also `MFA_ENCRYPTION_KEY`, with the same value as the runtime Secret. A missing key stops the Job with `CreateContainerConfigError` and the upgrade fails.

```bash
# Example only. /secure/path/yuyu-migrate.env (owner-only) holds two lines:
#   DATABASE_URL=<the runtime DATABASE_URL>&options=-c%20lock_timeout%3D5s
#   MFA_ENCRYPTION_KEY=<the same value as in yuyu-runtime>
kubectl -n yuyu create secret generic yuyu-migrate --from-env-file=/secure/path/yuyu-migrate.env
```

```yaml
# Example only
migration:
  existingSecret: yuyu-migrate
  checkInstanceSecrets: true
  # secretKeys stays [DATABASE_URL]; MFA_ENCRYPTION_KEY is added because checkInstanceSecrets is true
```

`check-instance-secrets.mjs` also reads `SUPER_ADMIN_EMAIL`, but only for its warning about a super-admin without an authenticator; to get that warning in the Job, add the key to the Secret and to `migration.secretKeys`. Keep `sslcert=` in the URL if the runtime URL has it: `database.caSecret` mounts the CA into the Job too. For a real cluster create it through External Secrets or Sealed Secrets like the runtime Secret. (Chart 0.1.0 gave the Job and the pods the same Secret, so this needed a hand-run Job.)

### One-off scripts

`scripts/clear-invalid-upload-urls.mjs` (after the December release) and the other checks run from the migrator image. `docs/PRODUCTION_RELEASE.md` suggests a one-off pod, for example `kubectl run yuyu-upload-urls --rm -it --restart=Never --image=<migrator image> --overrides='<pod spec with the release env>' -- node scripts/clear-invalid-upload-urls.mjs`. It needs `DATABASE_URL` and, for `--apply`, `NEXT_PUBLIC_BASE_URL`.

## Probes

| Probe | Check | Timing |
| --- | --- | --- |
| Startup | `GET /api/health` | every 5 s, up to 30 failures |
| Liveness | `GET /api/health` | every 20 s, timeout 3 s, 3 failures |
| Readiness | `exec`: `node -e` fetches `http://127.0.0.1:3000/api/health/db` with `Authorization: Bearer ${HEALTHCHECK_SECRET}` | every 15 s, timeout 5 s, 3 failures |

Liveness has no dependencies. `/api/health` returns only `ok` and `time` (no uptime). Readiness checks PostgreSQL, and when the image was built with `YUYU_BUILD_SHA` its response carries `X-Yuyu-Build`. A pod whose database check fails leaves the Service without being restarted. Redis health is not part of any probe, so monitor it separately.

## Replicas, HPA and PDB

- With `autoscaling.enabled: true` the HPA owns the replica count and the Deployment omits `replicas`, so upgrades do not reset it. Defaults: 2 to 6 replicas, 70% CPU, 75% memory (both targets are always set). The HPA needs a metrics source in the cluster.
- Multiple replicas need one shared `REDIS_URL` (`rediss://`). Rate limits, the shared email send budget and live check-in pub/sub go through it.
- Every pod runs its own outbox worker. Row claims make that safe, and the sending rate is a total for the whole instance, not per pod.
- `podDisruptionBudget.minAvailable: 1` only helps with two or more replicas. With one replica it blocks voluntary evictions such as node drains.
- Default resources are requests 500m CPU and 1Gi memory, limits 2 CPU and 4Gi. Add `ephemeral-storage` if the cluster enforces it. The release notes advise keeping the 4 GiB limit: large-event dashboards can peak around 1.4 GB under concurrent load.
- `nodeSelector`, `tolerations` and `affinity` are passed straight through to the pod spec. The chart sets no default anti-affinity.

## Network policy

Since chart 0.3.0 `networkPolicy.enabled` is `true` by default, and the chart creates two NetworkPolicy objects. The application port should be reachable only through the trusted proxy, because the client address used for rate limits comes from a header that proxy sets ([Configuration](/reference/configuration)). The policies only have an effect when the network plugin enforces NetworkPolicy.

Two things depend on the cluster, so the chart **does not render** until each is stated or explicitly waived (`templates/_helpers.tpl`):

| Value | Meaning | Opt-out |
| --- | --- | --- |
| `networkPolicy.ingress.from` | NetworkPolicyPeer entries that may reach the application port: normally the ingress controller | `networkPolicy.ingress.allowAllSources: true` |
| `networkPolicy.egress.backingServices.to` | NetworkPolicyPeer entries for PostgreSQL and Redis | `networkPolicy.egress.backingServices.allowAnyDestination: true` |

An empty `from` is never rendered as "every source" on its own, and a list together with its opt-out is an error too. Every switch must be a real boolean (`true`, not `"true"`), and every entry of `ingress.from`, `backingServices.to` and `egress.dnsTo` must set `podSelector`, `namespaceSelector` or `ipBlock`. `networkPolicy.enabled: false` creates no policy at all.

What the two policies allow:

- **Application pods.** Ingress: TCP to the application port only, from `networkPolicy.ingress.from`. Egress:
  - DNS (UDP and TCP 53) when `networkPolicy.egress.allowDns` is true: to any address, or only to the peers in `networkPolicy.egress.dnsTo` when that is set;
  - the TCP ports in `networkPolicy.egress.backingServices.ports` (default 5432 and 6379) to the `backingServices.to` peers;
  - when `networkPolicy.egress.public.enabled` is true, the TCP ports in `networkPolicy.egress.public.ports` (default 443, 8443, 465 and 587) to `public.cidr` (`0.0.0.0/0`) minus `public.except` (default `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `198.18.0.0/15` and `240.0.0.0/4`). A cluster whose pod, service or node ranges lie outside that list must add them to `public.except`;
  - any further rules in `networkPolicy.egress.rules` (empty by default). They are added to the rules above; they do not replace them.
- **Migration Job.** No ingress. Egress: DNS, the TCP ports in `networkPolicy.migrationEgress.ports` (default 5432) to the same `backingServices.to` peers, plus `networkPolicy.migrationEgress.rules` (empty by default). This policy is a hook with weight `-10`, so it exists before the Job. Helm does not remove it on uninstall, and it stays when you later set `networkPolicy.enabled: false` or `migration.enabled: false`: delete it yourself with `kubectl -n <namespace> delete networkpolicy <release>-yuyu-migrate`.

The defaults do not cover an S3 endpoint or SMTP relay inside the cluster or on a private address, PostgreSQL or Redis on another port (`backingServices.ports`, `migrationEgress.ports`), SMTP on 25 or 2525 (`public.ports`), a dual-stack or IPv6 cluster (the public rule is IPv4 only), NodeLocal DNSCache when `dnsTo` is set, and link-local credential endpoints (for example EKS Pod Identity, 169.254.170.23, and instance metadata), which are excluded on purpose. Add a rule to `networkPolicy.egress.rules`, or change the value named, for each one you rely on. The kubelet must still reach the pod for the HTTP startup and liveness probes, which most network plugins allow from the pod's own node; readiness is an `exec` probe inside the pod.

```yaml
# Examples from the chart README
networkPolicy:
  ingress:
    from:
      # ingress-nginx. For Traefik use its namespace and app.kubernetes.io/name: traefik.
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: ingress-nginx
        podSelector:
          matchLabels:
            app.kubernetes.io/name: ingress-nginx
            app.kubernetes.io/component: controller
  egress:
    backingServices:
      to:
        - ipBlock:
            cidr: 10.20.0.0/24 # your database and Redis subnet
```

`namespaceSelector` and `podSelector` in one list item mean "these pods in that namespace"; written as two items they mean "either", which is much wider. A controller on `hostNetwork`, or a load balancer that sends traffic straight to pod addresses, needs an `ipBlock` instead. Render the result before you deploy and read it:

```bash
helm template yuyu charts/yuyu --namespace yuyu --values /secure/path/values-production.yaml --show-only templates/networkpolicy.yaml
```

`charts/yuyu/ci/` holds three small values files (stated peers, the opt-outs, policy disabled) that `tests/unit/helm-chart-hardening.test.ts` renders where Helm is installed.

With `networkPolicy.enabled: false`, under a default-deny egress policy of your own, allow app pods to reach PostgreSQL, Redis, object storage, the SMTP relay (typically TCP 465 or 587), `accounts.google.com`, `oauth2.googleapis.com` and `www.googleapis.com` over HTTPS when Google sign-in is enabled, the alert webhook host (HTTPS 443), organisation webhook receivers (443 and 8443), the Apple, Google and browser push services when [wallet live updates](/features/wallet-passes#operating-it) or [push notifications](/features/push-notifications) are on (HTTPS 443), and DNS.

### Paths that need no public route

`/api/internal/` (the scheduler trigger, `CRON_SECRET`) and `/api/health/db` (readiness, `HEALTHCHECK_SECRET`) are for callers inside your infrastructure. Both answer 404 without their bearer secret; as defence in depth, do not route them through the public ingress either. The readiness probe calls the pod directly, and a scheduler inside the cluster can call the Service once it is listed in `networkPolicy.ingress.from`. The chart's Ingress routes every path of the host to the application, so block the two prefixes at the controller or the proxy in front of it.

## Upgrade

1. Complete the [production checklist](/deploy/production-checklist) items that apply, and read the release's migration notes ([Operations](/deploy/operations#upgrades-and-rollback)).
2. Back up the database and record the current image tag and Helm revision (`helm -n yuyu history yuyu`).
3. Update the image tags (or digests) in your values file.
4. Run the upgrade:

   ```bash
   helm upgrade --install yuyu charts/yuyu --namespace yuyu \
     --values /secure/path/values-production.yaml --wait --timeout 10m
   ```

5. Verify readiness, the outbox heartbeat, a test email and error rates.

The default strategy is `RollingUpdate` with `maxUnavailable: 0` and `maxSurge: 1`, so for a short time the old and new release run together.

::: warning Old and new releases side by side
For a release whose notes forbid overlap, deploy with `--set updateStrategy.type=Recreate --set updateStrategy.rollingUpdate=null`. This causes a short outage. Helm merges maps, so `rollingUpdate` must be cleared explicitly. The previous release's outbox worker marks email kinds it does not know as `FAILED`. The new release requeues such rows once, for those created in the last 7 days.
:::

### Upgrading to chart 0.3.1

The migration Job now runs with a read-only root filesystem and under its own hook ServiceAccount instead of the namespace's `default` account. Nothing is needed unless the cluster adds image pull secrets (or other settings) to the `default` ServiceAccount: then list the pull secrets in `imagePullSecrets`, or set `migration.serviceAccount.create=false` to keep `default`. A migrator image that writes somewhere other than `/tmp` and its home directory can be run as before with `migration.readOnlyRootFilesystem.enabled=false`. Images are now built with the build-only salt instead of the runtime Server Actions key ([Operations](/deploy/operations#deployment-and-security-hardening-no-migration)).

### Upgrading from chart 0.2.0

Chart 0.2.0 created no NetworkPolicy unless asked. On 0.3.0 `helm upgrade` stops with an error, before anything changes in the cluster, until the values file does one of these:

1. **Recommended:** set `networkPolicy.ingress.from` to the ingress controller and `networkPolicy.egress.backingServices.to` to the PostgreSQL and Redis peers ([Network policy](#network-policy)). If S3 or SMTP are on private addresses, add them to `networkPolicy.egress.rules` first, or uploads and email stop.
2. Keep a policy but waive a restriction: `networkPolicy.ingress.allowAllSources: true` and/or `networkPolicy.egress.backingServices.allowAnyDestination: true`.
3. Keep the previous behaviour: `networkPolicy.enabled: false`. If an install or upgrade attempt already ran with the policy enabled (including one that failed at the migration Job), also run `kubectl -n <namespace> delete networkpolicy <release>-yuyu-migrate`: that policy is a Helm hook and is not removed when the policy is switched off.

If `networkPolicy.enabled` was already `true` on 0.2.0: `networkPolicy.egress.rules` and `networkPolicy.migrationEgress.rules` no longer hold the default rules. The database and Redis rule moved to `egress.backingServices` (and `migrationEgress.ports`), the public HTTPS and SMTP rule to `egress.public`, and a list of your own in `rules` is now added to those instead of replacing them. Remove entries copied from the old defaults, and set `backingServices.to`.

After the upgrade, check sign-in, an upload, a test email from Super admin → Settings, and the migration Job's logs.

### Upgrading from chart 0.1.0

Chart 0.2.0 changes behaviour on upgrade (`CHANGELOG.md` upgrade notes and the chart README):

- The root filesystem is read-only by default.
- An enabled Ingress needs `tls` or `ingress.tlsTerminatedUpstream=true`.
- The migration Job receives only `DATABASE_URL` (plus `MFA_ENCRYPTION_KEY` with `checkInstanceSecrets`), read from `existingSecret` or `migration.existingSecret`; that Secret must hold all of those keys. Set `migration.envFromSecret: true` to keep the old behaviour while you check.
- The Job runs as uid 1000, matching the migrator image's new `USER 1000:1000`.
- Application pods get their own ServiceAccount and no API token.
- The default ingress host is now the placeholder `events.example.com`.

## Rollback

```bash
helm -n yuyu rollback yuyu REVISION --wait
```

This restores the previous manifests and image. The chart defines only `pre-install` and `pre-upgrade` hooks, so a rollback runs no migration Job and reverses nothing in the database. Image-only rollback is safe only while the database holds no data the old release cannot read. Otherwise restore the pre-upgrade backup. Details are in [Operations](/deploy/operations#upgrades-and-rollback).

A failed migration is not a rollback case. It rolled back atomically. Fix the cause and run the upgrade again.

## Further reading

- [Reverse proxy and TLS](/deploy/reverse-proxy), [Operations runbook](/deploy/operations), [Production checklist](/deploy/production-checklist)
- [Deployment](/reference/deployment), [Configuration](/reference/configuration)
- `charts/yuyu/README.md` and `charts/yuyu/values.yaml` in the repository
