# ImageVC

Manage image versions and compare edits without duplicating an entire workspace.

## Source overview

The workspace includes `src/`, `tests/`.

See `package.json` for dependencies and toolchain settings.

This source snapshot is under review. Some assets, datasets and local configuration may be absent. The checks below cover selected components. Full runtime behavior remains unverified.

## Local data

Keep personal workspaces, browser profiles, credentials, backups and exports outside this checkout. Use fictional test inputs. Review changes in a separate copy before sharing. Ignore rules cannot protect tracked files.


## Source checks

- Use the pinned pnpm version with a frozen lockfile and pnpm -r run build. The Turbo wrapper was not verified.
- Check Rust with cargo check --locked --manifest-path src/services/desktop/src-tauri/Cargo.toml after preparing any desktop resources. This does not produce an installer.

## License

Source-available evaluation. See the root license file for the applicable terms. Third-party material retains its own terms.
