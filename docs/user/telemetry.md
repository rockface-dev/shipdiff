# Product usage data and diagnostics

This page is about the builds of [github.com/rockface-dev/shipdiff](https://github.com/rockface-dev/shipdiff), an unofficial fork of T3 Code. "We" are the people who maintain that fork, not T3 Tools. This page says what the app sends us, [which other servers it asks](#other-servers-the-app-asks), [what our Ship Different Connect server records](#what-ship-different-connect-records), [what is different on an iPhone](#the-iphone-app), and [what you can ask us to do](#your-data).

**Ship Different** is our name for T3 Code, and **Ship Different Connect** for T3 Connect. Our builds from before these names still show the original ones.

Choose **Off**, **Minimal** (the default), or **Full** for telemetry. Usage events do not include prompts, responses or file contents. You can include conversation text in an [agent feedback](#agent-feedback) report that you preview and approve.

Change the level in **Settings → General → Privacy & telemetry** in the web and desktop apps. Settings lists a computer only when its level differs from this device. In the web app on a phone it is the same setting. [The iPhone app](#the-iphone-app) has no such setting: there, the level of the computer you connect to counts.

## Levels

- **Minimal** sends [individual usage events](#what-minimal-sends) with hashed IDs.
- **Full** adds [custom model names and more diagnostics](#what-full-adds), such as crash and performance reports. A custom model name [can reveal a private deployment](#what-full-can-reveal). Full takes effect as soon as you select it.
- [**Off**](#turning-telemetry-off) stops usage events, automatic error reports and agent feedback delivery. Ship Different sends no event when you turn telemetry off. It does not change [what Ship Different Connect records](#what-ship-different-connect-records) on our server.

### What Minimal sends

- **App and host:** app version, release channel, operating system, CPU architecture, WSL distribution family (such as Ubuntu or "other"), server mode, and client type.
- **Clients:** surface (web, desktop, mobile, or CLI), app version, operating system, browser name, device type, whether the web app came from our web address or from your own server, how the client connects, how a new thread gets its workspace, and the number of threads and projects. The [iPhone app](#the-iphone-app) adds the phone's model and the major version of iOS.
- **Turns:** provider, catalog model name, reasoning effort, service tier, permission and interaction mode, how the turn started (for example scheduled or by a subagent), outcome, duration, token counts, and how often it was continued, was restarted or used subagents.
- **Tools and features:** names of ShipDiff tools that agents call, how the call was made, its outcome, error code and duration, and the provider, model and modes of the agents on both sides; delegated task results; some feature names; and the outcome of ChatGPT sign-in and account transfer, with the number of ChatGPT accounts and connections, and whether the sign-in was started to come back to the computer itself or to the app you opened.
- **Links:** hashed IDs that link an install to its devices and Ship Different Connect account. See [Identifiers](#identifiers).

Each event has its own ID and timestamp. Minimal omits custom model names. No level sends repository names. A model name is sent when Ship Different's bundled catalog has it, or when the provider's own list has it and you sign in to the vendor directly: a personal Google account or Gemini API key for Antigravity, a ChatGPT or OpenAI API key account for Codex, a Claude subscription or Anthropic API key for Claude. A direct sign-in can list early-access models, and their names are then sent. Any other model appears as `custom:<driver>`, for example `custom:codex`. This covers a custom endpoint or gateway, a cloud deployment such as Bedrock, Gemini Enterprise or Agent Platform, and a sign-in that Ship Different cannot identify. Grok Build, Kiro and Muse Code have no bundled catalog, so they use the provider's own list in the same way.

### What Full adds

- Custom model names, after filtering.
- Provider sign-in type (such as a Claude plan, an API key or a custom endpoint), the number of provider instances, and the provider drivers you enabled.
- Names of settings you changed from their default, never their values. This includes the Labs features you turned on.
- How many tool calls of each kind a turn made: commands, file changes, file searches, web searches, subagents, and other tools. Never a command or a file path.
- How many times a turn used each tool from a fixed list: the built-in tools of a provider, such as Read and Grep, and Ship Different's own tools. Every other tool is counted together as "other". Full never sends the name of an MCP server or of a custom tool.
- How often agents ask to read a thread with Ship Different's own tool, counted by provider, by result, and by whether they asked this computer or a linked one. When it fails, also the error code and, if no thread was found, what kind of wrong ID it was. Never the ID or which thread.
- The version of the provider CLI, when it is a plain version number.
- Time to first output, how long the database took to open at startup, and event-loop stall signals with memory use.
- A summary of slow operations, at most once every 6 hours: how many app requests and Git operations ran, their typical and slowest times, the 10 slowest of each by name, and the size of the database file. Live updates that stay open are not counted. The names are the names of the operations in Ship Different's code. The summary has no arguments, paths, branch names or SQL.
- A count each time a provider process stops by itself during a turn, with the provider name.
- A count when the desktop window's process dies or the server did not stop cleanly, with a reason from a fixed list. Ship Different sends at most one of these an hour for each.
- The result of a server update: committed, rolled back or failed, with the two version numbers.
- Automatic error reports: the error class or failure code, up to 8 Ship Different source file names with line numbers, a fingerprint, and a repeat count. Reports about a provider run add the provider and model. Reports never include the error message or the full stack.

## Identifiers

Usage events use pseudonymous IDs.

- **Install ID.** When telemetry is enabled, each server or desktop install creates a random ID in the `anonymous-id` file in its state directory (`~/.shipdiff/userdata/anonymous-id` by default). Events carry a SHA-256 hash of it. Anyone with the raw ID and the stored events can match them.
- **Device and account IDs.** As a client connects, it can give the host hashes of a random device ID and the signed-in Ship Different Connect account ID. The web and desktop apps do this only when their telemetry is on. The iPhone app has no such setting: it gives the first, and the second when you are signed in. The host sends them on only at Minimal or Full. A host can also read its own linked account. The host sends these hashes to ingest only in a link event. Our ingest server drops them: they are neither stored nor passed on. This has been so since 22 December 2026. From 27 November to 22 December 2026 it passed them on, so a link event from those weeks can still hold a hashed device or account ID until it expires.

The install ID links usage events from one install over time. Events since 22 December 2026 hold no device or account hash, so on their own they do not link one install to another or to an account. But an older link event holds the same install ID as that install's later events. Until the old event expires, those later events can still be matched to the hash in it. Ship Different does not use your Claude, OpenAI, or other provider account to identify you.

## What Full can reveal

A custom model name can reveal a private deployment, an internal proxy, or a company name. Ship Different filters out URLs, spaces, unusual characters and common token and email patterns. When it recognizes a local model path, it keeps only the file name. Filtering cannot catch every sensitive value. Treat the name as sent.

If this is sensitive, keep Minimal or choose Off.

## How your choice applies

Your choice is saved on this device. Ship Different also writes it to each connected host that you can change and that is not locked. Settings lists a host when its level differs from this device.

- **Lowering** applies at once to those hosts. Later, a device with the lower choice also lowers a host when it connects, unless the host has a newer choice. This uses the time of each choice, so device clocks can change the result. A tie goes to the more private level.
- **Choosing Full** applies immediately to this device and to your connected computers that are below Full. If one of them is Off, Ship Different asks first, and only the computers you select change. A host that connects later keeps its level. To include it, apply Full again.
- **Raising to Minimal** asks first, and applies only to the hosts you select. Hosts you did not select keep their level. Lowering this device never raises a host that is lower, unless you select it.
- **Not changed:** read-only connections, offline hosts, hosts locked by an [environment variable or managed policy](#environment-variables-and-managed-policies), and hosts too old for the three levels. When Ship Different asks you to confirm a change, it lists each with the reason. Change a read-only host on the host itself. Old hosts ignore the saved choice, so turn them off with an environment variable. A host that keeps its level also keeps what this device told it when it connected (its hashed ID, app version and operating system, and at Full the names of its Labs toggles) until this device connects again.
- **Paused hosts:** a desktop app sends nothing until your login shell answers (see [below](#environment-variables-and-managed-policies)). Settings shows it as paused with its saved choice. Full does not raise it, and a raise to Minimal does not select it by default.
- **Failed saves:** a host that does not accept the change is listed as not changed. If this device cannot save a lower level, it uses the lower level until you reload or restart the app, and you can apply the level again to retry. If it cannot save a higher level, no host is raised.
- **Unreadable settings:** if a saved choice exists but cannot be read when Ship Different starts, Ship Different uses Off until it can. A server that is running keeps the last level it read.

## Turning telemetry off

Ship Different saves Off on this device and sends the setting to [connected computers you can change](#how-your-choice-applies). Each device or host that applies Off stops sending telemetry, drops queued events and cancels retries. Turning telemetry back on does not send the discarded events.

Requests already in progress can finish. Off does not:

- [delete data already sent](#your-data),
- stop your own [OpenTelemetry export](#export-diagnostics-to-your-own-opentelemetry-receiver) or local logs,
- stop [agent activity](#agent-activity-for-mobile-notifications), which has its own setting,
- stop the iPhone app's [crash reports](#crash-reports-and-measurements), which have their own switch,
- stop traffic that features need: requests to your providers, Ship Different Connect, and [what the app fetches from other servers](#other-servers-the-app-asks),
- change [what Ship Different Connect records](#what-ship-different-connect-records) when you use it.

## Environment variables and managed policies

These take precedence over the saved setting and lock it. In the desktop app and in a browser opened from that server, Settings then shows the locked level, cannot change it, and names what locks it. That device also sends nothing above the locked level to other computers it connects to. The lock stays on that computer: it is not saved as your choice and does not change other computers.

- **Server / CLI:** set `SHIPDIFF_TELEMETRY_TIER=off|minimal|full`, `SHIPDIFF_TELEMETRY_ENABLED=false`, or `DO_NOT_TRACK=1` before starting. Precedence: managed policy, then `DO_NOT_TRACK`, then `SHIPDIFF_TELEMETRY_ENABLED=false`, then `SHIPDIFF_TELEMETRY_TIER`, then `SHIPDIFF_TELEMETRY_ENABLED=true`, then CI detection, then the saved setting. An unknown `SHIPDIFF_TELEMETRY_TIER` value means Off. `SHIPDIFF_TELEMETRY_ENABLED=true` turns a saved Off into Minimal. CI environments (`CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, `JENKINS_URL`, and others) default to Off unless one of the two Ship Different variables is set.
- **Desktop app:** set the variables in your login shell profile (macOS and Linux) or PowerShell profile (Windows), then restart the app. The app sends no telemetry until it reads them from your own login shell: `SHELL`, or your account's login shell when `SHELL` is not set. Another shell can supply `PATH`, but it does not end the wait. If your shell fails or never answers, telemetry stays paused. Check that Settings shows the level as locked. With the WSL backend on Windows, the app passes the variables to WSL once, when it starts the backend, and does not wait for your PowerShell profile. Set them as Windows user environment variables instead.
- **Managed policy:** administrators can set `"telemetry": false` in [managed policy](./managed-policy.md#other-capabilities) for servers and desktop apps.

Builds from before the three levels ignore the saved setting. Use `SHIPDIFF_TELEMETRY_ENABLED=false` for those.

## Separate diagnostics

- **Connection traces.** Ship Different can send timings of its connection steps to whoever runs its Ship Different Connect server. Our builds are made without an address to send them to, so they send none.
- **Mobile crash reports.** The iPhone app sends us [crash reports and measurements](#crash-reports-and-measurements) until you switch them off. It sends no connection traces.

## Other servers the app asks

The app asks some servers for things it needs, also while you do nothing. These requests carry no prompts, code or files. But each server sees your IP address, as any website does. The telemetry level does not change this.

- **Sign-in code.** The desktop app and the web app load code from Clerk, our sign-in service, each time they start, also when you have no account. No setting stops this. The iPhone app has that code in it, but it also contacts Clerk at each start.
- **Updates.** Our releases are at GitHub. The desktop app asks there for a new version when it starts and about every hour. The updater it uses adds a random ID, made once for each install, to that request. It is not the [install ID](#identifiers), and we do not see it. On a machine that is on for about 22 hours a day, Ship Different's background service also asks about every hour and downloads a newer version ahead of time. It installs it only when you update. To stop the desktop app's question, start it with `SHIPDIFF_DISABLE_AUTO_UPDATE=1`. We see only how often each file was downloaded.
- **App Store, iPhone app only.** The iPhone app asks Apple whether the App Store has a newer version of it: at each start, and when you return to it after an hour or after a failed question. The request names our app and nothing about you. No setting stops this.
- **Model list and provider versions.** About every hour, the server on your computer fetches our list of model names from GitHub. It also asks for the newest version of each provider program that you have installed and turned on: at npm, at GitHub or at the provider. To stop both, turn off **Settings → Maintenance → Provider update checks**.
- **Prices.** When Ship Different works out what your usage costs, it fetches a public price list from GitHub, normally at most once a day. The switch above does not stop this.
- **Spelling.** The Linux desktop app downloads the spelling dictionaries for your system's languages from Google, whose servers hold them for Chromium. The request names the language, not what you write. No setting stops this.
- **3D view of an iPhone or iPad, only when you press 3D.** For a simulated iPhone 18 Pro, iPhone 18 Pro Max, iPhone Duo or iPad Pro 13-inch (M5), the browser or desktop app you look at fetches the shape of that device from GitHub, out of the public repository this fork is based on. For the iPad it fetches a keyboard too. Besides your IP address, GitHub sees which of these devices it is and which browser or desktop app you use, but nothing of what is on the device's screen. A browser also tells it the start of the address you have the app open at (such as `https://app.example`); the desktop app does not. Your browser keeps the file and asks again only when it no longer has it. Without the file, you see a plain body.
- **Ship Different Connect, only while you use it.** The tunnel program comes from Cloudflare's releases at GitHub. Every five minutes, your computer checks that its Ship Different Connect address answers. When the tunnel starts, or when that address is not found, it asks Cloudflare's public DNS server (1.1.1.1) about it.

What you connect or open yourself, such as a provider, a code host or a web page, is asked directly.

## Where data goes and how long we keep it

- **Current builds** send usage events to `ingest.shipdifferent.dev/v2/events` by default, a server that we run. (`SHIPDIFF_TELEMETRY_HOST` sends them to another server instead; what follows does not apply there.) The app keeps only the fields allowed for each event and level before it sends them. The ingest server keeps no copy of an event. It passes each event it accepts to PostHog (US cloud) without your IP address or your request's headers, such as the user agent, turns off PostHog's location lookup, and asks PostHog not to create or update person profiles. Near and above a daily limit for all users together, it drops events. An agent feedback report's text is passed on as you approved it. Our network provider (Cloudflare) and the ingest server see your IP address to deliver requests and to limit abuse; it is not passed on. The server's own log has one line for each request, with counts and the result. Cloudflare keeps it for up to 7 days and adds which web address on our server was asked for. The log holds no IP address, no browser name and no install ID.
- **Older builds** of this fork send to an earlier endpoint of the same server, which handles their events the same way.
- **Usage events** are kept in PostHog for 2 years after the time of the event, the retention period of our PostHog project. PostHog deletes expired events in periodic batches, so removal can take longer. PostHog's own backups of event data are kept for about two weeks, and an expired or deleted event stays in them until they expire. We keep no separate list that links installs to devices or accounts.
- **PostHog** stores the usage events for us. No build of this fork sends events to PostHog directly.
- **Ship Different Connect** records are described in the next section.

## What Ship Different Connect records

Ship Different Connect is the optional service that lets your other devices reach your computer. We run its server, called the relay. The telemetry level does not change what it records. This section names what says something about you or your computer. Entries also have technical IDs, key fingerprints and times that belong to them; these are not listed one by one.

Your prompts, answers and files do not pass through the relay. They go through a Cloudflare tunnel, and [Cloudflare can read them](./faq.md#where-does-my-code-go). Webhooks are the one exception, [described below](#webhooks).

### Request logs

For each request to the relay, a log holds:

- the time, how long it took, the web address that was asked for, the result, and what went wrong if something did,
- your account ID, and the IDs of the computer, phone, thread or webhook that the request is about,
- your computer's Ship Different Connect address, the local address and port Ship Different listens on, and its Ship Different version,
- when you connect a computer: whether you chose the tunnel and notifications,
- for each [notification](#notifications) to a phone: the IDs of the account, phone, computer and thread, and whether Apple took it,
- where the request entered Cloudflare's network: the continent. Logs from before 02:14 UTC on 25 December 2026 also hold the country and the data center; they expire by 24 January 2027.

These logs are stored at Axiom, in the United States, and expire after 28 days. Since 1 December 2026 they leave out your IP address and your browser's name (the user agent). Logs from before that day also hold both; they expire by 28 December 2026.

The relay also writes messages about its work and about errors. They can name your account ID and your computer's ID. Cloudflare adds the web address that was asked for, in which it blanks out what looks like a key. It keeps the messages of about one request in a hundred, for up to 7 days.

### Database

The relay's database is at PlanetScale, in the United States.

- **A computer you connected.** Your account ID; the computer's ID, name and public key; its Ship Different Connect address, its tunnel and the tunnel's key (encrypted); its local address and port; a hash of the key it signs in with; and your choices for it. Kept until you deregister the computer or delete your account. When you deregister it, the tunnel and its entry go at once, and the rest after about 30 days. If Cloudflare does not remove the tunnel at that moment, these entries stay until you run `shipdiff connect unlink` again or write to us.
- **A request to add a computer.** The computer's ID, name, public key, operating system, processor type and Ship Different version; the country, city and network operator the request came from; a hash of the email address it was sent to; a keyed hash of the network address; and the ID of the account that approved it. Kept until 7 days after the request or its approval expires, so for at most about three weeks.
- **Your email addresses, as hashes.** Your account ID and a hash of each verified address, to find the requests that were sent to you. Kept for about 15 minutes.
- **Agent activity, only if it is on.** For each thread: project title, thread title, model name, a link to the thread, the time of the last change, and its status with a fixed line of text, such as "Approval needed" or "The agent run failed." No messages, but a thread title can repeat words from one. Kept for about 30 minutes after the thread finishes or fails, otherwise for about 24 hours after the last change.
- **Protection against copied requests.** A fingerprint of the key your device signs with, and a one-time number. Kept for minutes.
- **A deleted account.** Its account ID, when we were told and when the deletion was done, and how many tries failed. We keep this record without an end date. Your email address is in it until the deletion is done, normally for less than an hour. We send no email about it.
- **A phone with the iPhone app, once you sign in on it.** What it holds and for how long is [described below](#what-ship-different-connect-records-about-the-phone).

A hash of an email address does not show the address, but somebody who already knows an address can check whether it matches.

PlanetScale also makes backups, and the daily one is kept for 30 days. What was deleted stays in the backups until they expire.

### Webhooks

A webhook address for a scheduled task points to the relay, which passes each request on to your computer. The logs hold its size and result, not its content or its secret.

If you turn on **Settings → Sharing & access → Hold webhooks while offline**, the relay stores a request at Cloudflare when it cannot reach your computer: its content, the rest of its web address with the webhook's own token, and its headers, which can include the sender's signature or authorization, but not cookies. It stays until your computer takes it or for about 24 hours. After that, only your computer's Ship Different Connect address stays there. Turning the setting off deletes what is stored. Cloudflare's storage can be put back to any point in the last 30 days, so it can be recovered for that long.

### Your sign-in account

Clerk runs the sign-in for us. The app contacts it [at every start](#other-servers-the-app-asks), also when you have no account. For an account, Clerk keeps your email address, your password if you set one, and the devices you are signed in on, with their IP address and rough location.

### Who can read these records

We can, and so can the AI agents that we use to run the service. What an agent reads also goes to the company whose AI model it uses, and it stays in the record of that agent's work. We keep those records on our own computers and do not delete them on a schedule. We read what the service records to find and fix faults and to answer your requests. The companies named above store them for us, under their own terms.

### What you can do about it

- **Do without Ship Different Connect.** Pair your devices with the computer itself, over your own network, Tailscale or SSH. A direct route that Ship Different found through Ship Different Connect still signs in through the relay, until you choose **Pair directly** on it ([how](./remote-access.md#reach-one-machine-several-ways)).
- **Keep agent activity off:** [Publish agent activity](#agent-activity-for-mobile-notifications).
- **Deregister a computer:** open your account menu, then **Ship Different Connect → Deregister**, or run `shipdiff connect unlink` on the computer. If the command says that the relay's record was not revoked, you are not signed in there: it only switched Ship Different Connect off on that computer. Then use the account menu, or run `shipdiff connect login` and try again.
- **Ask us** for a copy or for deletion ([below](#your-data)).

Deleting your sign-in account also deletes the relay's entries for your computers and phones, the requests you approved, and your tunnels and Ship Different Connect addresses, with the webhook requests held for them. Clerk tells the relay, through Svix, the service that delivers Clerk's messages. The relay looks for deletions every five minutes and finishes about 35 to 45 minutes after it was told; if a step fails, it tries again. It keeps a [record of the deletion](#database). Requests to add a computer that nobody approved do not name an account; they go by themselves within about two weeks. If the same computer is still linked to another account, its sign-in key and agent activity stay for that account. The request logs and the backups expire as described above. If you want a copy of your data, ask us before you delete the account: afterwards we can no longer find your account by your email address.

## The iPhone app

We give our iPhone app only to testers whom we invite, through Apple's TestFlight. It is in no app store, and we have none for Android. On an iPad it is the same app, and all of this holds there too. What this page says about Ship Different Connect and about [other servers](#other-servers-the-app-asks) holds for it too. This section says what is different.

### What Ship Different Connect records about the phone

When you sign in to Ship Different Connect in the app, the relay's [database](#database) gets an entry for the phone, also if you allow no notifications:

- your account ID, a random ID for the phone, and the phone's name as iOS gives it to apps (since iOS 16 only the kind of device, such as "iPhone"),
- the major version of iOS, the app's version and its ID at Apple, and whether it uses Apple's test or real push service,
- which notifications you chose, the ID of the computer you filter the app's thread list to, if you do, and when the entry was made and last changed,
- if you allow notifications: the address (push token) at which Apple reaches the app on this phone,
- if a live activity was started: Apple's address for that too, and its times.

An entry without such an address is deleted about 30 days after its last change. One with an address stays until Apple tells us that the address no longer works, which we learn only by sending to it. Taking back the permission in iOS does not remove the address. If you switch Live Activities on in the app, the relay's entries for the computers in it keep the phone's random ID too.

When you sign out in the app, it asks our relay to delete this phone's entry and to take the phone's random ID out of your entries for computers. It asks for the deletion at that moment, and does not tell you if that fails. The entry stays, and the phone can go on getting notifications, if the phone cannot reach our relay then or no longer holds a valid key for it, if your session ended while the app was not running (for example because you ended it on another device), or if you delete the app without signing out first. If our relay answers too late, the app does not know whether the entry is gone. To be sure, or to have it deleted, [write to us](#your-data).

### Notifications

Alerts come only if you allow notifications, and live activities only if you switch them on in the app. Both are only about computers on which [Publish agent activity](#agent-activity-for-mobile-notifications) is on. What is already under way still arrives when you switch something off.

They go through Apple. With each one, Apple gets the phone's address for it and our app's ID, and:

- for an alert: the thread title, the project title, the status, the IDs of the computer and the thread, and the link that opens the thread,
- for a live activity: the same for up to five threads, with the model names and the times of their last changes, and how many threads are at work.

They hold no messages, but a thread title can repeat words from one. If the phone is off, Apple keeps an alert for up to an hour. The titles can show on the lock screen. **Settings → Notifications → Show Previews → Never** in iOS hides the text of alerts; to keep live activities off the lock screen, switch them off in the app.

Before it goes to Apple, each one waits in a queue at Cloudflare, with this content, the phone's address, your account ID and the phone's ID. Our relay sends none that is older than 10 minutes, and what could not be sent stays there for up to an hour. The relay's database keeps the last content of a live activity for up to about 24 hours, and for about half an hour a record of each alert: the account and the phone it was for, the computer and the thread, the last characters of the address, and Apple's answer. The relay's [request log](#request-logs) holds that something was sent and the result, with those IDs, but not the titles or the whole address.

### Crash reports and measurements

The app sends these to our relay when it starts and each time you leave it. They are **on until you switch them off**: in the app, **Settings → About → Diagnostics → Send crash reports**. The telemetry level does not change this.

When you switch them off, a sending that is under way still ends. After it nothing more is sent, and the app normally drops what was waiting. But if a sending had just failed and you switch them on again soon, that can still go out. The phone deletes records older than seven days when the app next opens.

- **A crash or an error:** its type, message and reason, and where in the app's code it happened. A crash that iOS reports can also have the signal, details of the memory involved, and the IDs of the program files. A message can quote something from the app, such as a name.
- **Measurements:** how long the app took to start, how long it was open, and its memory use when iOS says that memory is low.
- **With both:** the app's version and build number, the phone's model, the version of iOS, the language, a random ID of this installation and one of this session. Not your account or your email address.

The relay passes them on to Axiom, in the United States, without your IP address. They expire there after 30 days. The relay's [request log](#request-logs) keeps their size and the result.

Apple collects crash reports of its own, and the switch does not stop those. For an app from TestFlight it shows us, for each tester, the phone's model, the version of iOS, the version of the app, how often it was opened and how often it crashed; the crash reports; your name and email address, if we invited you by email; and any feedback that you send there, with details of the phone.

### What the app tells your computers

The app has no telemetry level. It tells each computer it connects to the phone's model, the major version of iOS and the app's version, with [a hash of a random ID](#identifiers) and, when you are signed in, one of your account ID. The computer sends its usage events at its own level. To stop them, turn telemetry off [on the computer](#turning-telemetry-off).

### Requests to GitHub

The app asks GitHub for our releases when you look for an update of a computer in its settings, and it loads this page from there.

### What stays on the phone

- **Copies for use without a connection:** threads, projects, branches, pull requests and settings of your computers. **Settings → About → Client Storage** shows and clears them.
- **Drafts and messages that are not sent yet,** with their attachments.
- **In the iOS keychain:** your sign-in, the keys to your computers and to Ship Different Connect, a key that the phone signs with, the phone's random IDs, what it last registered at Ship Different Connect (with the push address), the titles of your last threads for shortcuts, and a few choices. iOS can keep these when you delete the app.
- **In the app's settings:** the random ID that crash reports carry.

We do not get the copies, the drafts or the keys. But a backup of the phone, at iCloud or on a computer, can hold what is stored here.

Dictation works on the phone with Apple's speech recognition, for which iOS may download a language from Apple. If you choose a computer for it instead, the recording goes to that computer. With the computer's own speech model it goes no further; with a cloud service that is set up there, the computer passes it on. We get neither the recording nor the text.

## Your data

Email [privacy@shipdifferent.dev](mailto:privacy@shipdifferent.dev) to ask us for a copy of your data or to delete it. Include:

- for usage events: the contents of the `anonymous-id` file from each computer that runs Ship Different,
- for Ship Different Connect, also for a phone: the email address you sign in with.

We use the first to find your usage events and the second to find your account's entries in the relay's database and logs. A copy leaves out keys, tokens and their hashes. We cannot take single entries out of the request logs, the backups or our agents' work records; the first two expire as described above. Agent feedback reports carry neither, so we may not be able to find those. The iPhone app's crash reports carry neither as well: we cannot tell which are yours, and they expire after 30 days.

Your mail reaches us through Cloudflare, which forwards it to a maintainer's mailbox at Google. It stays there until we delete it. We note each request in our work log, which is private and stored at GitHub: the date, what we did and, for usage events, the hash of your install ID. After a deletion in Ship Different Connect, the relay's database keeps your account ID and the time as the record of it.

## Agent feedback

Ask your agent to report a Ship Different bug or missing capability to us. Choose how reports are sent in **Settings → Maintenance → Agent feedback**.

- **When I ask** (default) shows you a report when you ask for one. Nothing is sent until you approve it.
- **Off** disables feedback tools and `shipdiff feedback`.
- **Automatic** also lets agents report Ship Different problems on their own. These reports can include the problem kind, tool or command name, error code, provider, and model. They exclude report and conversation text. This mode enables `shipdiff feedback` CLI reporting (up to 10 reports per hour).

A report you approve contains what the agent expected, what happened, and any workaround (up to 300 characters each), plus an outline of recent turns without their text. If you select **Include the conversation**, it also contains up to 16 KB of conversation text. A report sent without a card contains only the problem kind, the tool or command name, the error code when known, and the provider and model.

Before saving a report, Ship Different tries to remove your home folder, username, hostname, workspace paths, branch, project title, Git remotes, and secret-like strings. This is best effort, so read the preview. Reports are sent without your install ID or host details.

Ship Different keeps a copy of each report on your machine. See them with `shipdiff feedback list [--json]`. When a new report is saved, copies older than 90 days are deleted, except one that still waits for your answer. Reports leave your machine only while telemetry is Minimal or Full. When it is Off, the card says the report was not sent.

## Agent activity for mobile notifications

**Settings → Sharing & access → Publish agent activity** sends project and thread titles, model names, and turn status to the [Ship Different Connect relay](#database), from which a phone app can show [notifications and live activities](./remote-access.md#mobile-notifications). It starts switched off. You need it only for what our iPhone app shows: alerts, live activities and the widget with your agents' work. Two things can have switched it on: an older build, when you connected a computer, and the Live Activities switch in the [iPhone app](#the-iphone-app), for the computers in that app. Look at the switch on the computer. This is not telemetry, and the telemetry level does not change it.

## Export diagnostics to your own OpenTelemetry receiver

This sends traces, metrics, and logs to a receiver that you run. It is separate from Ship Different telemetry, and Off does not stop it.

Open **Settings → Maintenance → Diagnostics** (per environment), enter OTLP HTTP endpoints (for example `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to check the connection.

`SHIPDIFF_OTLP_*_URL` and the standard `OTEL_EXPORTER_OTLP_*` variables override saved settings. For auth and protobuf, use `SHIPDIFF_OTLP_HEADERS` / `SHIPDIFF_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents.

Saved endpoints are sent without headers. For a receiver that needs auth headers, set its endpoint with `SHIPDIFF_OTLP_*_URL` plus `SHIPDIFF_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.

<!-- Written by fork/apply.ts in place of upstream's page ec08180d8737d11176337ac7e3cf885da49b6930. -->
