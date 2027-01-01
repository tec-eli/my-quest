# Contributing to my-quest

Thanks for your interest. Bug reports, ideas and pull requests are welcome.

## Reporting bugs and ideas

Open an issue with:

- What you did, what you expected and what happened.
- Your my-quest version and operating system.
- A minimal request that reproduces the problem, **without real tokens or passwords**.

Please do not report security vulnerabilities in a public issue. Use **Security → Report a vulnerability** on the GitHub repository instead.

For larger changes, open an issue before writing code so we can agree on the approach.

## Setup

You need [Node.js](https://nodejs.org/) 22.12 or newer.

```bash
npm install
npm start
npm test
```

To try changes without touching your own collections, point the app at another folder:

```powershell
$env:MY_QUEST_DATA_DIR = "$env:TEMP\my-quest-dev"; npm start
```

Press `F12` to open the developer tools. Restart the app after changing files in `src/`; reopening it is also the simplest way to reload the UI.

## Project layout

| Path | Contents |
| --- | --- |
| `src/main.js` | Electron main process: window and IPC handlers |
| `src/preload.cjs` | The only bridge between the UI and the main process |
| `src/http-client.js` | Sends requests: redirects, decompression, limits |
| `src/store.js` | Reads and writes `collections.json` |
| `renderer/app.js` | UI state and rendering |
| `renderer/lib.js` | Pure UI functions, testable without a DOM |
| `test/` | Tests using the Node test runner |

There is no bundler or build step for development.

## Guidelines

- **Keep it light.** Avoid new runtime dependencies and features that need an account or a server.
- **Write in English**: code, comments, UI text and commit messages.
- **Follow the existing style**: ES modules, 2-space indentation, single quotes, semicolons.
- **Add a test** for behavior changes in `src/` or `renderer/lib.js`.
- **Keep the security setup:**
  - `contextIsolation` and `sandbox` stay on, `nodeIntegration` stays off.
  - Render server data as text, never with `innerHTML`.
  - Do not loosen the Content-Security-Policy in `renderer/index.html`.
  - Expose only specific functions in the preload script, never `ipcRenderer` itself.
- **Stay compatible** with existing `collections.json` files.

## Pull requests

1. Fork the repository and create a branch.
2. Make one focused change.
3. Run `npm test` and try the change in the app.
4. Open the pull request explaining what changed and why. Include a screenshot for UI changes.

## Releasing (maintainers)

The [release workflow](.github/workflows/release.yml) builds Windows, macOS and Linux packages.

1. `npm version patch` (or `minor` / `major`), which commits and tags the new version.
2. `git push --follow-tags`.
3. When the workflow finishes, review the draft release on GitHub and publish it.

You can also publish a release from the GitHub UI with a new `v*` tag: the workflow attaches the packages to it when it finishes.

To check the builds without releasing, run the workflow by hand from the **Actions** tab and download its artifacts.

## License

Unless you state otherwise, contributions you submit are licensed under the [Apache License 2.0](LICENSE), as described in section 5 of the license.
