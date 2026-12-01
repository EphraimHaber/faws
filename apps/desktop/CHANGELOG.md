# @faws/desktop

## 0.2.0

### Minor Changes

- [`5fb192c`](https://github.com/EphraimHaber/faws/commit/5fb192ceba193fe625f52d880f0647f8f8b23230) Thanks [@EphraimHaber](https://github.com/EphraimHaber)! - Update from your own network: point the app at a folder of releases, such as a Nexus raw repository, and mirror releases into it, even across an air gap; the Windows installer no longer asks for administrator rights

### Patch Changes

- [`cfd324d`](https://github.com/EphraimHaber/faws/commit/cfd324d23af2e2ffac2c75557519b56992cb4a35) Thanks [@EphraimHaber](https://github.com/EphraimHaber)! - Terminal sessions in the installed app get a real terminal again, and the Linux build runs on RHEL 9

## 0.1.0

### Minor Changes

- [#13](https://github.com/EphraimHaber/faws/pull/13) [`794d92a`](https://github.com/EphraimHaber/faws/commit/794d92ababaa5c0a9e6622322a59f86f26f5ba0d) Thanks [@EphraimHaber](https://github.com/EphraimHaber)! - Add a Kubernetes or OpenShift cluster by its API URL and log in with a password, the browser or a token, then see, renew and log out of each context's login

- [#13](https://github.com/EphraimHaber/faws/pull/13) [`794d92a`](https://github.com/EphraimHaber/faws/commit/794d92ababaa5c0a9e6622322a59f86f26f5ba0d) Thanks [@EphraimHaber](https://github.com/EphraimHaber)! - First release of faws as an operations console for AWS, Kubernetes and S3-compatible storage, with providers you can switch on and off, an overview of their health, refresh on every panel and updates from GitHub Releases

- [#13](https://github.com/EphraimHaber/faws/pull/13) [`794d92a`](https://github.com/EphraimHaber/faws/commit/794d92ababaa5c0a9e6622322a59f86f26f5ba0d) Thanks [@EphraimHaber](https://github.com/EphraimHaber)! - Kubernetes lists load faster for contexts that log in with a token or client certificate

- [#13](https://github.com/EphraimHaber/faws/pull/13) [`794d92a`](https://github.com/EphraimHaber/faws/commit/794d92ababaa5c0a9e6622322a59f86f26f5ba0d) Thanks [@EphraimHaber](https://github.com/EphraimHaber)! - Kubernetes pages work with only the OpenShift CLI installed, and an expired login offers to log in again

### Patch Changes

- [#13](https://github.com/EphraimHaber/faws/pull/13) [`794d92a`](https://github.com/EphraimHaber/faws/commit/794d92ababaa5c0a9e6622322a59f86f26f5ba0d) Thanks [@EphraimHaber](https://github.com/EphraimHaber)! - A terminal from a provider that is switched off is refused with a message saying to turn it on in Settings

- [#13](https://github.com/EphraimHaber/faws/pull/13) [`794d92a`](https://github.com/EphraimHaber/faws/commit/794d92ababaa5c0a9e6622322a59f86f26f5ba0d) Thanks [@EphraimHaber](https://github.com/EphraimHaber)! - Check for and download updates behind a proxy or internal CA that you have trusted in Settings

- [#13](https://github.com/EphraimHaber/faws/pull/13) [`794d92a`](https://github.com/EphraimHaber/faws/commit/794d92ababaa5c0a9e6622322a59f86f26f5ba0d) Thanks [@EphraimHaber](https://github.com/EphraimHaber)! - Storage pages carry the endpoint they read in their link, so a pinned or shared bucket on a saved endpoint opens on that endpoint
