# Ship Different Connect troubleshooting

A Ship Different Connect connection passes through four stages:

1. **This device** reaches Ship Different Connect over the internet.
2. **Ship Different Connect** verifies your sign-in and host link.
3. **The host's tunnel** (`cloudflared`) forwards the request to the host.
4. **Ship Different on the host** answers.

When a connection fails, open **Settings → Environments**, select the environment, and choose **Details** (**What went wrong** on mobile)—the first failed stage identifies the cause below. On the host itself, run `shipdiff connect status` or check **Settings → Sharing & access**.

## The host's tunnel is offline

Ship Different Connect could not reach the host's tunnel (host is asleep/offline, Ship Different isn't running, or outbound port 7844 is blocked).

1. Confirm the host is awake and running Ship Different.
2. Run `shipdiff connect status` on the host.
3. If the host was offline for two days or more on version 0.0.42 or older, start and update Ship Different on the host to recreate its tunnel.

## Port 7844 is blocked on the host

`cloudflared` connects outbound to Cloudflare on **TCP and UDP port 7844** (normal web traffic still works when 7844 is blocked).

- **Tailscale exit node**: Run `tailscale set --exit-node=` on the host or allow outbound 7844 on the exit node.
- **Work VPN / firewall**: Allow outbound TCP/UDP 7844, or bypass Ship Different Connect by adding a direct Tailscale route ([Reach one machine several ways](./remote-access.md#reach-one-machine-several-ways)).

## The tunnel works, but Ship Different does not answer

The tunnel is up, but Ship Different didn't respond on `127.0.0.1` (crashed, starting up, port changed, or `SHIPDIFF_HOST` bound only a non-loopback IP).

Restart Ship Different on the host (`shipdiff service restart` for a background service) and run `shipdiff connect status`.

## Ship Different on the host returned an error

The host answered but couldn't complete the request. A full disk on the host is one cause.

1. Check that the host has free disk space.
2. Restart Ship Different on the host (`shipdiff service restart` for a background service).
3. If it keeps failing, copy the diagnostics from **Details** and look for the trace ID in Ship Different's log on the host.

## The Ship Different Connect address does not resolve or answer

The host's Ship Different Connect address failed DNS, TLS, connection, or timed out.

1. Confirm the host is online and run `shipdiff connect status`.
2. If only the host fails, check DNS/VPN/proxy (stale DNS caches clear in ~30 minutes).
3. If the address is missing from public DNS, wait: the host asks Ship Different Connect to publish it again after 5 minutes, and it can take 30 more to appear everywhere.
4. If the address no longer points to this host, re-link it: toggle **Ship Different Connect** off and on in **Settings → Sharing & access**, or run `shipdiff connect link` and restart the server.

## This device can't reach Ship Different Connect

If the app says **Ship Different Connect did not answer in time**, Ship Different Connect itself may be slow. Wait a few minutes while Ship Different retries.

If it keeps failing, or the app says **This device can't reach Ship Different Connect**, check the client device's network:

1. Check for captive portals or dead Wi-Fi.
2. Temporarily disable VPNs, firewalls, ad blockers, or DNS filters (on iPhone, test turning off Wi-Fi **Connectivity Assist**).
3. Try another network or add a direct Tailscale route ([Reach one machine several ways](./remote-access.md#reach-one-machine-several-ways)).

## Sign-in, account, or link problems

- **Different account**: Sign in to the same Ship Different Connect account on both sides (on host: `shipdiff connect logout && shipdiff connect`).
- **Ship Different Connect disabled on host**: Turn on **Settings → Sharing & access → Ship Different Connect** or run `shipdiff connect`.
- **Link not yet applied**: Restart Ship Different on the host (`shipdiff service restart` or restart desktop app).
- **Expired session**: Sign out of Ship Different Connect and sign back in.
- **Waiting for device approval**: Approve the displayed code from an existing device or run `shipdiff auth connect-device approve <code>` on the host ([Approve new devices](./remote-access.md#approve-new-devices)).
- **Machine limit reached**: An account can link up to 100. Deregister an unused host, then restart the host.

## The clock is off

Ship Different Connect uses short-lived signed proofs. Enable automatic date and time on both the host and client device, then retry.

## The host runs an older Ship Different

Update Ship Different on the host machine ([Updating Ship Different](./updating.md)).

## Ship Different Connect returned an error

| Error                                            | Fix                                                                                                                           |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `environment_link_limit_exceeded` / tunnel limit | Deregister an unused host, then restart the host.                                                                             |
| `auth_invalid` / `invalid_bearer`                | Run `shipdiff connect login` (or `shipdiff connect logout && shipdiff connect`), then restart the server.                     |
| Expired or invalid link proof                    | Sync system clock, update Ship Different, and restart.                                                                        |
| HTTP 403 (unrecognized)                          | If device approval is on, update the client and approve it; otherwise check proxies/firewalls and save any Cloudflare Ray ID. |
| HTTP 408, 429, or 5xx                            | Temporary—wait a few minutes for automatic retry.                                                                             |

After fixing a permanent error, restart the host (`shipdiff service restart` or restart `shipdiff serve`). If Ship Different stops when SSH disconnects, see [background-service troubleshooting](./background-service.md#troubleshooting).

## Report a problem

Open an issue on [GitHub](https://github.com/rockface-dev/shipdiff/issues) with:

- **Copy diagnostics** from the environment's **Details**
- Output of `shipdiff connect status` on the host
- Trace ID (if shown)
- `~/.shipdiff/userdata/logs/relay-client.ndjson` (tunnel tokens are already stripped)
