# Architecture

faws is a desktop operations console. It talks to AWS, Kubernetes/OpenShift and S3-compatible storage on your own network, and it works with any combination of them, including none of the clouds.

## Processes

```
apps/desktop (Electron main)
  ├─ spawns apps/server  (Fastify: tRPC at /trpc, Socket.IO at /ws, bytes at /api/*)
  └─ loads  apps/web     (React renderer, served by the server in a packaged build)
```

- **`apps/desktop`** is a thin shell. It holds the window, the app menu, the preload bridge (`window.faws`) and the updater. It owns no domain logic. It reads one thing from the settings file the server writes: `settings.trust`, so its own network stack (the window and the updater's downloads) accepts the certificates the server does (`apps/desktop/src/trust.ts`).
- **`apps/server`** does all the work. It runs the AWS SDK calls, the `kubectl`/`oc`/`virtctl` subprocesses, the terminals (node-pty, ssh2) and the settings file. The renderer reaches it through:
  - **tRPC over HTTP** for queries and mutations. `AppRouter` is the only thing the web app imports from the server, and it is a type.
  - **Socket.IO** for push: settings sync, terminal streams, S3 scans and navigation.
  - **Plain HTTP under `/api/`** for bytes (object reads and uploads). superjson would buffer them and base64 them.
- **`apps/web`** is the UI: TanStack Router, TanStack Query through `@trpc/tanstack-react-query`, and zustand for client state.

Every path that is not `/trpc`, `/ws` or `/api/*` serves the web app's shell, so deep links and reloads land on the right page. New server HTTP routes go under `/api/`.

## Packages

Internal packages are **just-in-time**: their `exports` point at TypeScript source, and they have no build step. The apps compile them: Vite for web, tsdown for server and desktop.

| Package | Role | May import |
|---|---|---|
| `@faws/shared` | Pure helpers: time, bytes, arn, glob, TLS trust codes, data dir | nothing internal |
| `@faws/kit` | Provider SDK. `.`: `DomainError` and the shared errors, `ConnectionRef`, the capability view models; `./guard`: the write-mode switches; `./server`: the tRPC instance, effect meta, error classification, the provider gate and the capability ports (`ObjectStoragePort`); `./testing`: the contract suites a port runs against itself | nothing internal |
| `@faws/contracts` | Zod schemas and types every layer agrees on, including the settings file | `shared`, `kit` (root only) |
| `@faws/socket-io-events` | Typed Socket.IO event maps | `contracts`, `kit` (root only) |
| `@faws/core` | AWS clients, fetchers and actions for the AWS services | `contracts`, `shared`, `kit/guard` |
| `@faws/lib-s3` | The S3 engine: `createS3ObjectStoragePort`, and the client, stores and probe for S3 endpoints that are not AWS | `contracts`, `shared`, `kit` |
| `@faws/provider-*` | One per provider: `./manifest`, and `./server` for its routers and capability ports | `contracts`, `shared`, `kit`, `core`, `lib-*` |
| `@faws/server` (app) | Host: tRPC root, capability routes, socket namespaces, settings store, exec host | everything above |
| `@faws/web` (app) | UI | `contracts`, `shared`, `socket-io-events`, `kit` (root only); **types only** from `@faws/server`; never `lib-*` |

`.dependency-cruiser.cjs` enforces these edges (`pnpm check:deps`).

### Why manifests are packages of their own
Each provider's manifest is a separate workspace package (`packages/providers/<id>/manifest`, `@faws/provider-<id>-manifest`) that depends only on `@faws/kit`. Contracts reads the manifests to shape the settings file, and provider server code reads contracts. If the manifest lived inside the provider package, those two edges would form a package cycle, and turbo refuses to build a workspace with one. The provider package re-exports it as `./manifest`.

## Where this is heading

The app is moving from "an AWS console with extras" to **providers and capabilities**:

- **Provider.** AWS, Kubernetes, and S3-compatible storage are each a provider, which the user can switch on or off. Each one is declared once with `defineProvider` in `@faws/kit`. The tRPC router, routes, settings section, sidebar group, command palette entries and app menu are all derived from that declaration.
- **Capability.** A cross-provider interface such as `objectStorage`, `logs`, `terminal` or `workloads`. Generic UI is written once against a capability. For example, one bucket browser serves both AWS S3 and MinIO.
- **Connection.** Where a provider points: an AWS profile and region, a kube context and namespace, or an S3 endpoint. Capability code names one as a `ConnectionRef` (`{ provider, id }`, from `@faws/kit`); only the provider reads `id`. AWS encodes `profile@region` (`awsConnectionRef` in contracts), a saved endpoint uses its record id (`s3EndpointRef`).

## Capabilities

A capability is an interface in `@faws/kit/server` that providers implement and the host serves. The host never branches on which provider answers: it looks the provider up from the `ConnectionRef`, checks that provider is switched on (`assertProviderEnabled`), and calls its port.

**Object storage** is the first one.

- `ObjectStoragePort` covers what the bucket browser does: features, buckets and their region, versioning and configuration, storage metrics, listings, versions, head, a ranged read stream, scans, single and multipart uploads, delete, copy, folders, tags and signed URLs. Write methods check the write-mode guard themselves, because the byte routes reach them without tRPC.
- Providers register a port at startup with `registerObjectStorage(provider, port)`; the host reaches it with `objectStorageFor(ref)`.
- `@faws/lib-s3` builds a port for anything that speaks S3 from `createS3ObjectStoragePort(resolveClient, options)`. AWS (`packages/providers/aws/src/server/objectStorage.ts`) resolves a client in the bucket's own region and adds CloudWatch metrics; saved endpoints (`packages/providers/s3compat/src/server/objectStorage.ts`) resolve the endpoint client for the stored record.
- The host serves it as the `storage` tRPC router, the `/storage-scan` socket namespace and the `/api/storage/*` byte routes (`apps/server/src/api/storage/`), each taking a `ConnectionRef`.
- The renderer's bucket browser is `apps/web/src/capabilities/object-storage/`, written once against the port's view models and keyed by the `ConnectionRef` its page provides with `StorageConnectionProvider`. The `/s3/...` pages render it for AWS; the Storage provider's `/storage/...` pages render it for the saved endpoint a `connection` search param names (the first saved one without it), so self-hosted buckets need no AWS. An old `/s3/...?connection=` link redirects to `/storage/...`.
- `describeObjectStoragePort` in `@faws/kit/testing` is the behaviour every port owes the browser. `packages/lib-s3/src/port.test.ts` runs it against an AWS-style and an endpoint-style resolver over an in-memory S3 built with `aws-sdk-client-mock`.

**SQL databases** is the second.

- `SqlDatabasePort` (`@faws/kit/server`) covers the database browser: ping, the server's databases and roles, schemas, relations (of one schema, or of every schema that is not the engine's own), describe, the schema graph, a page of rows from a structured filter and sort, counts, one full cell, a batch of row edits, the SQL console, a streamed export, and an optional `backup` that streams the engine's own dump tool, served at `GET /api/sql/backup`. The renderer never sends SQL except from the console; the provider builds parameterised SQL from the request and checks every identifier against the introspected columns.
- Providers register with `registerSqlDatabase(provider, port)`; the host reaches it with `sqlDatabaseFor(ref)`, served as the `sql` tRPC router (`apps/server/src/api/sql/`) and `GET /api/sql/export`.
- Edits commit in one transaction keyed by primary key, and each must touch exactly one row. Deletes need the destructive switch. The console runs every statement of one run in a single transaction: `READ ONLY` while write mode is off, so the database itself refuses writes; with write mode on, a statement the keyword check calls destructive needs the second switch.
- The renderer's browser is `apps/web/src/capabilities/sql-database/`, keyed by the `ConnectionRef` from `SqlDatabaseProvider`: table grid with filters, sort and paging in the URL, inline edits with a review of the SQL, a row panel that follows foreign keys both ways, a Monaco console, and a layered schema diagram.
- `describeSqlDatabasePort` in `@faws/kit/testing` seeds `SQL_DATABASE_FIXTURE`; `packages/providers/postgres/src/server/port.integration.test.ts` runs it against a real server when `FAWS_TEST_PG_URL` is set.

