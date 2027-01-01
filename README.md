# faws

A desktop console for AWS. Early work in progress.

The shell is service-agnostic: each AWS service is a module that registers
itself, rather than the app being built around any one of them.

Kubernetes and OpenShift are supported too, through your own `kubectl`, `oc`
and `virtctl` - see below.

ECS was the first one implemented — clusters, services, tasks, deployments,
logs, metrics and load balancer health. S3 is the second: buckets, a paged
object browser, viewers for text, JSON, tables, images, media and raw bytes,
recursive search, uploads and deletes, plus bucket properties, versions and
size. CloudWatch is the third: every log group with its streams and a tail of
its events, and any metric the account publishes, listed by namespace and
charted over a window. API Gateway is the fourth, read only: every REST API
in the region with its resources and methods, stages and deployments,
authorizers, an OpenAPI or Swagger export, its metrics, and each stage's
access and execution logs, read in place; the custom domains APIs are called
on; and the usage plans and API keys callers are metered by, though never a
key's value. Lambda and SQS are next.

Beside the services sits a Tools section of utilities that need no account
and no network. Text to QR turns pasted text into QR codes another device can
read through its camera, splitting long text across numbered codes, with the
largest code size and error correction level adjustable to trade density
against how easily it scans.

## Running

```bash
pnpm install
pnpm dev
```

Uses your existing `~/.aws` configuration — profiles, SSO and assume-role all
work, because credentials resolve through the SDK's own provider chain.

S3 also reads S3 compatible storage on your own network - MinIO, Ceph RGW,
StorageGRID and the rest. Add an endpoint under Settings: its URL, path style
addressing, its own keys (or an AWS profile, or none for public buckets), and
whatever its certificate needs - a CA file or pasted PEM, a client certificate
for mTLS, a name to verify against when the URL reaches it by IP. Test shows
the certificate it presents before anything is trusted, so a self signed one
can be pinned by fingerprint rather than met by turning verification off, which
is also offered and says what it costs.

Panes that only AWS can fill - daily storage metrics, a bucket's home region -
are absent rather than failing on an endpoint that has no answer for them.

Read-only unless you say otherwise. Start with `FAWS_ALLOW_MUTATIONS=1`, or
turn writes on in Settings for the session.

Deleting has a second switch of its own, which is never persisted and is off
again on every start: writing something new and destroying something that was
already there are different risks. Deleting more than one object also asks for
the bucket name to be typed, and says whether the bucket keeps versions, so
"this can be undone" is never a guess.

The ECS mutations remain stubs that return `NOT_IMPLEMENTED`.

## Container images and packages

Switch on **Registries** in Settings. Nothing here needs docker, podman, npm,
cargo or twine installed.

**Images.** Drop `docker save`, `podman save`, skopeo or buildx archives, or a
whole folder of them, and push them to Quay or any other registry. Each
registry keeps rules for where images go: with `base/*` going to
`quayorg/base`, both the image `base/ubi9:9.4` and an unnamed one in the file
`base/ubi9.tar` land under `quay.example.com/quayorg/base/ubi9`. Every
destination can be changed by hand before it is pushed. Repositories, tags,
platforms and layers can be browsed.

**Packages.** Drop npm `.tgz`, Cargo `.crate`, and Python `.whl` or `.tar.gz`
files, a folder of them, or zips full of them, in any mix. Each goes to the
registry you pick for its kind, and crates are published after the ones they
depend on. Packages and their versions can be searched and read.

Tokens are kept in `$FAWS_DATA_DIR/credentials`, apart from the settings file.

## Kubernetes and OpenShift

Contexts, workloads and KubeVirt virtual machines, with a shell in a pod and a
console or SSH onto a machine, its graphical screen, and power actions on it. An
SSH key saved under SSH > Keys can be added to machines that already exist. On OpenShift, also
build configs, builds with their logs, and image streams. OpenShift 4.20 is the
release this is written against; 4.12 and later share the same APIs.

Rights in a single namespace are enough. When the login may not list projects
or namespaces, type the namespace once and it is remembered for that context.

**It runs your own CLI.** Every list is `kubectl get ... -o json`, and every
shell is `kubectl exec`, `oc rsh`, `virtctl ssh` or `virtctl console` spawned as
a child process with its stdio pumped to the terminal. Nothing here reimplements
the Kubernetes API or its authentication - which matters, because real
kubeconfigs authenticate through exec credential plugins (`aws eks get-token`,
`oc`, `gke-gcloud-auth-plugin`), client certificates and proxies, and a client
library with a different support list would list pods the shell then could not
reach. It is the same position this app takes on `~/.ssh/config` and
`session-manager-plugin`: read it, spawn it, do not rewrite it.

A consequence worth stating: a context that authenticates through an `exec`
credential plugin runs that program to get a token. It runs inside your
`kubectl` rather than being invoked by faws, which is why it is allowed at all -
and the Contexts page names the command, so it is visible rather than implicit.

