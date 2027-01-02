# Remote access

On the host, [install and sign in to an agent](./install.md#providers) and keep the computer awake. On the other computer, open https://app.shipdifferent.dev in the browser, or use the desktop app. On a phone, use the browser too: this fork has no phone app for everyone yet, and the store apps belong to the official project and do not connect to it. Accounts are by invitation for now. Without one, use [your own network](#pair-over-a-lan-or-private-network).

## Ship Different Connect

With Ship Different Connect on, what you see and type on another device goes through Cloudflare, and Cloudflare can read it: see [Where does my code go?](./faq.md#where-does-my-code-go).

1. In the desktop app on the host, sign in under **Settings → Sharing & access** and enable **Ship Different Connect**. Without the desktop app, run `shipdiff up` there as your normal user, choose Ship Different Connect and follow the printed sign-in link on any device. Verify with `shipdiff status`.
2. Sign in to the same account on the other device. Check **Settings → Environments** for the host. If it fails, open [Details](./t3-connect-troubleshooting.md).
3. Keep the desktop app open or install the [background service](./background-service.md) for unattended use. On Windows and Linux with a system tray, **Settings → Labs → Keep running in tray** lets you close the last window.

### Add a machine without signing in on it

Run `shipdiff connect --for you@example.com` on the new host. **Verify the address first. Its owner can take control of this machine.** Then open https://app.shipdifferent.dev/settings/connections in a browser where you are signed in, on a computer or a phone. Under **Machines waiting to join**, compare the code with the terminal before choosing **Add machine**. Use `shipdiff connect request status` or `shipdiff connect request cancel`. Repeat if expired.

Rename a host in **Settings → Environments** or run `shipdiff environment name "Big Box"`.

### Approve new devices

Turning on Ship Different Connect for a computer in the app also turns on **Require approval for new devices**. If it was off before, you can switch it off in the window that sets up Ship Different Connect; later, and if it was on already, in **Settings → Sharing & access** on the host. A computer that you link from the command line keeps its setting, which is off at first: any device signed into your account can then connect. With approval on, a new device shows a code and waits. Approve the code within ten minutes from an existing device or run `shipdiff auth connect-device approve <code>` on the host.

### How many machines

An account can link up to **100 host machines** (phones and browsers don't count).

## Pair over a LAN or private network

No account required. Only use plain HTTP on a trusted network. **Keep pairing links and codes private.**

1. On desktop enable **Settings → Sharing & access → Network access**, restart and create a one-time pairing link. On a CLI host use `shipdiff up --lan` or `shipdiff serve --lan` in the foreground, then `shipdiff pair`.
2. On the other device, a phone too, open the pairing URL in the browser. For plain HTTP use the direct URL since [app.shipdifferent.dev](https://app.shipdifferent.dev) needs HTTPS.
3. After 30 days of inactivity, pair again. For a lost link, [revoke it and any unknown sessions](#manage-or-revoke-access) before making another.

### Reach one machine several ways

Desktop and mobile prefer direct LAN or Tailscale routes when reachable. A host has such a route only after you open it: with **Network access** in its desktop app, `shipdiff up --lan` for the [background service](./background-service.md#local-network-access), or [Tailscale HTTPS](#tailscale-https). Ship Different Connect alone opens none. **A direct route over plain HTTP can be read by others on that network**, so open it only on a network you trust.

On a trusted network, allow Ship Different through Windows Firewall if prompted. In **Settings → Environments**, use **Add route** or reorder routes. A route discovered through Connect still depends on that login. Choose **Pair directly** while connected for independent authentication. Signing out or switching accounts removes Connect routes from this device.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**. In WSL-only mode, sign in to Tailscale on Windows and keep WSL localhost forwarding enabled.
  It stays with the tailnet you turned it on for: on another one it pauses, and it comes back when you switch back. If you turned it on before Ship Different remembered the tailnet, the one in use when you first start the updated app counts. To use it on the other tailnet instead, turn it off and on there. The route on the first tailnet stays until you switch back and remove it with the command below.
- **CLI**: Run `shipdiff serve --tailscale-serve` or `shipdiff pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Environments → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

## Desktop-managed SSH

Choose **Settings → Environments → Add environment → SSH** and enter a host or SSH alias. For Duo or 2FA on macOS/Linux enable SSH `ControlMaster` and connect from a terminal first.

- On Linux x64 or Apple silicon macOS, the host downloads its runtime using `curl` or `wget` and `tar`. Without internet, preinstall the exact `shipdiff` version requested on the host's `PATH` or use a previously cached matching release. Check `ssh user@host 'sh -lc "shipdiff --version; command -v claude codex"'`.
- Opening desktop on the host can replace the SSH server using the same ShipDiff home and interrupt work. Revoke sessions under **Sharing & access**.

## Browser on a remote environment

On desktop use **Servers** or **Forwarded ports** in the command palette to forward a remote port to localhost. On mobile long-press a localhost link or choose **Open on this device**. Turning off **Settings → Sharing & access → Preview tunnel** on the host disables both. Streamed tabs still work.

### Browser host setup

The first streamed tab downloads about 120 MB of Chromium. On minimal Linux or Ubuntu 23.10+, run `sudo "$(command -v shipdiff)" browser setup` once to install libraries, fonts and the sandbox profile. Run Ship Different itself as a regular user.

## Link another environment

To let agents work across machines, open **Settings → Environments → Linked environments → Link** on the source. Select the target and access level. Links are one-way unless you choose **Also link … back**. They don't chain and expire after 30 idle days.

The link and thread permissions both limit access. Below Full access, agents can modify only threads they start and skip project setup scripts. Prefer HTTPS or Tailscale. For a private LAN IP over plain HTTP, put the exact IP in `NO_PROXY` to keep credentials out of proxies. An encrypted link won't fall back to plain HTTP.

### Read a linked machine's threads

Open a remote thread link to follow it read-only. Choose **Connect to interact** for files or actions.

### Continue a thread on another machine

Update both machines. Finish or stop subagents. On an idle thread choose **Continue on another machine** from the menu (long-press on mobile), select the destination and confirm. Choose **Add project and move** to clone a missing project.

The original becomes read-only. Recent messages travel with the thread. Recreate scheduled tasks on the destination.

- **Git** needs a commit. A new worktree receives unpushed commits, edits and new files. Ignored files stay behind. Push first for transfers over 50 MB. An already checked-out branch gives you a detached checkout. A divergent destination branch can block the move.
- Commit and push submodule edits and changed Git LFS content first. Commit parent gitlink changes or avoid **Skip** on the destination. Stage LFS renames, copies and deletions. LFS files arrive as pointers and need Git LFS and a trusted endpoint. LFS inside submodules can't move.
- **No project** allows 10,000 entries and 50 MiB. Ignored files, `.env` variants and `node_modules` stay behind. Links, nested repositories, special files and incompatible names can block transfer.
- Subagent threads stay behind. If one resumes after a usage limit, its result goes to the moved thread. When that machine is off, Ship Different keeps trying for about a week and then says so in the copy left behind. Check the report for leftover work and `t3code/moved/…` branches. If limited by the link, open the destination and choose **Make it a normal thread** to lift those restrictions.

## Manage or revoke access

In **Settings → Sharing & access** filter to the intended host first. Changes can affect every displayed environment. Revoke unused links and each session for a lost device. **Sign out all other clients** also ends unused pairing links and incoming machine links.

Use `shipdiff pair --scope orchestration:read` to limit access. Repeat `--scope` for additional permissions. Re-pair to change them. **Account → Ship Different Connect → Deregister** or `shipdiff connect unlink` removes the host from Connect. Separately paired devices retain access.

For remote-only desktop use, disable **Settings → Environments → Local environment**.

## Guest links

Enable **Settings → Labs → Guest links** and Ship Different Connect on the online host. Choose **Share with guest** in the thread menu. The link works in one browser for 24 hours without sign-in.

**Guests see messages, files, reasoning and command output.** They can't browse the workspace or answer approvals. Review each proposed message and attachment before choosing **Send** (runs with the thread's permissions) or **Dismiss**. Choose **Stop sharing** in the thread or **Settings → Sharing & access → Shared threads** to revoke.

## Mobile notifications

**Not in this fork yet:** a phone app for everyone. Our iPhone app is with invited testers only, and the store apps belong to the official project and do not connect to it.

Sign in to Connect on the phone and each host. Direct pairing alone doesn't deliver push alerts. Enable **Settings → Sharing & access → Publish agent activity** on each host (shares titles, models and status with the relay) and **Settings → Notifications → Device Notifications** on the phone.

While you use Ship Different on a computer, a finished turn waits up to two minutes before your phone alerts. Reading the thread on any device first skips the alert. Approvals, questions and failures always alert right away. To alert for finished turns right away too, turn off **Hold phone alerts while you're at your computer** in **Settings → General** on a computer or **Settings → Notifications** on the phone. It applies to every connected environment that publishes activity, and appears after you reconnect to one that just started publishing.

Ordinary alerts are muted in the foreground. Android needs Google Play services. Reopen after a force-stop and check system **Agent alerts**. Enable **Live Activity Updates** on iOS, **Agent Live Updates** on Android 16+ or **Ongoing Agent Activity** on older Android.
