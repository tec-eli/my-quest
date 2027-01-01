# my-quest

A lightweight desktop HTTP client. Send requests, organize them in collections, and keep everything on your own machine.

![my-quest showing a collection, a GET request and its formatted JSON response](docs/screenshot.png)

## Why my-quest?

Postman and similar tools have grown into full platforms. my-quest only does the everyday job:

- **No account** and no sign-in.
- **No cloud sync** and **no telemetry**. The only requests it makes are the ones you send.
- **No runtime dependencies** besides Electron, and a codebase small enough to read in one sitting.
- **Plain JSON storage** that you can back up or inspect.

It is built with Electron, so the download is about 100 MB. "Lightweight" refers to what it does and what it asks of you.

## Features

- GET, POST, PUT, PATCH, DELETE, HEAD and OPTIONS
- Query parameters, headers, and Bearer or Basic authentication
- JSON, text and urlencoded form bodies
- Collections, tabs and saved responses
- Formatted JSON, image preview, and "save to file" for any response
- No CORS restrictions
- Light and dark theme, following your system

## Download

Get the latest version from the [Releases](../../releases) page (Windows x64):

| File | Use it when |
| --- | --- |
| `my-quest-setup-x.y.z.exe` | You want it installed, with shortcuts |
| `my-quest-portable-x.y.z.exe` | You want to run it without installing |

The executables are not code-signed yet, so Windows SmartScreen may show "Windows protected your PC". Click **More info → Run anyway**, or [run it from source](#development).

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+Enter` | Send request |
| `Ctrl+S` | Save request |
| `Ctrl+Shift+S` | Save as a new request |
| `Ctrl+T` | New tab |
| `Ctrl+W` | Close tab |
| `F12` | Developer tools |

## Your data and security

Collections and saved responses are stored in `collections.json`:

- Installed or portable app: `%APPDATA%\my-quest\data\`
- Running from source: `data/` inside the project folder (ignored by git)

Set the `MY_QUEST_DATA_DIR` environment variable to use another folder.

> [!WARNING]
> Tokens, passwords, headers and saved responses are stored as **plain text**. Do not share or commit that file.

When a redirect points to another origin, `Authorization`, `Proxy-Authorization` and `Cookie` headers are removed. Other custom headers, such as `X-API-Key`, are still sent.

## Development

You need [Node.js](https://nodejs.org/) 22.12 or newer.

```bash
git clone https://github.com/tec-eli/my-quest.git
cd my-quest
npm install
npm start
```

| Command | What it does |
| --- | --- |
| `npm start` | Runs the app |
| `npm test` | Runs the tests |
| `npm run dist` | Builds the Windows installer and portable executable into `dist/` |

On Windows you can also double-click `my-quest.cmd`, which installs the dependencies the first time and opens the app.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the project layout and guidelines.

## License

[Apache License 2.0](LICENSE)
