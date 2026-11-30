# Vendored third-party files

Checked in so the tower runs with no install step and no network access.

| File | Package | Version | License |
|---|---|---|---|
| `preact.umd.js` | [preact](https://github.com/preactjs/preact) `dist/preact.umd.js` | 10.26.4 | MIT © Jason Miller |
| `preact-hooks.umd.js` | preact `hooks/dist/hooks.umd.js` | 10.26.4 | MIT © Jason Miller |
| `htm.umd.js` | [htm](https://github.com/developit/htm) `dist/htm.umd.js` | 3.1.1 | Apache-2.0 © Google LLC |
| `../fonts/b612-*.woff2` | [B612](https://github.com/polarsys/b612) via `@fontsource/b612` (latin subset) | 5.3.0 | SIL OFL 1.1 © The B612 Project Authors |

To update: `npm pack <package>@<version>`, copy the files listed above, and remove the trailing `sourceMappingURL` comment.