A new capability follows the same shape: view models in kit's root, the port and its registry in `kit/server`, a contract suite in `kit/testing`, host routes that dispatch on `ref.provider`, and a renderer component under `apps/web/src/capabilities/`.

## Providers

- `packages/providers/kubernetes` is the reference provider: `./manifest` for the nav, and `./server` for `kubernetesServer` (its tRPC router, built from `providerProcedure("kubernetes")`, paired with the manifest id), the shell it contributes as a `TerminalContribution`, and the lookups the host's first-run detection uses. It depends on `@faws/kit/server` for everything host-like: the gate, logging, binary lookup, pty spawning and the terminal driver contract.
- A provider's router is mounted in `apps/server/src/router.ts` through `mountProviders` from `@faws/kit/server`, which keys it by the manifest id. The client path is therefore the provider id (`trpc.kubernetes.…`) and cannot drift from it.
- `packages/providers/aws` has `./server` too: one router per AWS service, gated by `awsProcedure`, calling the engines in `@faws/core`, plus its object storage port built on `@faws/lib-s3`. Those routers still sit directly under the root as `aws`, `ecs`, `ecsActions`, `cloudwatch` and `apiGateway`, not under one `aws` key through `mountProviders`; nesting them renames every AWS call in the web app, a large codemod that is its own change. It contributes the ECS exec and SSM shells as `awsTerminals`, and `awsSshRoutes` for the two ways AWS reaches an SSH host (an SSM tunnel, an EC2 Instance Connect key). SSH itself stays in the host: its driver owns the handshake, host keys and jump chains, and asks a contributed `SshRouteContribution` for the stream or key when `transport.via` names one.
- The host registers every terminal and SSH route under the provider that contributed it (`apps/server/src/api/exec/index.ts`), and refuses a handshake with `ProviderDisabled` while that provider is switched off.
- SSH machines are the host's, not a provider's: saved in `settings.ssh.machines` (no secrets; keys stay with ssh-agent and `~/.ssh`), edited through `exec.machines`, and listed with the `~/.ssh/config` hosts at `/ssh/machines`. A driver may offer `files()` (`RemoteFiles` in `@faws/kit/server`); the SSH driver opens SFTP on the session's own connection, and `POST /api/exec/upload` streams one dropped file per request into it, behind the write-mode guard (overwrite needs the second switch).
- `packages/providers/s3compat` has `./server`: the router that saves, tests and removes endpoints (`s3Connections`), its object storage port, and the store contract the host fills with the settings file and the credentials file.
- `packages/providers/postgres` has `./server`: the router that saves, tests and removes connections (`postgres`), its SQL database port on `pg`, a pool per saved connection rebuilt when the record changes, and the store contract the host fills with the settings file and `credentials/postgres.json`. Reads use pg_catalog only, and every value comes back as text so int8, numeric and timestamps keep their precision. Another database on the same server rides in the ref's id as `<connection>/<database>`, with a pool of its own; the renderer carries it as `?db=`. Backups run the user's `pg_dump` (`FAWS_PG_DUMP`, the PATH, then the usual install places) with the app's trusted CAs written out for `verify-full`.
- `packages/providers/registry` has `./server`: container registries (`registry.router.ts`, over the OCI distribution API, with Quay's own API for what that one cannot say) and npm, Cargo and PyPI registries (`src/server/packages`). Nothing runs docker, podman, npm, cargo or twine. A dropped archive is streamed by `/api/registry/archive` or `/api/registry/packages` into faws's own folder, read there, and pushed from there by a job the page polls. Where an image goes is decided by `placeImage` in `@faws/contracts`: the first of the registry's saved rules whose pattern fits the image's name or its file's path, else the registry's organization. Filling the folder is not a write; pushing is, and replacing a tag that points elsewhere needs the second switch.
- OpenShift and KubeVirt API types are generated into `packages/providers/kubernetes/src/server/api` by `pnpm generate:openshift-types`, from the OpenAPI documents each project publishes per release. They describe OpenShift 4.20 and KubeVirt 1.6, and mark the fields that older listed releases (back to 4.12 and 1.0) lack; every field is optional. Core Kubernetes types come from `@kubernetes/client-node`. What a context offers is asked of its API server, never read off a version number.
- A virtual machine's screen is KubeVirt's VNC stream. The provider's `openVmScreen` reaches it through a `kubectl proxy` of its own that serves that one path, so every kind of kubeconfig login works and `virtctl` is not needed; the host relays it over the websocket `/api/kubernetes/screen` (`apps/server/src/api/kube/screen.routes.ts`), which checks the page's origin and sends one JSON greeting before the display's bytes; `@novnc/novnc` draws it. As with a shell, read-only mode does not stop what is typed into it.
- Every terminal is mounted once, in `TerminalHost`, in an element that a `TerminalSlot` takes in: the dock's or the SSH connections page's (`/ssh/connections`), whichever is on screen. Both show the same tabs. A tab's panes are a tree of halves (`apps/web/src/lib/terminal/layout.ts`) that is only turned into rectangles, so splitting, moving and navigating never remount an xterm. SSH sessions open on the page, every other kind in the dock.
- The server owns a shell, not the page (`session.registry.ts`). A socket that goes away leaves it running for a grace period, and the renderer asks for it back by itself; its recent output then comes in `exec:ready`, apart from new output, so the terminal can draw it without answering the questions in it. Only the client holding a session is listened to. A client reports what it has drawn (`exec:ack`), and a driver that can `pause` is made to wait for one that is far behind.
- A drop onto an SSH terminal is copied at once into the shell's own folder, read from `/proc` over a second channel (`ssh/shellFolder.ts`) rather than by typing a prompt hook; on a machine without `/proc` it goes to the home. Files are written under a `.part` name and renamed when whole. The server writes how it went into the terminal's output (`dropReport.ts`), and the client prints only what the server could not. Names that are taken are refused, and offered for replacing afterwards when the destructive switch is on.
- SSH keys are saved in `settings.ssh.keys` with `defaultKey`: the public key and the path of the private one, never its contents. `kubernetes.addSshKey` puts one on an existing virtual machine through a secret and a `qemuGuestAgent` access credential. KubeVirt mounts the secret at start, so a machine that did not have one needs a restart, and its agent replaces the login's `authorized_keys`, so the keys the machine was created with are copied in. A secret other machines use is never added to.
- No Kubernetes page needs rights beyond one namespace. Namespaces are listed from projects, then namespaces; when neither may be listed, the one in the kubeconfig and the ones typed by hand (`providers.kubernetes.namespaces`) are offered.
- Every provider has a `./manifest` subpath (its own package, see below): plain data built with `defineProvider`. `apps/web/src/services/registry.ts` derives the nav from them.
- `packages/lib-s3` is an engine with no UI, shared by providers; `packages/lib-aws` is planned.

The boundary rules for them are in `.dependency-cruiser.cjs`: providers never import each other, kit never imports providers, a lib never imports a provider or `core`, the renderer never imports a lib, and web modules see server code as types only.

Code moves into this shape a step at a time, with the app working after every step. `apps/web/src/services/registry.ts` is the nav seam, and provider scope is read through the selector hooks in `apps/web/src/stores/scope.ts`.

## Known gaps

What the current shape does not do yet, or has not been checked against the real thing. Remove an entry when it is done.

**Architecture**
- AWS routers sit directly under the root (`aws`, `ecs`, `ecsActions`, `cloudwatch`, `apiGateway`) rather than under one `aws` key through `mountProviders`. Nesting them renames every AWS call in the web app.
- `@faws/core` is still the AWS engine; splitting it into `lib-aws` is planned, not done.
- Pages keep their original URLs (`/ecs/...`, `/s3/...`) rather than living under `/<provider>/...`; bookmarks and recents depend on them.
- Providers have no `./web` or `./contracts` subpaths yet: their pages are in `apps/web/src/features` and their types in `@faws/contracts`.
- Providers cannot contribute a Socket.IO namespace, so there is no live pod watch: pod lists poll.

**Not verified against the real thing**
- OpenShift sign-in against a real cluster: whether `openshift-cli-client` accepts any loopback port for browser sign-in, token revoke under real RBAC (`oauthaccesstokens` vs `useroauthaccesstokens`), expiry reporting, and an OAuth host with a different CA from the API host. All are covered only by the fake in `packages/providers/kubernetes/src/server/testing`.
- Builds, build configs, image streams and virtual machine power actions against a real OpenShift, 4.20 or any other. They are covered by the fake in `packages/providers/kubernetes/src/server/testing`.
- Virtual machine screens and added SSH keys against a real KubeVirt. The screen was checked with the real `kubectl` and a real VNC server behind the fake API server; the guest agent's part in adding keys follows KubeVirt's source and documentation and was not run.
- Signing in and pushing to a real Quay, self-hosted or quay.io: browsing quay.io anonymously works, and pushes were checked against the reference registry and a fake that behaves like Quay.
- Publishing to npmjs, crates.io, pypi.org, Nexus and Artifactory. npm was checked against Verdaccio, PyPI against pypiserver, and Cargo against a fake that the real `cargo` installs from.
- KubeVirt reads through `@kubernetes/client-node`, and contexts that use exec plugins (they stay on the CLI path by design).
- The desktop `openExternal` bridge, and the desktop trust store against a real re-signing proxy (only the decision function is tested).
- Deleting rows from the PostgreSQL grid was not clicked in the app (selecting a row needs cmd click); the destructive switch on deletes is covered by the contract tests.
- The PostgreSQL Back up button's save dialog was not clicked in the app; the backup route and pg_dump streaming are covered by the integration test and were fetched from the page.
- PostgreSQL over TLS: `verify-full` and certificate review were not exercised against a real server; the review probe speaks plain TLS, which Postgres only accepts after its SSLRequest handshake.
- Object storage against a live S3-compatible server (MinIO, Ceph); uploads, including folder uploads, were not exercised in the app.
- Files dropped onto an SSH terminal were checked against OpenSSH on Linux only. Empty folders in a drop are not created.
- The release pipeline: `version.yml` and `release.yml` have never run on GitHub, so tagging, the per-platform builds and the update check between two published versions are untested. Builds are unsigned: macOS needs right-click > Open on first launch and never installs updates in place; Windows SmartScreen warns.

**Known rough edges**
- PostgreSQL is reachable only by host and port: no SSH tunnel, Kubernetes port forward or RDS discovery yet.
- The console's destructive check is a keyword heuristic over each statement; a function that deletes, called from `SELECT`, passes it. Read only mode is the hard guarantee.
- The console runs inside a transaction, so `VACUUM`, `CREATE INDEX CONCURRENTLY` and other statements that refuse one cannot run there.
- The table grid's column widths and order are not saved.
- Roles and databases are read only in the app: no creating, altering or granting outside the SQL console. The sidebar search covers the user's own schemas; a system schema's tables are listed only once it is opened.
- A backup needs a `pg_dump` at least as new as the server; faws ships none. Where the browser has no save file picker the dump is collected in memory before it is saved.
- A dropped image or package is copied to disk before it is pushed, so it needs that much free space.
- The registry pages delete nothing: no tags, repositories or published versions.
- Only built packages are published (`.tgz`, `.crate`, `.whl`, `.tar.gz`, and zips or tars of them); a source folder is not packed. Cargo registries need a sparse index, not a git one.
- SSH machines (`/ssh/machines`) do not use the saved SSH keys yet; they stay with ssh-agent and `~/.ssh`.
- SSH keys are added to a virtual machine, not taken off again.
- An image stream's tags cannot be imported again from the app.
- A Kubernetes username containing spaces (some LDAP setups) produces a context name the context schema refuses.
- When faws creates a kubeconfig from nothing, its one-time backup is taken on the second write rather than the first.
- Which saved endpoint a `/storage` page reads is set by its URL (`?connection=`); the sidebar's Storage > Buckets link opens the first one saved.
- Desktop ignores `trust.useSystemStore`, since Chromium already uses the operating system's store.
