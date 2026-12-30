# Reverse proxy and TLS

The Yuyu container speaks plain HTTP on port 3000. It does not terminate TLS. In production something in front of it must: a reverse proxy on the host, a Kubernetes ingress, a CDN or a load balancer. The application depends on that edge for four things: terminate HTTPS, report the client address in the header that `TRUSTED_PROXY_IP_HEADER` names, set `Host` and `X-Forwarded-Host` itself, and leave the live ticket stream unbuffered. This page covers each, with example configurations. The authority is "Client address behind proxies" in `docs/CONFIGURATION.md`.

::: warning The configurations below are examples
The repository ships one proxy configuration, the nginx block in `docs/DEPLOYMENT_STAGING.md`. The production nginx and Caddy files here are written for this wiki, follow the documented requirements, and have not been tested against your environment. Adapt them and verify the behaviour as shown in [Verify](#verify).
:::

## TLS

- The app does not serve TLS and the repository has no certificate tooling. Use your platform's certificate management or a tool such as Certbot (the staging host uses it).
- `AUTH_URL` and `NEXT_PUBLIC_BASE_URL` must be the same HTTPS origin. Production startup and `production:check` reject `http` and a mismatch. (The CI-only test mode, `CI=true` with `ALLOW_INSECURE_PRODUCTION_TESTS=1`, is never for deployed environments.)
- Public links are built from `NEXT_PUBLIC_BASE_URL`, not from request headers, and Auth.js builds its callback URLs from `AUTH_URL` in production.
- Production responses carry HSTS (`max-age=63072000; includeSubDomains; preload`). Do not serve the hostname over plain HTTP other than to redirect.
- Keep the container port private. Bind it to `127.0.0.1`, or use a private network, so nobody can reach the app without passing through the proxy. See [Docker on a single host](/deploy/docker#_5-start-the-application).
- Changing the public hostname needs a rebuild. Update DNS, TLS, proxy, scheduler and monitor targets together and keep an HTTPS redirect from the old host. See [Configuration](/reference/configuration).

If Cloudflare proxies the app, disable Email Address Obfuscation for the hostname. Yuyu sends `Cache-Control: no-transform` on HTML so Cloudflare does not inject its unsigned email-decoder script into pages protected by the nonce-based CSP.

### Page caching

`proxy.ts` sets `Cache-Control` on every page, so a CDN or proxy cache must honour it and not cache HTML on its own rules:

| Request | `Cache-Control` |
| --- | --- |
| Signed-in requests, and pages with a token in the URL (tickets, team and solo links, attendance confirmation, crew sign-up, invitations, password reset, email verification) | `private, no-cache, no-store, max-age=0, must-revalidate, no-transform` |
| Every other page, signed out | `private, no-cache, no-transform`. Each page carries its request's CSP nonce, so no shared cache may keep it; the browser revalidates and keeps its back-forward cache |
| `/sw.js` | `no-cache, no-store, must-revalidate, no-transform` |
| Public files, generated share images and `/.well-known/` files | Their own caching (`/.well-known/security.txt`: `public, max-age=86400`) |

## What the edge must do

| Requirement | Why |
| --- | --- |
| Be the only way to reach the app (and any inner proxy) | Whoever can connect around the outermost proxy can write the trusted part of the client-address header |
| Report the client address as described in [Client address](#client-address) | Every per-address rate limit keys on it |
| Set `Host`, `X-Forwarded-Host` and `X-Forwarded-Proto` itself, never pass the client's values on | Next.js compares a Server Action's `Origin` with `X-Forwarded-Host` |
| Refuse `TRACE` | Next.js cannot represent such a request and answers it with a bare `500`. nginx refuses it by default (`405`) |
| Not buffer `/api/ticket/:token/events`, and allow idle reads of at least 30 s | See [Live ticket stream](#live-ticket-stream-and-buffering) |
| Accept request bodies of at least 6 MB | See [Upload size](#upload-size) |

What the app does at the request layer (`proxy.ts`, `next.config.ts`), so you know what to expect through the proxy:

- Pages answer `405` with `Allow: GET, HEAD, POST, OPTIONS` to any other method. API routes answer `405` for methods they do not export.
- A decoded path with a control character, or a query parameter with a NUL byte, gets `400`. A path that cannot be percent-decoded gets `400`.
- In production a page `POST` (a Server Action) whose `Origin` is neither the `NEXT_PUBLIC_BASE_URL` origin nor a host in `ALLOWED_ACTION_ORIGINS` on the same scheme gets `403`. Requests without an `Origin` header are let through to Next's own check.
- Every path except `/embed/*` sends `X-Frame-Options: DENY`. Everything under `/api/ticket/:token/` sends `Referrer-Policy: no-referrer`. `/_next/image` is off (404).
- `/api/health` returns only `ok` and `time`.

### Server Action origins and other hostnames

Pass the original `Host` through. Server Actions are accepted only from the canonical origin. Any other hostname that serves the app (a CDN or proxy host) must be listed in `ALLOWED_ACTION_ORIGINS` **both at build time and at runtime**, or its form posts get `403`. The shipped `Dockerfile` does not pass it into the build. See [Configuration](/reference/configuration#server-action-origins).

## Client address

`TRUSTED_PROXY_IP_HEADER` is required in production and must be exactly `x-forwarded-for`, `x-real-ip` or `cf-connecting-ip`. The application never sees the visitor's connection, only headers, and takes the client address only from the part of a header that a trusted proxy wrote (`lib/clientIp.ts`):

| Value | How the address is read |
| --- | --- |
| `x-forwarded-for` | The entry `TRUSTED_PROXY_HOPS` (1 to 10, default 1) places from the **right**. With 1 that is the last entry: the address seen by the proxy directly in front of Yuyu. Everything to its left is ignored |
| `x-real-ip`, `cf-connecting-ip` | Exactly one address, which the edge must overwrite |
| Header missing | The client is `unknown` |
| Chain shorter than the hop count, a list in a single-address header, or not an IP address | The client is `invalid` |

Addresses are normalised and IPv6 clients are grouped by /64. `unknown` and `invalid` are shared identities, so a wrong setting makes limits stricter (everyone throttled together), never avoidable.

### What to set for each topology

From `docs/CONFIGURATION.md`:

| Deployment | Setting |
| --- | --- |
| One reverse proxy in front of the container (nginx, Caddy, Traefik, HAProxy on the Docker host) | `TRUSTED_PROXY_IP_HEADER=x-forwarded-for`, `TRUSTED_PROXY_HOPS=1`. Correct whether the proxy overwrites the header or appends to it |
| Kubernetes, where the ingress controller receives the visitor's connection itself (a load balancer that preserves the client address, or PROXY protocol) | The same: `x-forwarded-for`, `TRUSTED_PROXY_HOPS=1` |
| An edge proxy or HTTP load balancer in front of the ingress controller or reverse proxy (two proxies) | Configure the inner proxy to trust the edge and keep its `X-Forwarded-For` entry (Traefik `forwardedHeaders.trustedIPs`, ingress-nginx `use-forwarded-headers`, Caddy `trusted_proxies`). By default it replaces the header with the edge's own address and every visitor looks the same. Then set `x-forwarded-for` with `TRUSTED_PROXY_HOPS` equal to the number of proxies that append an entry (2 when both do). Alternatively have the edge overwrite `X-Real-IP`, pass it through unchanged, and set `x-real-ip` |
| Behind Cloudflare | `TRUSTED_PROXY_IP_HEADER=cf-connecting-ip`, and allow only Cloudflare to reach the origin (Cloudflare Tunnel, a firewall limited to Cloudflare's ranges, or Authenticated Origin Pulls). Cloudflare appends to an existing `X-Forwarded-For`, so do not use `x-forwarded-for` with the default hop count there. Keep Cloudflare's "Pseudo IPv4" off: it replaces each IPv6 visitor with a different IPv4 address and defeats the /64 grouping |

The Helm chart's README adds per-controller notes: ingress-nginx with its defaults overwrites `X-Real-IP` and `X-Forwarded-For` with the address it saw, so `x-real-ip` also fits there. With `use-forwarded-headers` or `compute-full-forwarded-for` it passes the client's values on, and the load balancer in front must overwrite them. See [Kubernetes with Helm](/deploy/kubernetes#client-address-per-ingress-controller).

**Too few hops**, or a header the edge does not set, groups every visitor under one identity: sign-in allows 10 attempts a minute per address, so users are throttled together. **Too many hops**, or an app reachable around the proxy, lets a client choose its own identity. `npm run production:check` refuses `TRUSTED_PROXY_HOPS` outside 1 to 10 and warns when `x-forwarded-for` is used without it.

The Quality gate's job uses `x-forwarded-for`, and its browser tests switch to `cf-connecting-ip` so each browser context gets its own address. Staging uses `x-forwarded-for` with `TRUSTED_PROXY_HOPS=1`.

### Page renders and CDNs

Anonymous page and share-image renders are limited to 240 a minute per client address (`page`), and router prefetches to 1,200 (`pagePrefetch`). Signed-in sessions and unlocked stations get 1,200 a minute per identity. For a launch spike from one large network, put a caching CDN in front rather than raising the limit. When the page limit refuses requests the process logs a `[rateLimit]` warning without addresses; refusals of `unknown` or `invalid` point at the proxy settings.

## Live ticket stream and buffering

`GET /api/ticket/:token/events` is a Server-Sent Events stream. It tears an attendee's open ticket the moment they are checked in. What the route does (`app/api/ticket/[token]/events/route.ts`, `lib/ticketStreamRegistry.ts`):

| Behaviour | Value |
| --- | --- |
| Content type | `text/event-stream; charset=utf-8` |
| Response headers | `Cache-Control: no-store, no-transform`, `X-Accel-Buffering: no`, `Connection: keep-alive`, and `Referrer-Policy: no-referrer` |
| Heartbeat | A `: ping` comment every 25 s |
| Maximum stream life | 10 minutes. The browser's `EventSource` reconnects |
| Events | An initial `state`, then one `checked-in`, then the stream closes. Already checked-in tickets get one `state` event and close |
| Rate limit | 60 connections per address per minute (`ticketEvents`), then `429` |
| Open streams per ticket | 4 per process. A new one replaces the oldest |
| Open streams per address | 200 per process (`TICKET_STREAMS_PER_ADDRESS` changes it). A further one gets `429`, and the ticket page falls back to its status check, which backs off on `429` |
| Open streams per process | 5,000. A new stream replaces the oldest stream of the busiest address |
| Unknown or malformed token | Empty `404` |

The requirements on your proxy:

1. **Do not buffer** `text/event-stream` responses for `/api/ticket/`. `X-Accel-Buffering: no` tells nginx not to, but configure it explicitly anyway. The source's own guidance is `proxy_buffering off` for nginx.
2. **Allow idle reads of at least 30 seconds.** The heartbeat is every 25 s, so a 60 s read timeout (what the docs and chart use) leaves headroom.
3. **Share Redis between replicas.** Check-in notifications travel between replicas through Redis pub/sub, and the subscription is keyed by registration id, not by ticket token. The repository documents no sticky-session requirement.

If any of this is wrong the site still works, but the ticket tears only at the page's 15 s status poll (`ticketStatus`, 120 reads per address per minute).

For ingress-nginx, the chart documents `nginx.ingress.kubernetes.io/proxy-buffering: "off"` and `nginx.ingress.kubernetes.io/proxy-read-timeout: "60"`. See [Kubernetes with Helm](/deploy/kubernetes#ingress-annotations-and-the-ticket-stream). Other controllers need their own equivalents. The repository does not document them.

## Upload size

Server Actions accept bodies up to 6 MB (`bodySizeLimit: "6mb"` in `next.config.ts`), and the Next.js proxy layer reads at most 7 MB of a request body (`proxyClientMaxBodySize: "7mb"`). The edge's request-body limit must be at least 6 MB, or uploads fail at the edge. nginx's default `client_max_body_size` is 1 MB. The examples below use 8 MB, which is an example choice.

## Example: nginx

An example for a host where nginx terminates TLS and the container is published on `127.0.0.1:3000`. Set `TRUSTED_PROXY_IP_HEADER=x-forwarded-for` and `TRUSTED_PROXY_HOPS=1` in `yuyu.env`. Certificate paths and the hostname are placeholders.

```nginx
# Example only. Not shipped or tested by the Yuyu repository.
server {
    listen 80;
    server_name events.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    http2 on;
    server_name events.example.com;

    ssl_certificate     /etc/ssl/yuyu/fullchain.pem;
    ssl_certificate_key /etc/ssl/yuyu/privkey.pem;

    client_max_body_size 8m;

    # Live ticket stream: never buffer, allow idle reads longer than the 25 s heartbeat.
    location /api/ticket/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 60s;
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Notes:

- `X-Real-IP` and `X-Forwarded-For` are both set to `$remote_addr`, which replaces whatever the client sent. This follows the staging block. Appending with `$proxy_add_x_forwarded_for` is equally safe with `TRUSTED_PROXY_HOPS=1`, because entries a client sent in front are ignored. `x-real-ip` also works, because the block sets it from `$remote_addr`.
- `$host` is the request's `Host` header, so with this block alone the client still picks the value that reaches Yuyu. To meet the "set `Host` and `X-Forwarded-Host` itself" requirement, either write the literal hostname (`proxy_set_header Host events.example.com;` and the same for `X-Forwarded-Host`), or add a `default_server` for port 443 that refuses other hosts (for example `return 444;`) so this block only ever sees `events.example.com`. nginx answers `TRACE` with `405` by default.
- The `/api/ticket/` location mirrors the staging configuration. `http2 on;` is the syntax for current nginx. Older versions use `listen 443 ssl http2;` (as the staging block does). Check your version.
- Validate and reload with `sudo nginx -t && sudo systemctl reload nginx`.
- If a CDN or second proxy sits in front of nginx, follow [What to set for each topology](#what-to-set-for-each-topology). With the default settings every visitor would share the CDN's address.

## Example: Caddy

An equivalent example. Caddy obtains and renews certificates automatically for a public hostname. Set `TRUSTED_PROXY_IP_HEADER=x-forwarded-for` and `TRUSTED_PROXY_HOPS=1` in `yuyu.env`.

```txt
# Example only. Not shipped or tested by the Yuyu repository.
events.example.com {
	request_body {
		max_size 8MB
	}

	# Live ticket stream: flush immediately.
	handle /api/ticket/* {
		reverse_proxy 127.0.0.1:3000 {
			flush_interval -1
			header_up X-Real-IP {remote_host}
			header_up X-Forwarded-For {remote_host}
		}
	}

	handle {
		reverse_proxy 127.0.0.1:3000 {
			header_up X-Real-IP {remote_host}
			header_up X-Forwarded-For {remote_host}
		}
	}
}
```

Notes:

- `header_up` with a value replaces the request header sent upstream, so the client's own value is not forwarded.
- Caddy's flushing, timeout, `TRACE` and forwarded-header behaviour is Caddy's, not something the Yuyu source states. `flush_interval -1` asks for immediate flushing. Confirm with the checks below.

## Verify

### Client address

After every proxy change, run the forged-header check from `docs/CONFIGURATION.md` from outside. These requests carry no credentials and create nothing:

```bash
# 1. Forged headers must not help: expect ten non-429 answers, then 429 (the 10-a-minute sign-in limit).
for i in $(seq 1 11); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "X-Forwarded-For: 198.51.100.$i" \
    https://events.example.com/api/auth/callback/credentials
done
# 2. Visitors must not share an identity: while the first network still gets 429,
#    the same request from a second network (for example a phone on mobile data) must not.
```

If step 1 never reaches 429, the hop count is too high or the app is reachable around a proxy. If step 2 gets 429, the hop count is too low or a proxy replaces the header with its own address.

### Ticket stream

Register a test attendee on a staging or non-critical event to get a real ticket token, then request the stream through the public origin:

```bash
curl -N -i https://events.example.com/api/ticket/TICKET_TOKEN/events
```

You should see, immediately and without waiting for the response to complete:

- `content-type: text/event-stream; charset=utf-8`
- an `event: state` frame
- a `: ping` line roughly every 25 seconds, until the stream ends after 10 minutes or the check-in

If the body arrives only in a lump after a long delay, the proxy is buffering. Then check in the test ticket from the dashboard with the ticket page open and confirm the ticket tears at once, without waiting for 15 seconds. This is the check in step 6 of the repository's release procedure.

## Further reading

- [Configuration](/reference/configuration), [Realtime](/architecture/realtime), [Deployment](/reference/deployment)
- [Kubernetes with Helm](/deploy/kubernetes), [Staging environment](/deploy/staging), [Production checklist](/deploy/production-checklist)
- [docs/CONFIGURATION.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/CONFIGURATION.md), [docs/DEPLOYMENT_STAGING.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DEPLOYMENT_STAGING.md) for the shipped nginx block
