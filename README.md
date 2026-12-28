# ImageVC

**Application** · Source under review

Compare image edits and track versions across a workspace.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`src/services/server/src/config.ts`](src/services/server/src/config.ts).

Compare two copies of a small image and restore the first version. Check storage use separately. Set `IMAGEVC_HOST` explicitly when sharing the server is intentional. The Turbo wrapper requires separate validation.

## Scope and data

Keep the image service on loopback during evaluation. Use copies of images and verify recovery before depending on version history.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Quickstart

Use Node 24.18 or a compatible later 24.x release and `pnpm@10.18.1`. See [package scripts](package.json) for the available checks. Start in a clean checkout at the repository root.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm -r run build
```

The browser UI, server and desktop packages use different commands. Prefer the recursive workspace build for this edition.

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## Contributing

Follow the [contribution guide](CONTRIBUTING.md). Check all directory guides with `node scripts/check-readmes.mjs`.

## License

[Source-available evaluation](LICENSE) applies to the original project material. Third-party components retain their own terms.
