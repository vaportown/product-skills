# Hraness product skills

Skills for working with [Hraness](https://hraness.com) products from a coding agent. Each package explains its workflow, setup and first task.

## Product packages

- [OHputer](plugins/oh/README.md): Run a swarm of coding agents across your own machines.
- [Textmock](plugins/textmock/README.md): iMessage mockups.
- [Yaptake](plugins/yaptake/README.md): Edit video by transcript on your Mac.

Read the product package for its app, command and access requirements.

```sh
npx skills add hraness/product-skills
```

Choose the product skill during installation, then follow its setup and first task.

A package available here may still be awaiting directory review or host testing. See [package status](catalog/store-status.json), [skills.sh listing observations](docs/DIRECTORY_OBSERVATIONS.md) and [verified publications](publication-ledger.json).

## Product pages

- [OHputer](https://ohputer.com): Run a swarm of coding agents across your own machines.
- [Yaptake](https://yaptake.com): Edit video by transcript on your Mac.
- [Textmock](https://textmock.com): iMessage mockups.

## Check a package

Use Node.js 24. Run `npm run check` to validate sources, generated copies and package metadata. `npm run package` writes deterministic plugin ZIPs and `SHA256SUMS` under `dist/`. The package license covers these skills and integration files; product applications have their own terms.

[Maintain packages](docs/MAINTAINING.md) · [Prepare a directory submission](docs/DIRECTORY_SUBMISSIONS.md) · [Submission index](docs/SUBMISSIONS.md) · [MIT license](LICENSE)
