# Ship Different

**Give AI a folder and a job.**

Use the AI you already have. Switch whenever you like. It runs on your own computer, and you can reach it from another one or from your phone.

> [!IMPORTANT]
> **This is an unofficial fork** based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. The official project is [pingdotgg/t3code](https://github.com/pingdotgg/t3code).

[Download](https://github.com/rockface-dev/shipdiff/releases) · [Install](./docs/user/install.md) · [User guide](./docs/user/README.md) · [What is different](./fork/CHANGES.md) · [Report a problem](https://github.com/rockface-dev/shipdiff/issues)

Ship Different runs agents such as Claude Code and Codex on the computer that holds your code, and gives them one interface: several threads at once, each in its own branch if you like, what the agent changed as a diff, and questions you can answer from another room. You use the subscription or API key you already have. Ship Different is free and open source.

## Start

On Linux (x64) or a Mac with an Apple chip, with [Git](./docs/user/install.md) installed:

```bash
curl -fsSL https://github.com/rockface-dev/shipdiff/releases/download/update-feed/install.sh | sh
```

If the script ends with a line that adds a folder to your PATH, run that line. Then open a new terminal, go to your project and start it:

```bash
cd "/path/to/your/project" && shipdiff
```

Your browser opens. You need no account with us: choose **Skip for now** when it offers Ship Different Connect. Then choose **Set up** beside an agent, sign in to it and choose **Start**. If you prefer a window of its own, there is a [desktop app](./docs/user/install.md#desktop-app).

**New threads start in Full access: the agent runs commands without asking.** To be asked first, change **Settings → Threads → New threads → Permissions**.

## What is different

Ship Different takes in T3 Code's newest code every day and puts its own changes on top:

- **Fewer lost words and files.** Many of our changes repair a case in which a message, a draft, a picture or a file could get lost: after a restart, in a second window, or when an agent's work is undone.
- **Plainer questions.** Where something is about to be deleted, stopped or undone, the app says more exactly what it touches and what it leaves alone.
- **Its own connection service.** Ship Different Connect lets you reach your computers from a browser elsewhere. Accounts are by invitation for now. Without one, connect over [your own network](./docs/user/remote-access.md#pair-over-a-lan-or-private-network).
- **Its own name, folder and updates.** You can install it beside T3 Code: each keeps its own threads and settings.

[This page](./fork/CHANGES.md) lists the changes, with the reasons. When T3 Code makes the same repair itself, ours goes.

## What works today

|                                           |                                                                   |
| ----------------------------------------- | ----------------------------------------------------------------- |
| Linux (x64)                               | Command line and desktop app                                      |
| Mac with an Apple chip                    | Command line and desktop app                                      |
| Other computers, and phones               | In the browser, connected to one of the above that is switched on |
| iPhone app                                | With invited testers only                                         |
| Windows, Macs with an Intel chip, Android | No app of their own yet                                           |

Every version so far is a nightly test build. Each one is tried before it goes out, the update from earlier versions too. Still, Ship Different is young: try it beside your usual tool first.

## Security and privacy

- **Found a security problem?** Report it privately: [SECURITY.md](./SECURITY.md) says how.
- **Where does my code go?** From your computer to the agent's provider. When another device reaches it through Ship Different Connect's tunnel, what you see and type there passes through Cloudflare, which can read it. [The whole answer](./docs/user/faq.md#where-does-my-code-go).
- **What does the app report?** [The privacy page](./docs/user/telemetry.md) lists it, and says what you can turn off.
- **Is this download really yours?** GitHub signs each version we release, and nobody can change it afterwards, we cannot either. To check a file with GitHub's `gh` command: `gh release verify-asset <release tag> <file> -R rockface-dev/shipdiff`.

## Take part

[Open an issue](https://github.com/rockface-dev/shipdiff/issues) when something is wrong or missing, and read [CONTRIBUTING.md](./CONTRIBUTING.md) before you send a change. [fork/README.md](./fork/README.md) explains how this fork is built.

## License

The source code is under the [MIT License](./LICENSE). The name T3 Code and its logos belong to T3 Tools, Inc., and the license does not cover them: see [TRADEMARK.md](./TRADEMARK.md).

Ship Different is made by Rockface Tech Systems.
