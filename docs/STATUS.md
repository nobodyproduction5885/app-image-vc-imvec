# ImageVC · Current scope

Compare image edits and track versions across a workspace.

Keep the image service on loopback during evaluation. Use copies of images and verify recovery before depending on version history.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../src/services/server/src/config.ts). Compare the observed result with the expected behavior before relying on it.

The browser UI, server and desktop packages use different commands. Prefer the recursive workspace build for this edition.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Roadmap and limits

The status labels below come from source or project notes. A TODO records an idea without a delivery date or commitment.

- **Source TODO** · Expose structured configuration diagnostics. [Source](../src/services/server/src/config.ts)
- **Source TODO** · Refresh environment overrides without restarting. [Source](../src/services/server/src/planCacheConfig.ts)
- **Unverified** · The Turbo wrapper is explicitly outside the verified build path. [Source](../src/services/server/src/config.ts)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.