Your kubeconfig is read from `KUBECONFIG` when it is set, honouring the whole
`:`-separated list, and from `~/.kube/config` otherwise. It is read by running
`kubectl config view -o json`, so the merge rules are `kubectl`'s own and no
YAML is parsed here. Nothing is ever written to it, and no kube credential
passes through faws.

The binaries are found on `PATH`, at the usual install locations, or wherever
`FAWS_KUBECTL`, `FAWS_OC` and `FAWS_VIRTCTL` point. Without `kubectl` the pages
say so and give the install command rather than erroring; without KubeVirt the
virtual machines section is not there at all.

## Settings

Preferences - the AWS profile and region, the refresh interval, the log
columns, the theme, the terminal dock, the saved S3 endpoints, and the list of
silenced warnings - belong to the machine, not to a browser. The server keeps
them in `$FAWS_DATA_DIR/settings/settings.json`, alongside `logs/` and `recordings/`,
and writes it atomically with `0600`.

An S3 endpoint's keys are the one thing that file does not hold. It is read by
the renderer on first paint and broadcast to every window on every change, so
the records live there and the keys live in `$FAWS_DATA_DIR/credentials/s3.json`,
a directory of its own, written `0600`, that nothing broadcasts. A record names
its credential rather than carrying one, so a form can edit an endpoint without
ever being handed the key it is editing, and a blank key field means "leave it
alone" rather than "erase it".

AWS's own credentials are not copied anywhere: they stay in `~/.aws`, where the
SDK's provider chain finds them, so rotating them is one place rather than two.

`FAWS_DATA_DIR` defaults to `~/.faws`; the dev runner uses `~/.faws-dev`, and
the desktop shell passes Electron's userData path. Web and desktop on one
machine therefore share one file, and a change in either shows up in every
open window immediately over the existing Socket.IO connection.

The file carries a `version`. An older file is migrated on read and written
back once. A file written by a **newer** faws is served as far as this build
understands it and never written back, so downgrading cannot discard the
preferences the newer install made - the Settings page says so while that
lasts. An unreadable file is moved aside as `settings.json.corrupt-<time>`
rather than deleted, and the app starts from defaults.

If the file cannot be written at all, everything still works from memory for
the life of the server, including the sync between windows; only survival
across a restart is lost, and the Settings page says which errno caused it.

## Installing and updating on-prem

The macOS build is not signed or notarized yet, so macOS reports a copy
downloaded with a browser as "damaged". Copy `faws.app` from the dmg into
Applications and clear its quarantine attribute:

```bash
xattr -cr /Applications/faws.app
```

The Windows installer always installs for the current user only, into
`%LOCALAPPDATA%\Programs\faws`, and never asks for administrator rights,
neither to install nor to update.

The app updates from GitHub Releases by default. To update from a folder on
your own network instead, such as a Nexus raw repository, mirror a release
into it:

```bash
node scripts/mirror-release.mjs fetch v0.2.0 ./faws-v0.2.0
node scripts/mirror-release.mjs verify ./faws-v0.2.0
MIRROR_USER=deployer MIRROR_PASSWORD=... node scripts/mirror-release.mjs push ./faws-v0.2.0 https://nexus.example.com/repository/faws/
```

`fetch` runs on the connected side and checks every file against the
release's `SHA256SUMS` and the sha512 in its `latest*.yml`. Across an air gap,
carry the folder over and run `verify` again before `push`. `push` uploads the
installers first and the manifests last, so a client never reads a manifest
naming a file that isn't there yet. On Nexus, the raw repository's deployment
policy must allow redeploy, because each release overwrites `latest*.yml`.

Then point the app at the folder. The first of these that is set wins:

1. The `FAWS_UPDATE_URL` environment variable.
2. A machine policy file that only an administrator can write:
   `%ProgramData%\faws\update-feed.json` on Windows,
   `/Library/Application Support/faws/update-feed.json` on macOS,
   `/etc/faws/update-feed.json` on Linux.
   It holds `{ "url": "https://nexus.example.com/repository/faws/" }`.
3. Settings > About and updates > Update source.

When the folder needs a login, put a whole `Authorization` header value in
`FAWS_UPDATE_AUTHORIZATION` or in the policy file's `"authorization"` field,
for example `"Basic <base64 of user:password>"` for a read only Nexus user.
Turning off "Check for updates automatically" stops the app from contacting
the folder until someone presses Check.

## Layout

| | |
| --- | --- |
| `apps/server` | Fastify + tRPC over the AWS SDK; the UI never holds credentials |
| `apps/web` | React + TanStack Router/Query/Form/Hotkeys |
| `apps/desktop` | Electron shell |
| `packages/*` | contracts, AWS clients and fetchers, shared helpers |

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```
