# FAQ

## What do I pay for?

Ship Different is free. Use your existing Claude Code subscription or another [provider account](./install.md#providers). Ship Different Connect includes [100 host machines](./remote-access.md#how-many-machines) for each account. A phone or browser controls a host and doesn't count toward this limit.

## Can I add a bunch of accounts for one provider?

Ship Different is not made for switching between many accounts, and a provider may close accounts that are used that way: read its terms first.

A second account, for work, is fine. How to set up two: [Codex](./providers-codex.md#use-multiple-accounts) · [Claude](./providers-claude.md#multiple-accounts-and-presets). A larger pool belongs outside Ship Different, in a proxy you run yourself such as [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI); Ship Different can then show its limits under **Usage**: [connect a hub](./usage.md#connect-a-cliproxyapi-hub).

## Can I use local models or an API key?

See [Claude routers](./providers-claude.md#openrouter-and-local-routers) and [text generation](./text-generation.md) for titles and summaries. Chat requires a configured agent.

## Where does my code go?

Your code and prompts go directly from your machine to your chosen provider.

When you use Ship Different Connect's tunnel, what you see and type on another device travels between that device and your machine through Cloudflare (`cloudflared` on your machine). **Cloudflare can read that traffic:** prompts, answers, file contents and terminal output. It is encrypted between your device and Cloudflare, and between Cloudflare and your machine, but not end to end: Cloudflare decrypts it in between. The tunnel belongs to the Cloudflare account of this build's maintainers, so you trust them too. Their server, the relay, sets up the link and does not carry that traffic. To keep Cloudflare out of it, connect over your own network, Tailscale or SSH. To do without the relay too, pair your devices directly: a direct route that Ship Different found through Ship Different Connect still signs in through it. See [Remote access](./remote-access.md#reach-one-machine-several-ways). [What Ship Different Connect records](./telemetry.md#what-ship-different-connect-records) lists what the relay keeps.

What the app itself sends about its use is on another page: [telemetry and diagnostics](./telemetry.md).

## Why is my provider missing?

Check the CLI and sign-in on the host. Set its [Command](./install.md#providers) if the server uses a different `PATH`. For connection failures check [environment diagnostics](./t3-connect-troubleshooting.md).

## Open source licenses

Open **Settings → About → Legal → Open source licenses → View licenses** or **Settings → About → Open source licenses** on mobile. The [MIT license](https://github.com/pingdotgg/t3code/blob/main/LICENSE) covers source code. Public forks need [their own branding](https://github.com/pingdotgg/t3code/blob/main/TRADEMARK.md).
