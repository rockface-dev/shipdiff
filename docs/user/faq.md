# FAQ

## Is Ship Different a harness?

No. A harness turns an LLM into an agent (tools, execution loop, and results)—like Claude Code's Agent SDK or Codex App Server. Ship Different drives those harnesses through one fast interface; it does not work without at least one installed agent.

Bring your own: Claude Code, Codex, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, or any [ACP agent](./providers-acp.md). See [Provider setup](./install.md#providers). (Longer read: [What is a harness?](https://t3.gg/blog/post/what-is-a-harness))

## Why use Ship Different instead of Claude Code or the Codex app?

- **Bring your own subscription**: Use Claude, Codex, and every other agent you already have installed in one place.
- **Remote-first**: Run `shipdiff up` on any box and drive it from anywhere.
- **On your phone too**: Approve steps, review PRs, and steer threads from the web app in the phone's browser.
- **Open source (MIT)**: Fork the source code under your own branding if you ever want something different.

## Can I use Ship Different with my Claude Code subscription?

Yes.

## How much does Ship Different cost?

Nothing. You pay your own model/agent providers. Ship Different Connect is free for up to 100 connected host machines per account (phones and browsers don't count). You can also self-host or use LAN/Tailscale.

## Can I fork or redistribute T3 Code?

Yes, for the source code. The [MIT License](https://github.com/pingdotgg/t3code/blob/main/LICENSE) covers source code only—not T3 Code's trademarks, name, wordmark, logos, or icons. Any public fork or build must use its own branding and clearly state that it is unofficial and not affiliated with T3 Tools, Inc. See [TRADEMARK.md](https://github.com/pingdotgg/t3code/blob/main/TRADEMARK.md).

## How many machines can I connect with Ship Different Connect?

Up to 100 for each account. Phones and browsers don't count.

## How do I use Ship Different remotely?

Your agents run wherever the Ship Different server runs (desktop, server, or VPS). Run `shipdiff up` on that machine and connect via Ship Different Connect, LAN, Tailscale, or [app.shipdifferent.dev](https://app.shipdifferent.dev). See [Remote access](./remote-access.md).

## How do I use Ship Different on my phone?

Open [the web app](https://app.shipdifferent.dev) in the phone's browser and connect it to your computer with Ship Different Connect (accounts are by invitation for now) or a pairing link. The phone is a remote control—your host computer runs the agents and must stay on. See [Mobile app](./install.md#mobile-app) and [Remote access](./remote-access.md).

## Why does Ship Different Connect keep disconnecting?

Open **Settings → Environments**, select the machine, and choose **Details**—the first failed check identifies the cause. See [Ship Different Connect troubleshooting](./t3-connect-troubleshooting.md). Tailscale also works great as a direct fallback.

## Can I add a bunch of accounts for one provider?

Ship Different intentionally does not include an automatic multi-account switcher to avoid risking provider TOS bans. Adding a separate work/personal account is supported ([Codex](./providers-codex.md#use-multiple-accounts), [Claude](./providers-claude.md#multiple-accounts-and-presets)). For larger pools managed externally (e.g. via [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)), Ship Different can display pooled limits under Usage ([Connect a hub](./usage.md#connect-a-cliproxyapi-hub)).

## Can I use an API key or OpenRouter instead of a subscription?

Yes. Add another provider instance in **Settings → Providers** with its own environment variables and endpoint (your subscription setup stays untouched). See [OpenRouter for Claude](./providers-claude.md#openrouter-and-local-routers) and [Providers](./install.md#providers).

## Does Ship Different support local models?

No. Ship Different focuses on frontier coding agents.

## Does my code go to ShipDiff servers?

No. Code and prompts go directly from your machine to your chosen provider.

When you use Ship Different Connect's tunnel, what you see and type on another device travels between that device and your machine through Cloudflare (`cloudflared` on your machine). **Cloudflare can read that traffic:** prompts, answers, file contents and terminal output. It is encrypted between your device and Cloudflare, and between Cloudflare and your machine, but not end to end: Cloudflare decrypts it in between. The tunnel belongs to the Cloudflare account of this build's maintainers, so you trust them too. Their server, the relay, sets up the link and does not carry that traffic. To keep Cloudflare out of it, connect over your own network, Tailscale or SSH. To do without the relay too, pair your devices directly: a direct route that Ship Different found through Ship Different Connect still signs in through it. See [Remote access](./remote-access.md#reach-one-machine-several-ways). [What Ship Different Connect records](./telemetry.md#what-ship-different-connect-records) lists what the relay keeps.

By default, Ship Different sends usage events with hashed IDs, provider and model names, token counts and timings. A custom model name is replaced by a label. Choose **Off**, **Minimal** or **Full** in **Settings → General → Privacy & telemetry** in the web or desktop app, or set `SHIPDIFF_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1` on the host. See [Product usage data](./telemetry.md).

## Worktrees are eating my disk. How do I clean them up?

Enable automatic cleanup in **Settings → Worktrees → Cleanup**, or run **Delete now** in **Settings → Maintenance → Cleanup**. See [Storage cleanup](./project-settings.md#storage-cleanup).

## Is there voice input?

Yes—on-device speech on iOS, Android, and macOS 26+ desktop, or via a paired environment on web/desktop/mobile. See [Voice input](./voice-input.md).

## Does it work on Windows, Mac, and Linux?

This fork runs on Linux (x64) and on Macs with an Apple chip, as a desktop app and as the `shipdiff` command. From a Windows computer, a Mac with an Intel chip or a phone, open [the web app](https://app.shipdifferent.dev) in the browser and connect to such a computer. See [Install](./install.md).

## Why is my provider not showing up?

Usually the provider CLI is not installed, not signed in, or not on the `PATH` of the **server machine** (especially with version managers). Authenticate on the server machine first (e.g. `codex login` or `claude auth login`) and set **Command** in **Settings → Providers** if needed.
