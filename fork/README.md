# Fork of pingdotgg/t3code

Ship Different: **Give AI a folder and a job.** Use the AI you already have. Switch whenever you like.

This is a public, unofficial fork of T3 Code, with its own releases and its own T3 Connect
(Clerk sign-in, relay, hosted web) on its own domain. It is not affiliated with or endorsed by
T3 Tools, Inc. It is rebuilt on upstream's newest commit several times a day. The default branch is
`master`; there is no `main`.

**What it changes is listed in [CHANGES.md](./CHANGES.md)**, one line for each change. This page says
how it is built and kept.

**Upstream's workflows stay in the tree but must never run here.** They are left untouched because
upstream's own tests read some of them (`scripts/notify-discord-release.test.ts`,
`scripts/build-desktop-artifact.test.ts`), and because a diff against them shows what upstream
changed. Most of them expect upstream's Blacksmith runners and secrets, and some run on a schedule,
`release.yml` twice an hour. A sync can bring a new one at any time, so the repository's Actions
policy refuses every workflow file but ours, by its path, whatever starts it.

Ours are `fork-ci.yml` ("Checks and tests on GitHub", below) and `ship-relay.yml` ("Deploying the
relay on GitHub", below). None of ours is called "CI": `thread-transfer-report.yml` starts whenever a
workflow of that name finishes.

Upstream's release workflows also set build settings by upstream's names
(`T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR`, `T3CODE_TELEMETRY_CHANNEL`), which our build scripts read
as `SHIPDIFF_…`: a workflow copied from them sets ours (`fork/pipeline/ci.sh` does for the channel).

`fork/sync.sh` lists the upstream workflow and action files that changed since the previous sync, so
CI or release changes worth copying are not missed. Copy the commands they run, not the YAML.

## Checks and tests on GitHub

`.github/workflows/fork-ci.yml` runs after each push to `master`, and by hand, on GitHub's Linux
machines: upstream's fast checks of every file, its full test suites, a
check of `fork/` (lint, types, format, icons, names, the page of changes), a start of the packed server, a build of a
Linux release (the desktop app, the command line and the web app), whose finished files are read for
upstream's names ("The audit", below), and the first half of an iPhone build
(`phone-steps.sh prepare`, "The phone app"). What is built is thrown away with the machine. It says
afterwards whether a pushed commit is good; a newer push cancels a run still going, so not every
commit gets an answer, and a job is stopped after 45 minutes. It holds no secret, its token can only
read, it keeps no cache and no files, and it publishes nothing.

Started by hand with `upstream` set to the full id of one of the newest 100 commits of upstream's
`main`, it is an **early run**: each job first puts our `fork/` on that commit with `fork/sync.sh`,
as the next sync will, then runs the same parts. Its title is `Early: upstream <commit>`. It says
nothing about the published commit.

`fork/patches/fork-ci-workflow.patch` puts the file there. What it runs is `fork/pipeline/ci.sh`
(`setup <part>`, then `<part>`, in each job); change that script, not the workflow. Its one action,
`actions/checkout`, is pinned by its commit. Its machine is `ubuntu-24.04`, the free one, and no
other: no macOS, no larger one.

It does not run `fork/patches-test.sh` and `fork/pipeline/mirror-test.sh`: run the one that belongs to
what you changed. Nor does it ask whether a patch of a dependency is still used: `vp run
check:changed`, which the sync runs before its push, does.

## Deploying the relay on GitHub

`.github/workflows/ship-relay.yml` deploys the relay (`infra/relay`) from the newest commit of
`master`, with the keys GitHub keeps for the environment `ship-relay`. It starts by hand only, with
four inputs:

- `mode`: `plan` says what a deploy would do. `deploy` plans too, and goes on only if nothing would be
  deleted or replaced. `state-list` lists the records of what is deployed.
- `commit`: the full id of the newest commit of `master`. Any other is refused.
- `request`: 16 hex digits made for this start. The run's title is `relay <mode> <commit> <request>`.
- `asked`: the time of the start, as `date +%s` prints it. A run that gets its machine more than 70
  minutes later refuses: by then another deploy may have been made.

The environment must give its keys to the branch `master` alone (its deployment branches), and the
Actions policy must allow this file. Only these two are a boundary: what the steps check about the
branch, a changed copy of them on another branch would not.

The job `prepare` has no keys. It installs the relay's packages without their install scripts, packs
the tree, hands it on and runs the relay's tests. The job `deploy` takes that one archive by its
hash. Alchemy runs there in a container without rights, which reaches the hosts in
`fork/relay/hosts-deploy.txt` and our database, and nothing else, not even the machine it runs on
(that takes Docker 28 or newer; on an older one `prepare` already ends with `failed: setup`). Runs
wait for each other, and a run that is started a second time refuses. A run that is cancelled ends
Alchemy and says `failed: interrupted`; `changed` is then what was known by then: `false` before the
deploy began, `null`, which means that nobody knows, while it ran, and `true` or `false` once its end
was read.

The run's log is public, so it holds fixed words of ours only. What the run made is kept for a day:

- `relay-result`: `result.json`, with the outcome and the numbers of the plan. `node
  fork/relay/result.mjs outcomes` lists every outcome, `node fork/relay/result.mjs check <file>` reads
  one. When there is none, look at the job `deploy`. If it never ran (`prepare` failed, the run was
  cancelled, or the environment refused it), nothing was deployed. If it ran, its machine or the
  upload was lost, and a deploy may have begun.
- `relay-log`: everything the tools printed, without the keys, encrypted to
  `fork/relay/log-cert.pem`. Who has its key reads it with
  `openssl cms -decrypt -binary -inform DER -in relay-log.cms -inkey <key>`. Without the certificate
  every run refuses. To make a pair:
  `openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj "/CN=relay log" -keyout <key> -out fork/relay/log-cert.pem`.

`fork/relay/settings.txt` names every secret and variable the environment must hold. Two of the
secrets are host names, `RELAY_PG_HOST` and `STATE_STORE_HOST`: no keys, but nothing public should
name them. In `fork/relay/hosts-deploy.txt` the word `STATE_STORE_HOST` stands for Alchemy's state
store, and a run puts the real name in its place.
`APNS_PRIVATE_KEY` is the text of Apple's file with its line ends. GitHub shows the value of a
variable in the log; what should not stand there is a secret.

`fork/patches/ship-relay-workflow.patch` puts the workflow there. What it runs is
`fork/relay/steps.sh`; change that script, not the workflow. After a change run
`bash fork/relay/steps-test.sh` (some minutes, with a stand-in for Docker). It also breaks about
a hundred of the guards, one at a time, and looks whether a check notices.

## How the branch is built

`master` is never rebased. Each sync rebuilds it from scratch (`fork/sync.sh`):

1. Start from upstream's latest `main`.
2. **Overlay commit:** copy `fork/` from the previous tip. Upstream never has this directory, so
   the commit can't conflict.
3. **Patch commits:** `fork/patches.sh apply` puts each listed patch on top, one commit each.
4. **Generated commit:** `node fork/apply.ts` writes `fork/identity.json` into upstream's files, and
   `vp fmt` formats them (skipped with a warning when `vp` is not on PATH).

`fork/apply.ts` asserts every upstream string it replaces. It stages all edits in memory and writes
nothing unless every anchor matched. If one is missing, the sync fails and `fork/sync.sh` puts the
branch back on its previous tip. To fix it, update the anchor in `fork/apply.ts`, commit and run
`bash fork/sync.sh` again; `node fork/apply.ts --check --names`, on a tree with the patches applied
and not yet generated, says what would fail and writes nothing. Each run takes upstream's newest
commit, so a repair can meet a newer one than it was made for;
`UPSTREAM_REF=<full commit id> bash fork/sync.sh` stays on one. Then run `vp i` and
`vp run check:changed <upstream sha>`. The owners' sync tooling pushes.

To change fork values, edit `fork/identity.json` (or `fork/apply.ts`) on `master` and commit. Don't
hand-edit upstream files: the next sync throws those edits away.

## Code changes: patches

Values go in `fork/identity.json` and `fork/apply.ts`. A change to upstream's logic is a patch: one
commit, kept as a file in `fork/patches/` and listed, in order, in `fork/patches/.patches`. A sync
applies them before `apply.ts` runs, which so sees the patched text, and strictly: no 3-way merge
and no fuzz. A patch whose context changed upstream stops the sync with
`fork/patches.sh: patch <name> no longer applies`, and nothing is built.

A patch carries one line of context on each side of a change: every line more is a line upstream can
touch and stop a sync for nothing. The price is that so little text can fit in a wrong place, and
git then puts the change there without a word. So `export` gives a patch whose place is in doubt the
fewest lines that settle it (and says so), or refuses it after ten; and every sync checks each hunk
again, in the file as upstream and the patches before it leave it, and stops when its place is in
doubt:

- `fits in more than one place`, with the line numbers. They are counted before the patch's other
  hunks change the file. One of those could rule a place out, so this can stop a patch that is fine;
- `lands under another heading`: git writes the nearest line above a hunk that starts with a letter
  (a function, a test) behind its `@@`. When the hunk lands under another one, its own place may be
  gone, and this a look-alike. A function that only got a new signature stops the sync too. All
  imports count as one heading. Two places under the same heading are not told apart by this;
- `has an edit without a line of context`, and `renames or copies a file`: neither can be checked,
  and `export` writes neither.

Each patch commit's message has:

- a subject that says what it does;
- `Intent:` what it is for, in a sentence someone can check against a later upstream change;
- `Kind:` `temporary` (with the check that says when it can go), `fork-only`, or
  `incompatible` (upstream would not take it);
- for a `temporary` one `Upstream:` T3 Code's issues and pull requests about the same fault, or
  `none known`: `Upstream: #12, #34 (closed).` Every number here is followed until the patch goes, so
  one that is only a cause or a neighbor belongs in another line. `(closed)` or `(merged)` behind a
  number: it was so when this was written, and the patch is needed all the same;
- how to check it still works;
- the trailer `Fork-Patch: <name>.patch` (letters, digits, `.`, `_`, `-`).

A patch changes upstream's files only, never `fork/`. Commit it with the `user.name` and
`user.email` that the other patches carry.

### Writing or changing a patch

`fork/patches.sh` runs no code of upstream's: no hooks, filters or packages.

```bash
# On a clean checkout of master (or a linked worktree of a branch off it):
bash fork/patches.sh import    # branch fork-patches: upstream + fork/ + the series, one commit each
# Edit upstream files, then one commit per patch:
git add <files>
git commit -m "<what it does>" -m "Intent: ..." -m "Kind: fork-only" -m "Check: ..." \
  --trailer "Fork-Patch: <name>.patch"
git switch -                   # back to the branch you started on
# A new patch: its line in fork/changes.json (next paragraph)
bash fork/patches.sh export    # writes fork/patches and fork/CHANGES.md (uncommitted) and replays it: same trees
git add fork && git commit -m "fork/patches: <name>"
git branch -D fork-patches && git update-ref -d refs/patches/upstream-head
```

`fork/CHANGES.md` is the page people read. `export` writes it (`fork/changes.ts`) from the patches and
from `fork/changes.json`, which holds one plain sentence for each patch, under a group: what was wrong
for a person, and what happens now. A patch without a sentence, or a sentence without a patch, stops
the export before it writes anything, and it names the line to add or to take out. When only a
sentence changes, `node fork/changes.ts` writes the page. A sync (`fork/apply.ts --names`) and the
checks on GitHub stop when the page does not fit. `bash fork/changes-test.sh` tests this in a few
seconds.

It also links the numbers of `Upstream:`. A temporary patch without that line stops it in the same way.

To change an existing patch, change its commit on `fork-patches`: `git commit --amend` for the
newest, otherwise `git commit --fixup=<commit>` and
`GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash refs/patches/upstream-head`. `export` writes the
whole series again in commit order; a patch that `export` wrote and whose commit didn't change keeps
its exact bytes. Then rebuild with `bash fork/sync.sh` and run the checks, as for any `fork/`
change.

To drop a patch, also one that no longer applies, take its file away before the import:

```bash
git rm fork/patches/<name>.patch   # and its line in .patches there and in fork/changes.json, and what apply.ts does for it
node fork/changes.ts               # the page without it
git add fork/changes.json fork/CHANGES.md
git commit -am "fork/patches: drop <name>"
bash fork/patches.sh import        # do the others apply without it?
```

When a sync stopped on it, ask on the upstream commit it stopped on (step 1 below):
`import --onto <commit>`. If the others apply, nothing is left to export: `git switch -` and delete
the branch as above. If it stops, a later patch was written on top of the dropped one, or no longer
applies itself: go on from there with `import --continue --3way` (step 2 below), `export`, commit.

### When a sync stops on a patch

Upstream changed the lines the patch touches or the lines right beside them, wrote the same lines a
second time in that file (`fits in more than one place`), or the patch now lands under another
heading.

1. Read why. A sync that ran in this checkout has fetched the commit it stopped on: note
   `git rev-parse FETCH_HEAD` (otherwise `git fetch https://github.com/pingdotgg/t3code.git <commit>`).
   Take the Intent from the patch, then `git log -p <old upstream>..<commit> -- <the patch's files>`
   (the old one is the `Upstream-Commit:` trailer of the generated commit on `master`). If upstream
   only moved or reworded the code around the patch, refresh it. If upstream changed what the
   patched code means, or now does what the patch did, stop: the patch needs a decision (rework it
   or drop it).
2. Refresh it on the new upstream:

   ```bash
   bash fork/patches.sh import --onto <commit>     # stops at the patch that no longer applies
   bash fork/patches.sh import --continue --3way   # merges a moved context
   # On a conflict (exit 2, `git am` in progress): fix the files, `git add` them, then
   bash fork/patches.sh import --continue
   # A later patch may stop again: go on with --continue --3way.
   ```

   `LOOK at patch <name>` means the place git took is in doubt, and says why: read the commit it
   names. When the change is in the wrong place, note the commit, let `import` finish the whole
   series, then move the change, `git add` it, `git commit --fixup=<that commit>` and run the
   `git rebase` above. `export` then writes the patch for the place it has.

3. Read the refreshed commit: does it still do what its Intent says? No script checks how a conflict
   was resolved. Then `export` and commit, as above, and rebuild on it (`UPSTREAM_REF`).

`import` keeps upstream's attribute settings and your global and system git config out of the apply,
as the sync does; the settings in the repository's own `.git/config` still count. After a conflict
our attribute settings stay in place until `import --continue` ends. To give up instead:

```bash
git am --abort
bash fork/patches.sh import --continue   # stops at the same patch and puts the attributes back
git switch - && git branch -D fork-patches && git update-ref -d refs/patches/upstream-head
```

## What the fork changes

| Value                  | Files                                                                                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`               | Among others: the hosted default (`connectAuth.ts`), auth return list (`providerAuthReturnUrl.ts`), iOS Clerk relying party (`apps/mobile/app.config.ts`). |
| `pipeline/client.env`  | Public sign-in and relay settings, keys without the prefix (`version.sh` writes them to `.env` with it; `scripts/lib/public-config.ts` reads them).        |
| `pipeline/names.sh`    | The build's settings prefix, for the pipeline, from `identity.json`'s block `names`.                                                                       |
| `releaseRepository`    | Release lookup, downloads and links (`cliRelease.ts`, `scripts/install.*`, `desktopUpdate.logic.ts`, `DesktopStartupRecovery.ts`, web links, docs clone).  |
| `releaseBranch`        | The branch those links open, the model list is read from (`ModelManifest.ts`), and the triage agent clones when a build has no tag.                        |
| `installScriptBaseUrl` | Where `install.sh`/`install.ps1` come from ("Releases"): only `releases/download/update-feed` of `releaseRepository`.                                      |
| `telemetry.*`          | Analytics host (`AnalyticsService.ts`); the ingest address, contact and retention in the privacy page (below); Privacy Policy link (`legalLinks.ts`).      |
| `desktopAppId`         | macOS bundle ID and app user model ID (`build-desktop-artifact.ts`, `DesktopEnvironment.ts`).                                                              |
| `brand`                | Upstream's product names and ours, renamed in what the fork builds ("Names" below).                                                                        |
| `tools.*`              | The tool server agents get and its tools' prefix ("Names the system keeps"); not in `names`.                                                               |
| `mobile.*`             | The phone app's bundle IDs, and the id that names it to our relay ("The phone app"). The Apple team is blank here and comes from outside.                  |
| `relay.*`              | Relay Postgres size, replicas and Hyperdrive connection limit (`infra/relay/src/db.ts`). Upstream's own size suits all its users.                          |

The privacy page (`docs/user/telemetry.md`) is ours as a whole: `fork/privacy/telemetry.md`, in which
`apply.ts` fills in the addresses, the retention and the names the app shows from `identity.json`.
`fork/privacy/upstream-page` holds the git blob of upstream's page that somebody read last. When
upstream changes its page, a sync goes on with ours, and every build we publish stops
(`fork/pipeline/version.sh` asks `node fork/apply.ts --privacy-page-read` each time) until the change was read (`git diff <old> <new>`,
named in the message), what is true of our builds is in our page, and the new blob is in that file. A
build that somebody makes from source goes on, with one line about it.
`fork/privacy/upstream-fields` does the same for the code that lists what a usage event may carry: the
sum it had when somebody last compared our page with it. When upstream changes that code, a sync goes
on and prints one line about it, and the same question stops our builds until it was read.
`bash fork/privacy/page-test.sh` tests this in a few seconds.

The links the apps open follow `releaseRepository` and `releaseBranch` too (`applyLinks` in `apply.ts`).
The repository's README is a front page of our own (`applyFrontPage`), with the sentence on top
that upstream's `TRADEMARK.md` asks a public fork to use; nothing of upstream's page is in it. Upstream's
website, guides and terms describe upstream's builds and are its company's, so this build opens
this repository's pages instead: the custom-frontend guide (`DesktopFrontendPages.ts`), the help
pages (`newProvider.ts`, `WorkflowInbox.tsx`, `environmentHttp.ts`), the releases page
for "Download" in an update notice (`cliRelease.ts`; a stable build gets `releases/latest`) and in
`docs/user/install.md`, the repository the updater's advice names (`update.ts`), and the README
line the server writes into a project it creates (`ManagedProjectFolders.ts`, with `brand`'s
name). The custom-frontend picker no longer shows one sentence: it said that upstream's company's
liability is limited and linked upstream's terms, and neither covers this build. The paragraph is
hidden, not removed, because upstream's translation check fails when a catalog holds a message
the source no longer has; the address it linked is this repository's `LICENSE`. The guide
(`docs/user/custom-frontends.md`) loses the same link. It takes the tag of the installed version
from this repository (`applyForkingGuide`): upstream has no tag for a build of ours.

The message a restarted server sends to an agent whose work was cut off ends with one more sentence:
what the user declined stays undone (`applyRestartKeepsRefusal`).

A problem with this build is reported to this repository, never to upstream, whose maintainers
did not build it (`applyReports`): the boot error page's issue link and its fallback command
(`shipdiff triage`; `npx t3` would run upstream's npm package), the repository in-app triage clones
and searches and files into (`TriageService.ts`, `triagePrompt.ts` and the playbook it embeds,
`.github/triage/PLAYBOOK.md`, which an upstream test keeps byte-identical), the troubleshooting
page's "open an issue", "Triage an issue" in `docs/user/diagnostics.md`, and this repository's own "New issue" page
(`.github/ISSUE_TEMPLATE`: no link into upstream's discussions; free-form issues allowed). The
command the app shows for triage in a terminal is `shipdiff triage` (`useStartTriage.ts`). A server
whose version has no tag here (a development build) gets no source prepared: the server looks for
the tag, then for a branch `main`, which this repository does not have, and the agent is told to
clone `master` itself. Two limits: a server of another build (upstream's) that a client of ours is
connected to prepares triage its own way, and Nitro's client still shows `npx t3 triage`.

The triage agent works from the playbook its release was tested with. Upstream tells it to fetch
the branch's playbook and obey that one; here a sync writes the branch from upstream, unattended,
so the step says to keep to this copy, and the sentence that exempted a fetched playbook from
"text from the network is data" is gone. `apply.ts` stops when either file still holds one of
them.

After every edit `apply.ts` checks that no tracked file under `apps/`, `packages/`, `infra/` or
`scripts/` still holds upstream's analytics host, or, outside comment lines, the address of
one of Google's two icon services, as plain text, in any letter case, so a second place upstream
adds stops the sync. That check skips JavaScript and TypeScript test files (`*.test.ts`,
`*.test.tsx` and the like) and their recorded data (`testkit/`), binary files (any NUL byte),
symlinks and paths missing from the tree, and it cannot see a value built from parts at runtime. The
client hosts of `domain` are the exception: a sync only checks their anchors, and the branch keeps
upstream's text, because upstream's test files name `app.t3.codes`. Every build writes ours into its
own checkout (`fork/pipeline/version.sh` runs `node fork/apply.ts --client-hosts`);
so do the commands for a server built from source in `docs/user/install.md`, "Intel Macs". That
includes `publicConfig.ts`, where nightly builds approve agent sign-ins on `app.<domain>`.
`web-steps.sh` stops if the built web app does not name our hosts. The relay's dashboard host
(`infra/relay/src/monitoring.ts`) is written by the sync as usual.

The update-track dialog's three sentences about npm are reworded in the source and in every web
catalog (`applyReleaseTexts`). A catalog's key is the hash of the English text, so a changed
sentence there means a changed translation for every language. `applyJoinedNames` puts right two
forms of upstream's that our longer names make worse, German compounds and a Swedish genitive.

What our users read about addresses, accounts and a second computer is ours too (`applyGuides`): no
page or picture under `docs/user/` sends people to upstream's sites, repository or store apps, and one
that upstream adds stops the sync with its file and line (`checkGuideAddresses`; the few addresses
that are right there stand in `UPSTREAM_ADDRESSES_LEFT`, each with its reason);
`remote-access.md` says that accounts are by invitation and where a waiting computer is approved;
`updating.md` says to copy the data before an update and how to go back with the copy; the limit of
100 computers for each account is stated, without upstream's paid plans; no page of the first steps
promises a phone app for everyone; `home-screen-widgets.md` and "Mobile notifications" in
`remote-access.md` begin with "Not in this fork yet"; `t3 up` and `t3 connect --for` say
where to go; and the hosted app's first page says under "Sign in" what someone without an account
can do, in every catalog. `applyGuideCorrections` is one table of what upstream's guide says of
its own app that the app does not do: button names, numbers, a step that cannot work. An entry whose
sentence upstream changed stops the sync; hold the new sentence against the code, then change the
entry or drop it. What is said about a phone app (`applyNoPhoneApp`) follows the web app's flag
`MOBILE_APP_PUBLISHED`; the first sentence and the mobile section of `install.md` and the FAQ's
answer about install links do not, and are changed by hand in `apply.ts` when there is an app.
`CONTRIBUTING.md` is this fork's own page (`applyContributing`), and the form for a pull request
points to it (`applyPullRequestForm`).
`SECURITY.md` and `.github/SECURITY.md` send a report about this build to this repository's private
reporting (`applySecurityContact`), which must be switched on there. The commands in `SECURITY.md`
and in the form for a triage report are ours (`applyCommand`), and so are the product's names in
`SECURITY.md`, by the rule for the help pages.

Upstream's code compares a build with versions of its own, for example to block a remote update
under a service launcher whose rollback can damage the database. Our run numbers start at 900000,
so such a comparison goes wrong for a build of ours of the same day. A quoted upstream version that
is new in the shipped code stops our builds; those older than every release of this repository are
listed in `VERSION_LIMITS`.

[CHANGES.md](./CHANGES.md) lists the patches in plain words. `fork/patches/.patches` is their order, and
each patch says itself what it is for:
`grep -m1 '^Intent:' fork/patches/*.patch` prints every patch with its `Intent:`. The translations of
the newer patches' texts are in `fork/patch-texts.json`: the patch, the app, the text in every
language, its key, and the key of the message before it (`after`). Both keys come from the generator:
import the series, run `node node_modules/gt/bin/main.js generate` in the app, and read them in its
`en.json`. A text goes in only while its patch is listed; an entry with `gone` takes
out a message that the patch no longer uses. What to know beyond that:

- `hide-mobile-store-links.patch`: one flag, `MOBILE_APP_PUBLISHED` in `apps/web/src/branding.ts`,
  brings the phone app's places back. The translations of the patch's new sentence are
  `NO_PHONE_APP_TEXT` in `apply.ts`.
- `release-lookup-own-releases.patch`: we publish nightlies only, so Stable opens on "There is no
  Stable release of this app yet." until the first one. A release here carries no database migration
  number, so a switch between Stable and Nightly stays refused until ours do.
- `delete-names-scheduled-task.patch`: the translations of its two texts are `DELETED_TASK_TEXTS` in
  `apply.ts`. The page keeps the task list of every connected computer for it.
- `link-icons-without-google.patch`: not covered is the icon of a tool call, which the browser loads
  from the page's own site or from the address the tool's maker names (some connectors name a Google
  one). `apply.ts` changes upstream's browser test of these icons (`applyLinkIconTest`).
- `update-own-releases.patch`: the phone app gets the same rule in its own build. Nitro's, which we
  do not build, does not have it.
- `deleted-thread-message-back.patch`: the translations of its new sentence on the phone are
  `DELETED_THREAD_TEXT` in `apply.ts`.
- `connect-lan-when-asked.patch`: the local network opens with `--lan`, `SHIPDIFF_LAN=true` or the
  desktop app's "Network access"; a service set up before this keeps answering there until
  `shipdiff up --no-lan` (`shipdiff status` shows it). `applyLocalNetworkTexts` in `apply.ts`
  corrects what people read about it.
- `switch-keeps-ignored-files.patch`: not covered are a checkout that another host's own tool makes
  (GitLab's, Forgejo's) and the update of a pull request's worktree that is used again.
- `git-action-says-done.patch`: the translations of its two titles are `GIT_ACTION_DONE_TEXTS` in
  `apply.ts`.
- `worktree-question-names-files.patch`: the translations of its seven texts are
  `WORKTREE_QUESTION_TEXTS` in `apply.ts`. A folder that git ignores whole is named, but not
  `node_modules`, `.next`, `.turbo` and `__pycache__`. A folder that holds only such ones is named.
- `setup-cancel-keeps-work.patch`: a file that git ignores does not keep a folder, and neither does
  an interrupted checkout, which always looks changed.

Everything else is configured at build or run time, without changing code:

- **Clerk and relay:** `SHIPDIFF_CLERK_*` and `SHIPDIFF_RELAY_URL` at build time (from
  `fork/pipeline/client.env`), `SHIPDIFF_HOSTED_APP_URL` for a running server (see
  `docs/operations/02_connect-setup.md`).
- **Desktop update feed:** `SHIPDIFF_DESKTOP_UPDATE_REPOSITORY`, set to `releaseRepository`.
- **Relay zones:** `RELAY_API_ZONE_NAME` and `RELAY_TUNNEL_ZONE_NAME`.

The rules for agents working in this repo live in `fork/agent-rules.md`. `fork/apply.ts` inserts
them right under the title of `AGENTS.md`, which `CLAUDE.md` imports. They go near the top because
Codex stops reading instruction files at 32 KiB, and upstream's file is long.

### 3D device models

Upstream draws a simulated iPhone or iPad in 3D from models that are Apple's files, converted. Its
own note beside them (`apps/web/src/components/device/models/sources.json`) says that no license
to pass them on has been established, so no download of ours holds one. Three steps, each for
another case:

1. `no-apple-device-models.patch` deletes the files. The patch names each file by its hash and holds
   none of its bytes (`fork/patches.sh` writes a deleted `.glb` that way), so a model that upstream
   changes, moves or deletes stops the sync. Upstream's own commits, which this branch is built on,
   keep the files in their history.
2. `applyDeviceModels` in `apply.ts` writes `deviceModels.ts` anew, as a list of addresses. A model
   that upstream adds there is left out without work here; its file stays in the tree until the
   patch names it. A function that upstream adds to the file stops the sync.
3. `fork/no-device-models.ts` reads every finished web build, which the command line and the desktop
   app carry too, and stops it when a 3D model is in it, by its name or by how the file begins.

**A press on 3D** fetches the model of that one device (`fetchedModels.ts`, from
`device-models-on-press.patch`); for the iPad its Magic Keyboard too, a file of its own.

- **From where:** upstream's public repository, at the one commit in `DEVICE_MODELS` (`apply.ts`).
  The browser that shows the page asks, not the computer the simulator runs on. So it is the same on
  another computer's page, but for a plain `http://` one: that has no 3D view of an iOS device, here
  as upstream (`docs/user/devices.md`, "Remote connections").
- **The check:** the browser itself refuses a file with another sha256 (`integrity`).
- **Where it is kept:** in the browser's own cache (the desktop app has one of its own), by an
  address that never changes its content, so a kept copy counts however old it is. An update of
  the app leaves the cache alone, and only a changed `DEVICE_MODELS` asks for new files. When the
  cache is cleared, or the browser needs the room, the next press fetches again.
- **No answer, a wrong file, no internet:** the view stays upstream's plain body for a phone or a
  tablet, and the next press tries again. The browser's console has one line about it.
- **iPhone Duo:** opens flat until its file was fetched, where upstream opens it in 3D at once: a
  file is fetched only after a press. Its fold and stand controls, and the iPad's keyboard, come
  with the files.

**When upstream changes a model**, the sync stops at step 1. Refresh that patch, and in the same
change take upstream's new commit and the new sums into `DEVICE_MODELS`: the page's code may
expect the new files. For each file:

```sh
git cat-file blob <commit>:apps/web/src/components/device/models/<id>.glb | openssl dgst -sha256 -binary | base64
```

When upstream deletes the files, the commit usually still answers. If GitHub stops answering for
it, everybody has the plain body, and nothing else breaks.

### Software left out

Two things that upstream's downloads hold are in none of ours:

- **Cursor's SDK** (`@cursor/sdk` and its package for each system), which upstream's Grok Build
  provider runs on. Its license is "All rights reserved", under Cursor's terms, which give nobody
  the right to pass it on. So the provider is not offered, and the setup page of a new user leaves
  it out. Settings says why, and old threads can be read. Cursor's own agent and Grok Build are both
  in the ACP Registry, from where a person's own computer gets them, and Add provider finds them
  there.
- **The old system libraries that electron-builder puts into every AppImage**, but for libnotify:
  libindicator3 (GPL), libappindicator3, libgconf-2, libXss and libXtst. Electron's program names
  none of them. It loads libnotify for notifications, which has its entry in "License texts".

`fork/left-out.ts` says what they are, takes the libraries out of the tools electron-builder makes
the AppImage with, and holds the check: a finished web build, the unpacked command line, every
unpacked desktop app and the finished AppImage, unpacked again, are read. The build stops when one
holds the SDK (by its folder, in the list of an `app.asar`, by its path in any file, a source map
too, or by its code in a bundle), one of the other libraries anywhere in the AppImage, anything
beside libnotify in its `usr/lib`, or another build of libnotify than the one our notice names. It
also stops when there was no app or no `usr/lib` to read. `applyLeftOut` in
`apply.ts` puts the calls into upstream's build scripts, only in a build's checkout
(`--client-hosts`): when upstream moves one of these places, the build stops, with the file's name,
and no sync does. The sync has edits of its own in the two packaging scripts
(`scripts/build-desktop-artifact.ts`, `scripts/build-cli-archive.ts`: names, ids, settings), and
stops when one of those places moved.

Upstream's code of the provider and its changes to the SDK (`patches/@cursor__sdk@*.patch`) stay in
this tree as they are, and `vp i` here still installs the SDK from npm. No desktop app of
ours carries that patch file.

### License texts

Upstream's build makes one list of the software in it, with every license in full
(`scripts/lib/third-party-licenses.ts`, `third-party-licenses.config.json`): the file
`third-party-licenses.json`, which Settings shows. It covers npm packages, and leaves upstream's own
code out, which is somebody else's work here. `applyNotices` in `apply.ts` puts the entries of
`fork/licences/notices.json` into upstream's config, which then reads their texts from
`fork/licences/`: T3 Code itself, Node.js (it is inside the `t3` program), `heic-to` with libheif
and libde265 inside it, `@breezystack/lamejs`, libnotify, and the Rust crates of the three helper
programs. An entry of software that is left out is taken from the list. `fork/licences/notices.ts`
then holds the finished list to these, in the web build that every download carries. It gives the
Node.js entry the version the build ships, and writes `LICENSE` and `THIRD-PARTY-NOTICES.txt` beside
the list. The build stops when something is missing, and so does the test
`scripts/lib/fork-notices.test.ts`. The desktop build also stops when the unpacked Linux app or the
Mac app has either file missing.

The texts are whole and unchanged. Where they come from:

| File                           | From                                                                                                                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node.txt`                     | `LICENSE` of nodejs/node, tag v26.15.1; the same file is in the Node.js download                                                                                                        |
| `libheif-1.22.2.txt`           | `COPYING` of strukturag/libheif, tag v1.22.2 (holds the LGPL and the GPL)                                                                                                               |
| `libde265-1.0.16.txt`          | `COPYING` of strukturag/libde265, tag v1.0.16 (the same)                                                                                                                                |
| `libnotify-0.7.7.txt`          | our note, then `COPYING` of libnotify 0.7.7 as in Ubuntu's source package (holds the LGPL 2.1)                                                                                          |
| `heic-to-1.5.2.txt`            | our note, then `LICENSE` of the npm package (holds the LGPL), then the GPL from ftp.gnu.org/gnu/Licenses/gpl-3.0.txt                                                                    |
| `breezystack-lamejs-1.2.7.txt` | our note, then `LICENSE` of the npm package, then the LGPL and the GPL from gnu.org                                                                                                     |
| `rust-crates.txt`              | the license files in each crate on crates.io, checked against the lockfile; of a crate that offers MIT among others, the MIT one; for ten crates of other systems, their project's file |

The versions of libheif and libde265 are the ones written in the program that `heic-to` 1.5.2
carries. When the build or the test says that something is missing:

- **Node.js:** upstream raised it and its license text changed. Replace `node.txt` with `LICENSE`
  of the new version's tag, and name the tag in the table.
- **`heic-to` or `lamejs`, no LGPL or GPL text:** a new version, which our entry no longer fits.
  Read what it carries now (`grep -aoE '1\.[0-9]+\.[0-9]+' src/lib/libheif.js` in the package names
  libheif and libde265), then renew the text, the source link and the version in `notices.json`.
- **libnotify, or `fork-left-out: ... is not the libnotify our notice names`:** electron-builder
  ships another build of it. The one until now has the same bytes as the file in Ubuntu 18.04's
  package `libnotify4` 0.7.7-3ubuntu0.18.04.1. Find the package the new one comes from, then renew
  the entry, its text and `NOTICED_LIBNOTIFY` in `fork/left-out.ts`.
- **Rust crates:** a lockfile changed. Run `node fork/licences/rust-crates.ts` and read the diff.

## Upstream paths deliberately left alone

These still point at upstream. None of them install an upstream build on their own. Revisit them if
one starts to matter.

- **`npx t3`, which runs upstream's npm package,** in the source of the desktop app's and the
  server's messages about a data folder in use or an old service (`npx t3@latest`; the desktop's is
  translated), in two sentences of the triage playbook that describe how the program was started,
  and in both mobile clients' triage command. In what we build the messages name our install script
  instead (`brand/command.ts`), and the phone app our command (`fork/phone.ts`). `NPX_LEFT` in
  `apply.ts` lists them with their counts, and one more, or one in another file under `apps/` or
  `packages/`, stops our builds. Comments, tests and upstream's website (`apps/marketing`) are not
  counted; a command put together at run time (`invocation.ts`, for a server someone did start with
  npx) is not seen.
- **Windows, Intel Macs and Linux arm64:** we release builds for Linux on x64 and for Macs with an
  Apple chip, so the web app's setup steps name those and show no Windows command
  (`InstallT3Commands.tsx`), `install.sh` stops on any other computer and `install.ps1` is written
  whole to stop on Windows, both saying what to do from there (`applyInstallerStops`), and
  `install.md`, `faq.md` and the README (`applyFrontPage`) say the same. All of it changes with our first build
  for another computer; one for Windows starts again from upstream's `install.ps1`.
- **The pairing page's words** are ours in every language (`fork/pairing-texts.json`): "computer"
  for upstream's "environment" and "backend". The rest of the app keeps upstream's words, also this
  page's "The environment is saved in this browser.", which two other screens share.
- **Install commands.** The README is this fork's own (`applyFrontPage`), and the user guides no
  longer offer upstream's program (`applyInstallGuides`): not by `npx`, a package
  manager, an app store or upstream's address, in `install.md`, `cli.md`, `faq.md` and
  `updating.md`; `workflows.md` links this repository's copy of the agent skill.
- **The subscription link to upstream's other product** (`TunnelUsage.tsx`). Its account page is
  left out, and our relay's limit does not depend on a plan.
- **The pages under `docs/`:** upstream's sentences and links, except the edits named above. In the
  pages for users the names are ours ("Names in the help pages"). The operations pages are for work
  in a checkout and keep upstream's names.
- **Upstream's Arch packages** (`packaging/aur`) and its release workflows: neither runs here.
- **A development server started from a checkout** keeps upstream's names and places, `~/.t3`
  among them (the web server's signing keys in `~/.t3/frontend-keys`): the names are changed in
  what is built.
- **Expo's build service and its ids** (`app.config.ts`, `eas.json`): we don't use it. Never run `eas`
  here: it would ask for upstream's project. The phone app is built without it ("The phone app").
- **Upstream's next phone app** (`apps/mobile-nitro`): a trial that is to replace the present one
  one day. We build it when upstream ships it.
- **Internal names** (`@t3tools/*`, native module namespaces) and the
  `t3.json` schema URL.

## Names

Upstream's [TRADEMARK.md](../TRADEMARK.md) asks a fork that publishes builds to replace upstream's
product names with its own. They are written in several hundred source files and in every
translation, so the fork does not edit them in the source. `fork/brand/vite-plugin.ts` renames
them in a finished build:

1. The plugin renames each `brand[].upstream` name in `fork/identity.json` to its `ours`: in the
   program files before their names are hashed (so a renamed file never keeps an old address), and
   in the other text files of the build (the page, the web manifest) once they are written. The
   hyphenated form translators use ("T3-Code-Version") is renamed as well. Source maps and the
   third-party license texts are left as they are; in a source map, a position behind a name on
   the same source line is off by the difference in the names' lengths (the line is right).
2. Translations are stored under a hash of upstream's English text. For part of the sentences the
   app computes that hash while it runs, from the text it then holds, which step 1 renamed. So the
   plugin puts a wrapper in front of the translation library's hash module
   (`generaltranslation/id`): it puts upstream's names back before hashing. The source, the
   catalogs' keys and upstream's tests stay untouched, and a sentence upstream adds later is
   renamed without work here.

A chat that shows a link to the web app finds a description, our name, our picture and our icon in
the page's head: `fork/brand/link-preview.ts` writes them in the build, and the picture beside the
page. Our line and the sentences under it stand there once. The repository's front page, the desktop
app's descriptions and the install script take them from there.

The words the web app's settings search looks in name T3 Connect in small letters, exactly like the
command. Nobody sees them, so our command and our name both stand there (`searchWords` in
`fork/brand/command.ts`), in the web build only.

The build fails when putting the names back does not give a program file exactly as it was (one of
our names already occurs in upstream's text, or two names overlap), when an upstream name is left
in a program file (the wrapper holds its names backwards, so it has none), when the wrapper is
missing from a build that needs it, or when a file is renamed after its name was hashed.

Each build that uses the plugin passes `keep`: exact texts that hold an upstream name as the name of
a real thing outside the build (upstream's GitHub App, a label another program compares). They stay,
and the build fails when one is no longer in its output, so an upstream change is noticed. The web
app's options are in `fork/brand/web.ts`. A worker is bundled apart from the page, so its bundle
gets the plugin too (`forkBrandWebWorker`). The desktop program is built as several jobs into one
folder; `fork/brand/desktop.ts` wraps the job list so that every job gets the plugin. It keeps one
text, the name of upstream's company, which is not ours to rename (it is in the picker's hidden
sentence). The web build keeps upstream's other product in both forms translators write ("T3 Chat",
"T3-Chat"), the global a workflow file reads (`= T3;` in the starter file, which the server runs as
it was saved) and an older error text the client still matches. A name with a space is also renamed
where an address holds it encoded ("name=T3%20Code").

The plugin gets into the three builds without a change to upstream's settings on the branch. In a
build's checkout, `node fork/apply.ts --client-hosts` moves upstream's `vite.config.ts` of the web
app, the desktop app and the server to `vite.config.upstream.ts` beside it, and writes a short one
that calls `forkWebSettings`, `forkDesktopSettings` or `forkServerSettings` (`fork/brand/`) on it.
The sync itself edits a few settings there (the program's file name and the telemetry channel in the
server's, the update repository in the web app's) and stops when one moved. Any other change stops
no sync, and one our functions do not know stops the next build, with a sentence that says what
changed. The price: the tests, and a server packed from the branch, have upstream's names.
`version.sh` stops a build whose checkout was prepared only halfway, and the command does not run on
one twice: throw such a checkout away and build in a fresh one.

**A desktop app built by hand** (`vp run dist:desktop:linux`, `vp run dist:desktop:dmg`: upstream's
`docs/operations/00_development.md`) gets none of this by itself. It has upstream's names and hosts
and lacks the license files. The Linux build stops over those at its end (`missing ../LICENSE`); so
does the Mac build. Run `node fork/apply.ts --client-hosts` before it, in a checkout made for that
one build: what it writes must never be committed. That gives names, hosts and the license
files; sign-in and updates come with `fork/pipeline/version.sh`.

The server is packed three times from one configuration: the output the desktop app carries, the
embedded command line, and the one-file starter of the command-line download. All three get the
plugin (`fork/brand/server.ts`), so the command's help, the pages the server serves, the text it
gives agents and the author name of commits it makes carry our names. It keeps what something
outside the build reads: the workflow global (`T3: {` where the server defines it and `T3.workflow`
in its messages; saved workflow files read it), and the title of Claude's compaction copies (read
back from what any build wrote earlier). `keepIfThere` lists texts that are kept when a build has
them and not required: names from packages a build may or may not bundle. The label a linked
computer gives its session begins with our name; one that begins with upstream's is still read, by
the server and in "Sharing & access".

To Codex's service the server gives our own name (`CODEX_CLIENT_NAME`), as OpenAI's docs ask of an
integration. The service can list other models for another client. If a model is missing one day,
compare the lists under our name and under upstream's.

A name marked `alone` ("T3", as in "T3 threads") is renamed only where it stands as a word of its
own (after an escape too, as in `"Created\nT3 threads"`), so `T3CODE_HOME` and `isT3` stay. Putting
the names back uses the same rule. A program file in which such a name still begins a sentence after
the rename fails the build. All this runs only on code that is not yet minified: minified code makes
two-character identifiers of its own, so in finished program files (and in a worker's bundle that
another build made) a name that stands alone is neither searched for nor counted as left.

A name may hold only letters, digits, spaces and hyphens, and ours may not contain one of
upstream's. A development server (`vp dev`) and the tests are not renamed.

### What the build is called

`names` in `fork/identity.json` states what a build of this branch is called where a program or a
script meets it, not a reader: the stem of the command-line download (`cliArchive`) and of the
desktop downloads (`desktopArtifact`), the Linux program (`appImageExecutable`) and its window
class (`wmClass`), the service (`serviceUnit`), the command, the home folder, the policy folder,
the prefix of the settings, and the two names the brand table gives the product and the service
(`productLabel`, `connectLabel`). A tool that handles a build without reading its source takes
them from there.

`fork/apply.ts` writes several of them into upstream's files. `fork/apply.ts --names`, as
`fork/sync.sh` runs it, holds each to the tree at every sync, after the patches and its own edits
(without `--names` only the block itself is checked, so the edits can be run again on a tree that
holds just the edited files): the one line of code that defines a name must say what the block says,
as the build reads it (the download's stem and the command are defined twice, where a release is
built and where an installed program asks for it, and both must), the command must be the only one
the server's package declares, and the two labels must be the brand table's. So a rename, upstream's
or ours, that leaves the block behind stops the sync, and so does a change to the line itself: then
read the change before deciding what the name now is. To change a name, change what defines it (its
lines in `fork/brand/sites.ts`, an edit in `fork/apply.ts`, or a patch) and the block in one commit.

### Names in the help pages

The app's help links open the pages in `docs/user` on this repository's branch, so they say what the
app says. Upstream changes them daily, so no patch holds them: every sync writes the names again, on
the pages and the one skill listed in `USER_PAGES` (`fork/apply.ts`), and on the first half of
`docs/README.md`, the list of all pages (its second half is for work on the code).

- What a reader types or looks for (the command, the settings, the home, the service, the tools, the
  downloads) follows the names in `fork/identity.json`.
- The product's names in the sentences follow the build's own rule (`renameText`), so a sentence
  upstream adds needs no work. `fork/brand/pages.ts` lists the few phrases that mean upstream's
  product or company, and the object `T3` that a workflow's script gets.
- A sentence that names the product beside words such as "official", "upstream" or "trademark" may
  mean either. The rule does not guess: the sentence stays as it is and is a new place ("Places
  upstream adds" below). Read it, then add the phrase to `UPSTREAMS` (stays) or to `OURS` (renamed)
  in that file.
- A heading that changed has a new address. The pages' links to it, and the app's "More info" links
  to the troubleshooting page, change with it.

A page that is new upstream keeps upstream's names, and is a new place too: add it to `USER_PAGES`.

### The relay's own texts

The relay (`infra/relay`) is deployed from this branch's source, so no build renames it and the names
audit does not read it. `applyRelayNames` in `fork/apply.ts` writes our name into the title of its page
`/docs` and into the title it sends with a phone's lock-screen card. Its OpenAPI document
(`/openapi.json`, which `/docs` shows) is made from `packages/contracts/src/relay.ts`. The apps are built
from that file too, so its text stays upstream's, and `fork/brand/relay.ts` changes the finished
document as the relay gives it out: the names of `brand`, in every title, summary and description. The entries for linking a
T3 Chat account are left out of the document, because this relay does not offer that; their paths
answer as before. What apps and computers compare stays: paths, `t3_relay`, `t3-web`, `t3-mobile`,
headers and token types.

Any other text with an upstream name in `infra/relay/src` is a new place (`checkRelayNames`). So is one
in the contract with a name or an address that is not renamed there. `RELAY_NAMES_LEFT` lists what
stays and why: the alarms and data sets, which no page or app shows, and the mail that is never sent.

### Places upstream adds

Upstream writes a new place that names its program a few times a day: one more of a text in
`fork/brand/sites.ts`, a sentence with the command in a form the rule does not know, a path to the
program, a tool, a download, `npx t3`, a text of the relay, a limit on a version, the name cut in
two by an element (`<strong>T3</strong> Code`), a picture, a page or a sentence in the help pages.
The branch may hold such a place for a while, a release may not. So a sync goes on and lists them
(`new place(s) name upstream's program`), and every build we publish stops until each is decided:
`fork/pipeline/version.sh` asks `node fork/apply.ts --new-places`, which can be run on any finished
checkout and writes nothing. The names audit then reads what was built.

What stops the sync is the opposite: a text that `apply.ts` or the build has to change and that is
gone, or there less often, since then nobody knows whether what replaced it still gets our name.

### Names the system keeps

The renaming step above changes sentences. A name the system keeps (a bus name, a helper program's
file, a folder) is a value: it is compared letter by letter, often with a second place that no
bundler reads. Who reads it decides whether it becomes ours. What makes our app act on the official
app's things had to change first, so that both can run on one computer.

Such a name is changed where it is defined, in one of two ways (settings, whose prefix says what
they are, by a rule of their own):

1. **In code that is bundled:** a line in `fork/brand/sites.ts`: the source file, the exact text
   that carries the name with its role, what it becomes, and how often it stands there. The plugin
   applies the lines as it reads the module, before anything else sees it. The source keeps
   upstream's text, so upstream's tests of it still say what they said. The build stops when a text
   is not there as often as its line says (`"some"`: at least once). A sync (`fork/apply.ts
   --names`) stops when it is gone or there less often, so upstream cannot move one of these names
   unseen. A second place that knows our program, its service or our folders in git's store by
   upstream's name (`programNamesLeft`), or that makes or asks for the command line's archive by
   upstream's (`downloadNamesLeft`), stops our builds ("Places upstream adds"). The archive's name
   is known by its shape: `t3-` and a version, a platform with an architecture, or any value with an
   archive's ending, also in shell text inside a string, where no other rule here reads it. A
   sentence that would still tell a person to type upstream's command stops our builds too
   (`commandLeft` in `fork/brand/command.ts`), looked for in every module, catalog and page as a
   build writes it, with a looser pattern than the rule that renames. A script the server embeds as
   text is no module; `forkServerSettings` (`fork/brand/server.ts`) passes it through the same
   table, and stops the build when such a script of the table is not among those embedded.
2. **In a file no bundler reads** (the GNOME extension, the native helpers, the packager, the
   install scripts): an edit in `fork/apply.ts`, as for every other generated change. Where such a
   file and the bundled code must agree on a name, both take it from `names` in
   `fork/identity.json` or stand beside each other's mention in a comment.

A name of ours that a line writes and that holds a name of the brand table's ("ShipDiff" in
`dev.shipdifferent.ShipDiff`) is in the text before the renaming step runs; the check that puts the
names back leaves exactly those words alone.

`node --test fork/brand/sites-test.ts` tests the table and the plugin's use of it.

- **The helpers.** The GNOME extension is `snap-shot@shipdifferent.dev` and serves
  `org.gnome.Shell.Extensions.ShipDiffSnapShot`, only to an app that owns
  `<window class>.SnapShot` on the session bus; the KDE and Hyprland helpers, the Niri connection,
  the browser-import helper, the resource monitor and Apple's speech helper have names of ours, on
  the bus and as files. A checkout still runs cargo's own output, under the crates' names; only
  the packages' copies are renamed.
- **The home, the profile and other folders.** The home is `~/.shipdiff`, on another computer
  reached over SSH too; the desktop app's profile is `shipdiff` in the system's folder for settings;
  caches, sockets, the Windows pipes, temporary folders and marker files begin with `shipdiff`. A
  new install reads no folder of upstream's: every older place the app would have looked in (the
  profiles of the app's first version, their saved page settings) is out of the build
  (`fork/brand/sites.ts`). The app's own headless browser lies in
  `tools/shipdiff-chrome-headless-shell`, so the AppArmor profile of one app does not hold for the
  other's. One spelling of upstream's stays beside ours: agents keep a single list of sessions for
  every app on the computer, and a session in the official app's worktrees is still recognized as an
  app's own by its path. One folder keeps upstream's name alone, `t3code-provider-updates` in the
  system's temporary folder: it holds the locks by which every app on the computer updates one
  `codex` or `claude` at a time. An automatic update also waits for the other app's agents.
- **The settings.** `T3CODE_…` is `SHIPDIFF_…`, and so are the `T3_…` settings one process of the
  program gives another, by the list in `fork/brand/settings.ts`. Here the spelling does say the
  use, so the plugin renames them wherever they stand in a built file, texts and scripts it
  writes included; a new setting of upstream's needs no work. `fork/apply.ts` does the same to
  what no build reads: the install scripts, the Windows installer, the checks that start a built
  program, and the settings a build is given from outside (`names.settingPrefix`). A setting one
  build step only passes to the next keeps upstream's name, as do the tests and a development
  server. **A project's own scripts and layout hook get both names** for each value
  (`T3CODE_PROJECT_ROOT` and `SHIPDIFF_PROJECT_ROOT`, `T3_WORKTREE_ROOT` and
  `SHIPDIFF_WORKTREE_ROOT`, and so on): projects are written for upstream's. What an earlier
  session left in the environment is cleared in both spellings, before a terminal and before a Pi
  session: ours may have been started from a session of the official app.
- **What the system calls the app.** The app id is `dev.shipdifferent.app` (`desktopAppId`); the
  Linux program is `shipdiff`, and menu entries and icons are named `shipdiff` or after the window
  class; the packages name us as publisher and this repository as home page. The background service
  is `shipdiff.service` (`dev.shipdifferent.app.service` on macOS), agents run in
  `app-shipdiff.slice`, the managed policy is read from `/etc/shipdiff/policy.json` and the places
  like it on macOS and Windows, and a terminal says `TERM_PROGRAM=shipdiff`. The files that let
  upstream's phone apps open links of a web address are emptied in every copy of the web app
  (`fork/brand/web.ts`); our web address names no app yet, so its links do not open the phone app
  ("The phone app").
- **The port** is 4773 where upstream's is 3773, so that both apps can run on one computer.
- **What git keeps in a person's repository.** Branches are `shipdiff/…` (the default of the
  setting for a branch's prefix, too), private refs `refs/shipdiff/…`, and the app's own commits
  come from `noreply@shipdifferent.dev`. Both apps may work in one repository: a branch of the
  official app's is still known as one an app made, and its private checkpoints stay out of the
  branch list and of the check for commits that would be lost. The branch a
  worktree was cut from keeps upstream's names in the branch's settings (`t3-merge-base`,
  `t3-merge-base-ref`), so a pull request goes there whichever app opens it. What an app notes about
  its own work in a worktree, or tidies up by, is each app's own (`shipdiff-forget`,
  `shipdiff-submodules-pending`, `shipdiff-pull-request`). What a hand-off carries to another computer
  (`refs/t3code/handoff/…`, `t3code/moved/…`) is compared there and stays.
- **The link scheme** is `shipdiff://` (`shipdiff-dev://` for a development build). It is the
  address of the desktop app's own window too, `shipdiff://app`, so **the sign-in service must list
  it** among its allowed origins and return addresses (`docs/operations/02_connect-setup.md`) before
  such a build can sign in. The account window's page is at `#/shipdiff-connect`. A link made by a
  computer on upstream's build is still read.
- **The tools agents get.** The server is `ship-different` and its tools `shipdiff_…`
  (`mcp__ship-different__shipdiff_thread_read`). The tools' names follow a rule like the settings':
  the plugin reads which words are tools from upstream's own table (`fork/brand/tools.ts`), so a new
  tool needs no work; a tool the server registers and that table does not define stops our builds
  ("Places upstream adds"). The server is not called `shipdiff`, because agents write a server's
  name before a tool's in many ways and the app reads them loosely: `shipdiff_thread_read` would
  pass for a tool `thread_read`. A thread that came from the official app keeps its names, so what
  reads a name knows both apps'. **A linked computer may run upstream's build:** a call to it names
  the tool as that build does, and our server answers a call under either name, but lists only its
  own. The caller compares the text of two refusals, to call an older computer again without what it
  does not know: one names the tool whose argument was refused, the other the tool that prepares an
  upload. Ours knows both spellings of them (`PeerForwarding`, `ThreadHandoff`) and gives a caller
  by upstream's name upstream's spelling (`McpHttpServer`). No other text of a linked computer is
  changed: it may quote a thread's id or a branch that only looks like a tool's name. A tool that
  Codex may use for good is saved with upstream's name for the server, because upstream's phone app
  reads that setting. The tags round the instructions (`<t3_code_instructions>`) stay: both apps
  look for them in the sessions agents keep on the computer. To the services of git hosts the app's
  `User-Agent` is `shipdiff`. What the app calls itself to an agent's program
  (`CLAUDE_CODE_ENTRYPOINT`, the client names) stays too, until tried with a real turn; Codex's and
  Copilot's client names are ours.
- **The command** is `shipdiff`: the program's file, the launchers the installers, the app and WSL
  write, the check that finds them on PATH, `--version` and the name in a process list. Where it is
  a value there is a line in `fork/brand/sites.ts`; `fork/apply.ts` changes the install scripts and
  the packaging. In a sentence ("run `t3 up`") it goes by a rule (`fork/brand/command.ts`), because
  `t3` is also a variable, a folder and part of longer names: only what stands round the word tells.
  The rule holds in every language, for the translated sentences and for the English ones the app
  looks them up by, and a test reads the web and the desktop app's catalogs: no command left in
  any language, every English sentence found again. The file a project carries, `t3.json`, keeps its
  name. What reads npm's package `t3` stays too: we publish none, and where a text said
  `npx t3@latest` it gives our install script. Another app's instructions add our tool server as
  `ship-different`.
- **The downloads** are `shipdiff-<version>-linux-x64.tar.gz` and `Ship-Different-…`
  (`names.cliArchive`, `names.desktopArtifact`). An installed program asks for its own name only,
  so a program from before the rename finds none of these, nor these one of that kind.

### The audit

The renaming step changes the product's name where a person reads it. Other forms of upstream's name
still stand in what is built: storage keys, headers, package names, links to upstream's site, what
both apps read. `fork/brand/audit.ts` reads the finished things themselves and holds every such
place against a written table, `fork/brand/audit-table.ts`:

```bash
node fork/brand/audit.ts [--report <file>] desktop=<unpacked AppImage> cli=<unpacked archive> web=<folder>
# or, alone: phone=<the prepared app> ("The phone app")
```

The forms it looks for: `t3code`, `t3-code`, `t3_code`, `T3Code` and "T3 Code" in any letter case
(also written as UTF-16); `t3tools`, "T3 Tools", `t3chat`, "T3 Chat" (upstream's organization and
its other product); `T3SnapShot`, the screen capture's name on the session bus; the domains
`t3.codes` and `t3.chat`; and, exactly as written, `T3_` where a word begins, `.t3`, and the command
line's archive (`t3-` and a version or a platform), which no line of the table expects. In file,
folder and link names a bare `t3` counts as well.

It also looks for one thing that is no name: a component of the app that the build tool took for an
element of the page (``jsx(`loadedDialog`, …)``), because its name began with a small letter. The
page is then empty there, without an error; no line of the table can expect it. The cure is a
capital letter in upstream's source, as a patch.

What it reads: every file as its bytes; the desktop package's app archive (`app.asar`), file by
file, and it stops when the archive is cut short or a file the archive lists as unpacked is not
whole beside it, behind no link; where a link points, without following it; the one-file
command-line program as it is, because its embedded files are stored in it as plain text; a
version 3 source map field by field, each field's name with its value. A line of the table names
the artifacts and files it is for and the text it expects around the place, and says who reads the
name (a person or the system, another build, a service, the program alone, somebody else whose
thing it is, a file other people's projects carry, the official app beside ours) and what that
gives once names change. The first line that fits takes the place, so a narrow line stands before
a wide one. A line's decision is "stays, for now", or "beside ours" where names have changed
and upstream's is kept with ours on purpose.

A place no line expects fails the run (exit 1), and so does a line that nothing matches any
more, once every artifact it names was read; a run on fewer artifacts says how many lines it did
not judge. The run prints up to eight distinct places of each file (of each field, in a source
map) with their surroundings.
`--report` writes, for each line and artifact, how many places it took, in how many files, and
the spellings; and every unexpected place. Exit 2 is a wrong call, 3 a file that cannot be read or
a report that cannot be written (it replaces an earlier report, never anything that is not a file).

Three kinds of file are held differently, and the table says so:

- **Source maps** (the web app ships them). Every field has one reader, a browser's developer tools,
  so three lines at the top of the table, one for each field, take the product's forms in the list
  of names and the source as written, and every source path with a `t3` in it. Nothing in a map
  runs: what reaches the page is in the built file beside it, which is held line by line. No other
  line is for a map's field, so a name in any other field of a map, or in a field's own name, fails
  the run. A file is read this way only when it is a version 3 map whose three lists are lists of
  text and reading it as JSON loses no name (a field given twice); any other file that ends in
  `.map` is one text, held like every other file.
- **V8's compiled copies of the server's chunks** (the desktop package). The cache ships with a
  list of which chunk each of its files was compiled from, and the audit holds that list to
  what the program itself accepts in it. A place in such a file that no line names is expected
  only when a line expected the same name, from the form to the end of the word, in that chunk.
  This takes the list at its word and compares one word: it does not prove that a cache file's
  bytes were compiled from that chunk. The program reads a cache file only when V8 finds it
  matches the chunk, so nothing reads the text of one that does not.
- **One family by prefix**: this repository's packages (`@t3tools/…`). A new member is taken
  without a new line, because the prefix decides what becomes of it. A member something else
  reads gets its own line before the family's.

What it does not see:

- a name put together while the program runs, and a name written with escapes (`t3\x2dcode`);
- compressed or packed content: Chromium's `.pak` files, the compressed fonts (`.zst`, WOFF2),
  and what is inside pictures, models and other programs' binaries beyond their plain text;
- the two short forms in a binary file outside readable text (sixteen printable characters in a
  row, or a whole string of five or more between two zero bytes or the file's ends), because three
  bytes also turn up by chance; a file counts as binary when a zero byte stands in its first
  8,000;
- `T3_` inside a longer word (`DXT3_`), and the bare `t3` in text: names that only begin with it
  (`t3-web`, `t3-thread`, the `t3-…` style classes and older theme ids) are renamed only where
  `fork/brand/sites.ts` has a line for them; nothing finds a new one. The command in a sentence is
  found before the build instead: every sync looks for it in the source (`commandLeft`).

A line whose text names minified code names no variable the minifier chose, so it held on two
builds of the same code. It still follows how the code is written and laid out: when upstream
moves the code around a place, or the bundler writes it differently, the run names the place
and the line is brought up to date.

## The phone app

`apps/mobile` is the phone app upstream ships, and the one we build, for iPhone. Nothing of it is in
our releases yet. A build is made in a checkout that is thrown away:

```bash
# Linux or macOS: the native project and the app's code, read for upstream's names
fork/pipeline/phone-steps.sh prepare [version]
# then, on macOS with Xcode: fork-out/phone/app.xcarchive, not signed
SHIPDIFF_APPLE_TEAM_ID=<team> fork/pipeline/phone-steps.sh archive
```

`prepare` installs what it needs and stops where every build of ours stops (`version.sh`); a version
that is no nightly also needs `SHIPDIFF_IOS_BUILD_NUMBER`. Expo's paid build service has no part in
it, and the machine needs no secret. Signing and the upload to Apple are a step of their own,
elsewhere, with `xcodebuild -exportArchive`.

- **`fork/phone.ts` makes the checkout ours**, after `fork/apply.ts --client-hosts`: ids, link
  schemes, links, the texts iOS shows. It is not part of the generated commit. A line upstream moved
  stops the build of the phone app and nothing else; `node fork/phone.ts --check` says so without a
  build, and changes nothing; a sync that rebuilds the branch prints the same as notes. It also says
  when upstream changed the protocol number: a phone with the old one can then reach no updated
  computer, so a new phone build goes out before the release. After it is out, raise the number in
  `fork/phone.ts`.
- **Names** go through `fork/brand/phone.ts`. Metro bundles this app, not Vite, so the rules of
  "Names" run as a Babel plugin, when every other plugin is done with a module: the translation
  library has then hashed each sentence as upstream wrote it, which is the key its translation is
  found by. What it hashes while the app runs goes through the same wrapper as in the web app.
- **No updates over the air.** Upstream's come from its project at Expo. Ours are off, and the address
  is not in the app: a new version is a new build.
- **The Apple team comes from outside**, as `SHIPDIFF_APPLE_TEAM_ID`; `mobile.appleTeamId` is blank.
- **A link to a thread opens the browser**, whatever the team is: `fork/brand/web.ts` empties the
  files that name the phone apps whose links the web app shares.
- **One set of settings.** The last thing `prepare` writes, once every check has passed, is
  `fork-out/phone/settings.env`: the version, the build number, the sign-in and the relay, and whatever
  else the app's settings were made from. `archive` refuses to start without it, or when the
  environment says something else, and in the end holds the settings inside the archive to the prepared
  ones (`fork/phone-settings.ts`). Only then is it called `app.xcarchive`. Neither step runs with an
  `EXPO_PUBLIC_*` variable from outside: Expo builds those into the app by itself.
- **`archive` leaves a source map** beside the archive (`main.jsbundle.map`), never in it. With the one of
  that very build, the positions in a crash report become file names.
- **A server is offered an update** only when it installs our releases, as in the web app
  (`update-own-releases.patch`).
- **Crash reports and notifications** go through our relay. `mobile.projectId` is a random id of ours
  in the place of Expo's: the relay takes no report without one.
- `prepare` stops before it bundles when a sentence the phone asks its owner's leave with has the Xcode
  project's name in it, or when the one for Face ID is missing.
- The audit reads the prepared app as `phone=<folder>`, against `fork/brand/audit-table-phone.ts`.

## Icons

Upstream's [TRADEMARK.md](../TRADEMARK.md) asks a fork to replace the wordmark, logos and icons as
well. Ours are two drawings, both our own work, and our line in letters:

- `fork/brand/icons/mark.svg`, the mark: a ship whose left sail is made of pixels, with one more pixel beside it.
  One path, one color. `MARK_BOX` in `fork/brand/icons.ts` says what the drawing covers of its 128 units.
- `fork/brand/icons/wordmark.svg`, the name in drawn letters.
- `fork/brand/icons/tagline.svg`, our line as the outlines of a free font, so that it looks the same wherever
  the pictures are made.

Where the two stand together they are our logo, in these colors: on dark a yellow ship and a white name; on
light both in ink, the ship in a yellow square. `LogoShip.tsx` (one in the web app, one on the phone, both in the
patch `web-brand-wordmark`), `applyIcons` in `apply.ts` and `logo` in `render-icons.ts` do it. The mark alone, as in a
list, keeps the color of the text around it.

Larger pictures show one thing: the ship, as wide as the name, yellow on black, ink on yellow or ink on
white, never yellow on white. They are the picture of a shared link, the phone's first picture, and
Wrapped (`wrapped-only-the-ship.patch`). Upstream's welcome on the phone is twenty layers that move over each
other; ours is one layer, and the other nineteen are see-through (`WELCOME_EMPTY` in `fork/brand/icons.ts`).

`fork/brand/render-icons.ts` makes every size and format from them into `fork/brand/icons/files`,
which is committed: a sync runs before anything is installed, so it can only copy. Three builds
wear three colors: a release is ink on yellow, a nightly yellow on ink, a development build white
on orange. The web app on a phone has icons without round corners (`square-180`, and `maskable-192` and `-512`, which
upstream has none of: `ADDED` in `fork/brand/icons.ts`); a computer that installs it shows the ones with, so the manifest no longer lists the iPhone's. Android draws one ink foreground over every build, so its nightly stands before a yellow
moon. After changing a drawing or a color, in an installed checkout (upstream's `sharp` draws):

```bash
node fork/brand/render-icons.ts           # writes fork/brand/icons/files
node fork/brand/render-icons.ts --check   # says whether the files are what the drawings give
```

Two files it cannot make: `nightly/Assets.car` and `prod/Assets.car`, the Mac's icon catalogs, which
macOS 26 and newer show instead of the `.icns`. Only Xcode 26 or newer makes them, from the Icon Composer
project of the same build, which is two of the files here. `Assets.car.sha256` beside a catalog says what it was
made from; when a drawing or a color changes, `render-icons.ts` removes both, and a sync then stops until they are made
again. On a Mac, in this checkout, after `render-icons.ts` (and `prod` likewise):

```sh
v=nightly files="$PWD/fork/brand/icons/files" out="$(mktemp -d)"
mkdir -p "$out/app-icon.icon/Assets" "$out/made" && cp "$files/$v/icon.json" "$out/app-icon.icon/" &&
  cp "$files/$v/composer-mark.svg" "$out/app-icon.icon/Assets/text.svg" &&
  xcrun actool "$out/app-icon.icon" --compile "$out/made" --app-icon app-icon --output-partial-info-plist /dev/null \
    --target-device mac --platform macosx --minimum-deployment-target 26.0 && cp "$out/made/Assets.car" "$files/$v/" &&
  (cd "$files/$v" && shasum -a 256 Assets.car composer-mark.svg icon.json > Assets.car.sha256)
```

A changed drawing of the name also goes into the patch `web-brand-wordmark`, which holds it a second
time, because the web app draws it inline; a sync stops when the two differ. The web app draws the
mark through upstream's constant, which `apply.ts` rewrites.

`fork/apply.ts` copies the pictures over upstream's by the list `REPLACED` in `fork/brand/icons.ts`
and edits the few places in the mobile apps that hold the wordmark's shape, its word "Code" or the
color behind the Android mark. In `install.sh` one line with our name takes the place of the
letters in blocks. The file names stay upstream's ("t3-black-web-..."), because its
scripts look for them; no person sees them. A sync stops, with the file's name, when:

- upstream removed or moved a picture we replace, or made it another size;
- a file still draws upstream's letters after the edits. They are looked for by their path and by the
  blocks the install scripts print, so a logo drawn another way is not seen, nor is one inside a
  photograph or a screenshot;
- a file loads a picture from upstream's own site. A link in `docs/` or a Markdown file is none, nor
  is the relay's account e-mail, which we never send.

A picture, or a film, that is neither in `REPLACED` nor in `KEPT` (the pictures that stay, each with
its reason) is a new place ("Places upstream adds") and stops our builds only, in `docs/` and
`.github/` too: replace it, take it off its page, or say why it stays. A page that shows one of the
four screenshots of upstream's app (`NOT_SHOWN`) again stops the sync: `applyScreenshots` in
`fork/apply.ts` takes them off the help, where a sentence stands in for each. Three of the files say
upstream's name; a sync cannot delete a file, so each becomes an empty picture (`REPLACED`). A picture from elsewhere that a page shows (README, `docs/`, `.github/`) is a new place too. The folders of other companies' logos may grow, but not by a file whose name says `t3`,
`t3code` or `pingdotgg`.

`fork/brand/icons-test.sh` tests what `fork/brand/icons.ts` stops at and names. Not replaced:
upstream's website and documentation site, which this fork does not publish; the artwork behind the
sidebar's top (our style sheet covers it, `web-test-build-bar.patch`, and "Dev artwork" is no choice,
`no-dev-artwork.patch`). A drawing written in code is
seen by none of these checks.

## Builds

`fork/pipeline/` holds what a build of ours needs beside upstream's own scripts. It runs in a
container or on a build machine, never on a workstation, because a build runs other people's code.

- `version.sh`: the build's version, our hosts, the public client settings and the update feed.
  Every build sources it, and it ends the build when one of them could not be made, the privacy page
  is unread or a new place is undecided; `bash fork/pipeline/version-test.sh` tests that.
- `web-steps.sh <version or ''> <sha>`: the hosted web app as static files, for `app.<domain>`. In a
  container only: it writes to git's global config.
- `tools.cjs`: fetches the tools a build starts with, each held to a checksum: pnpm and vite-plus to those in
  `pnpm-lock.yaml`, Rust to the ones it names. `bash fork/pipeline/tools-test.sh` tests it.
  - `npm install --global` took both by their version alone, and whatever packages vite-plus asked for that day. The
    lockfile names every one with its SHA-512: pnpm and its program for each platform in the first of its two documents,
    vite-plus and all it needs in the second. So there is no list of ours to look after, and a new version of theirs brings
    its own checksums. A lockfile that lacks one, or has another version, stops the build.
  - T3 Code names no version of Rust, so that one is ours: the version and its archives' SHA-256, from Rust's own list
    (`https://static.rust-lang.org/dist/channel-rust-<version>.toml`, `xz_hash`). rustup is not used: what it fetches is
    held only to a list from the same server at that moment.
  - Afterwards `<folder>/bin` has pnpm, pn, pnpx, pnx, vp, vpr and vpx, and `<folder>/rust/bin` has cargo and rustc. No
    package's install script runs, but for pnpm's own `install.js`, which puts its program in place of a start script and
    is held to the checksum like the rest. Node only, on Linux (glibc) and macOS.
  - `--hash` fetches and writes nothing. It prints one SHA-256 over the checksums of pnpm and the list of packages that
    would be installed: an image built with these tools is named by it, so a lockfile with other packages below the same
    vite-plus is never served by an old image.
- `linux.Dockerfile`: the image: Ubuntu by its digest, the pinned Node, Ubuntu's patchelf, and what `tools.cjs`
  fetches. It takes `NODE_VERSION`, `VP_VERSION` and `PNPM_VERSION`, and wants `tools.cjs` and `pnpm-lock.yaml` beside it. The desktop app also needs `imagemagick`
  and `libsecret-1-dev` (`ci.sh setup build`).
- `mirror.sh`: lays a built server/CLI archive out as an update mirror (below). It trusts nothing in
  the build's folder; `bash fork/pipeline/mirror-test.sh` tests that.
- `pinned.sh`: runs one of upstream's packing scripts with `pin-versions.cjs`, so that the packages
  beside the program are the versions in `pnpm-lock.yaml`. Upstream's scripts install them without a
  lockfile, in the newest versions that fit. `bash fork/pipeline/pin-versions-test.sh` tests both.
- `ci.sh` (GitHub), `phone-steps.sh` (the phone app), `names.sh` and `client.env`.

The desktop apps and the server/CLI archive are built with upstream's own scripts, the packing through
`pinned.sh`.

Versions use upstream's nightly format with run number `900000 + HHMM` (UTC), so a fork build sorts
above upstream's nightly of the same day. Don't add `+fork`: upstream's version comparisons ignore
it and its channel checks reject it.

A finished release is `X.Y.Z` alone (`source fork/pipeline/version.sh finished`), the same three
numbers as the test builds before it, and so higher than all of them. The test builds after it take
the next patch: `version.sh` asks GitHub for our last finished release, and a build stops when it
gets no clear answer.

`web-steps.sh` leaves the web app in `fork-out/`, for Cloudflare's static assets:
`wrangler deploy --config wrangler.jsonc --domain app.<domain>` in that folder. Its `_headers` file
(`web-headers`) forbids every other site to frame the app, as the server does with its own copy.

## Releases

Releases are published in this repository (`releaseRepository` is `rockface-dev/shipdiff`), so
installed builds find updates the same way upstream's do. The owners' tooling publishes them, not a
file of this repository. Only nightlies are published, so `install.sh` defaults to the nightly
channel here (upstream: stable).

The repository's README says under "What works today" that every version so far is a test build and
to be tried beside one's usual tool. Those sentences (`applyFrontPage`) go with the first finished release.

The install commands read the two scripts from the release `update-feed`
(`releases/download/update-feed/install.sh`), beside the file that names the current release.
Publishing a release puts that release's scripts there, and nothing else writes to it: a push of
`master`, which every sync makes, leaves what `curl ... | sh` runs as it was. Where a script is
missing GitHub answers 404, so `curl -f` hands `sh` nothing. Builds made before 2026-12-23 name
the scripts on the branch `fork` of `rockface-dev/t3code`, where they were released, and none name a
branch here.

### Alternative: a private mirror

For machines that should not depend on GitHub, upstream's managed policy points updates at an HTTPS
mirror instead (`docs/user/managed-policy.md`, "Updates"). `/etc/shipdiff/policy.json` on each
machine:

```json
{
  "schemaVersion": 1,
  "organization": "<shown in Settings>",
  "limits": { "updates": { "mode": "auto", "feedUrl": "https://releases.<domain>/" } }
}
```

`fork/pipeline/mirror.sh <build folder> <mirror dir>` lays a built server/CLI archive out the way
that feed expects (the folder holds the archive, `SHA256SUMS` and `VERSION`); upload the directory
to the mirror. `shipdiff update` then finds and installs it. `mirror.sh` lays out the command line
only: a desktop app under the same policy asks the mirror too, and finds no update there. The
archive's name comes from `fork/identity.json`; for a build of another commit, pass it as the third
argument. This build asks a mirror for archives of its own name only, so it cannot go back to a
version of upstream's; for that, install the official app beside it.
`mirror.sh --upstream <version> <mirror dir>` copies one of upstream's releases in, for machines
whose official app has a policy that points at the mirror: `t3 update <version> --allow-downgrade`
there.

With no policy and no `SHIPDIFF_RELEASE_BASE_URL`, a fork build looks for updates only in
`releaseRepository`.
