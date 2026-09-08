# electron-app

An Electron application with Vue

## Recommended IDE Setup

- [VSCode](https://code.visualstudio.com/) + [ESLint](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint) + [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode) + [Volar](https://marketplace.visualstudio.com/items?itemName=Vue.volar)

## Project Setup

### Install

```bash
$ npm install
```

### Binaries (required, not in git)

The app spawns `yt-dlp` and `ffmpeg` from `resources/`. They are excluded from
the repo because of their size — put them there manually before running:

| File | Where to get it |
| --- | --- |
| `resources/yt-dlp.exe` | https://github.com/yt-dlp/yt-dlp/releases (`yt-dlp.exe`) |
| `resources/yt-dlp_macos` | same release page (only for `build:mac`) |
| `resources/ffmpeg.exe` | https://www.gyan.dev/ffmpeg/builds/ (`ffmpeg-release-essentials`, take `bin/ffmpeg.exe`) |

### Development

```bash
$ npm run dev
```

### Build

```bash
# For windows
$ npm run build:win

# For macOS
$ npm run build:mac

# For Linux
$ npm run build:linux
```
