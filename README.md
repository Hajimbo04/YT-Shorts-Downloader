# YT Shorts Downloader for Discord

Chrome Extension (Manifest V3) for downloading YouTube Shorts as Discord-ready H.264 `.mp4` files directly in the browser. No Python, no local server, and no external APIs.

> **Status:** Verified working as of **16 Dec 2026**

## Features
- **100% Browser-Only**: Load the `extension/` folder in Chrome Developer Mode.
- **Discord-Sized H.264 MP4**: Automatically targets `<= 10 MB` in H.264 `.mp4` for native Discord embedding.
- **Resolution Selector**: Choose `Auto (Discord <= 10 MB)`, `720p`, `480p`, or `360p`.
- **In-Browser `ffmpeg.wasm` Muxing**: Merges adaptive H.264 video + AAC/Opus audio inside a Web Worker with `-movflags +faststart` when needed.
- **Clean Filenames**: Saves directly to your Downloads folder as `<sanitized_title>.mp4`.

## Installation

### Option 1: Download Release (Recommended)
1. Go to the [Releases](../../releases) page and download the latest `yt-shorts-downloader-v*.zip`.
2. Extract the `.zip` file to a folder on your computer.
3. Open `chrome://extensions/` in Chrome.
4. Enable **Developer mode** (top-right).
5. Click **Load unpacked** and select the extracted folder.

### Option 2: From Source
1. Clone or download this repository.
2. Open `chrome://extensions/` in Chrome.
3. Enable **Developer mode** (top-right).
4. Click **Load unpacked** and select `yt-shorts-downloader/extension/`.

## Usage
1. Open any YouTube Short (`https://www.youtube.com/shorts/<id>`).
2. Click the **YT Shorts Downloader** toolbar icon.
3. Pick a resolution (or keep `Auto (Discord <= 10 MB)`).
4. Click **Download MP4**.

## Project Structure
```text
yt-shorts-downloader/
├── extension/
│   ├── manifest.json       # MV3 config, permissions, and CSP
│   ├── rules.json          # DNR rule for extension Innertube requests
│   ├── popup.html          # Popup UI markup
│   ├── popup.css           # Popup styling
│   ├── popup.js            # Popup controller
│   ├── player-client.js    # Innertube + live player extraction
│   ├── content.js          # DOM / same-origin HTML fallback
│   ├── extractor.js        # Stream parsing & Discord-fit selection
│   ├── downloader.js       # Stream fetching & chrome.downloads saving
│   ├── muxer.js            # Web Worker client for ffmpeg.wasm
│   ├── muxer-worker.js     # ffmpeg.wasm muxing worker
│   ├── icons/              # Extension icons (16, 48, 128)
│   └── lib/                # Bundled ffmpeg-core.js and ffmpeg.wasm
├── tests/
│   └── extractor.test.js   # Unit & ffmpeg.wasm smoke tests
├── TEST_CASES.md           # Test matrix and manual verification steps
└── README.md
```

## Tests
Requires Node.js 18+ (no dependencies to install):

```bash
node --test yt-shorts-downloader/tests/extractor.test.js
```

See [TEST_CASES.md](./yt-shorts-downloader/TEST_CASES.md) for the full test matrix and manual verification steps.
