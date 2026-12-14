# Vendored third-party files

Checked in so the tower runs with no install step and no network access.

| File | Package | Version | License | License text |
|---|---|---|---|---|
| `preact.umd.js` | [preact](https://github.com/preactjs/preact) `dist/preact.umd.js` | 10.26.4 | MIT © Jason Miller | [LICENSE-preact](LICENSE-preact) |
| `preact-hooks.umd.js` | preact `hooks/dist/hooks.umd.js` | 10.26.4 | MIT © Jason Miller | [LICENSE-preact](LICENSE-preact) (the package's `hooks/LICENSE` is the same text) |
| `htm.umd.js` | [htm](https://github.com/developit/htm) `dist/htm.umd.js` | 3.1.1 | Apache-2.0 © Google LLC | [LICENSE-htm](LICENSE-htm) |
| `../fonts/b612-*.woff2` | [B612](https://github.com/polarsys/b612) via `@fontsource/b612` (latin subset) | 5.3.0 | SIL OFL 1.1 © The B612 Project Authors | [LICENSE-b612-OFL](LICENSE-b612-OFL) |

Each license text is the package's `LICENSE` file as `npm pack` gives it, unchanged.

To update: `npm pack <package>@<version>`, copy the files listed above and each package's `LICENSE`, and remove the trailing `sourceMappingURL` comment.
