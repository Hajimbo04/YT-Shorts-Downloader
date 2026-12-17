# Test Cases & Verification Steps — YT Shorts Downloader for Discord

This document defines the automated and manual test cases to verify all functional and non-functional requirements from the PRD.

---

## 1. Automated Verification (Unit & WASM Smoke Tests)

### Command
Run from the repository root (requires Node.js 18+, zero external dependencies):
```bash
node --test tests/extractor.test.js
```

### Automated Test Coverage
| ID | Test Area | What It Verifies | Expected Result |
|----|-----------|------------------|-----------------|
| **AT-01** | URL Detection (`parseShortsUrl`) | Accepts `www.youtube.com/shorts/<11-char>`, `m.youtube.com/shorts/<id>`, bare `youtube.com/shorts/<id>`, trailing slashes, and query params. | `isShort: true`, exact `videoId` extracted. |
| **AT-02** | Non-Short Rejection | Rejects YouTube home, `/watch?v=...`, `/shorts/` without ID, malformed IDs, `chrome://`, and third-party domains. | `isShort: false`, `videoId: null`, non-empty `reason`. |
| **AT-03** | Filename Sanitization | Strips OS-illegal characters (`<>:"/\|?*`), avoids Windows reserved names (`CON`, `NUL`, etc.), caps length, and appends `.mp4`. | Clean, valid `.mp4` filename. |
| **AT-04** | Codec Detection | Correctly identifies H.264 MP4 (`avc1`), rejects VP9/AV1 video, distinguishes AAC (`mp4a`) vs Opus (`webm`) audio. | Accurate boolean flags. |
| **AT-05** | Combined Stream Preference | Prefers combined H.264 `.mp4` under 10 MB (`mode: 'direct'`) over adaptive streams by default. | `mode === 'direct'`, `exceedsDiscordLimit === false`. |
| **AT-06** | `ffmpeg.wasm` Mux Fallback | Falls back to best-fit adaptive H.264 video + AAC audio (`mode: 'mux'`) when combined stream exceeds 10 MB or is absent. | `mode === 'mux'`, `needsAudioTranscode === false`. |
| **AT-07** | Opus Audio Transcode Flag | When only WebM/Opus audio exists alongside H.264 video, flags `needsAudioTranscode: true` for AAC conversion. | `mode === 'mux'`, `needsAudioTranscode === true`. |
| **AT-08** | >10 MB Discord Limit Warning | When all H.264 options exceed 10 MB, selects the smallest H.264 option and flags `exceedsDiscordLimit: true`. | Smallest H.264 chosen, warning flag set. |
| **AT-09** | Error Handling | Returns structured errors for ciphered streams (`CIPHERED_STREAM`), unplayable status (`UNPLAYABLE`), and null payloads (`NO_PLAYER_DATA`). | `ok: false` with clear user-facing error message. |
| **AT-10** | Manifest V3 & Asset Integrity | Validates `manifest_version: 3`, required permissions (`activeTab`, `scripting`, `downloads`), `'wasm-unsafe-eval'` CSP, and all bundled files including `lib/ffmpeg.wasm`. | All files exist and are non-empty. |
| **AT-11** | Bundled `ffmpeg.wasm` Execution | Instantiates `extension/lib/ffmpeg-core.js` + `extension/lib/ffmpeg.wasm` and executes `ffmpeg -version`. | Exit code `0` and `ffmpeg version` printed. |

---

## 2. Manual End-to-End Test Cases (Chrome Browser)

### Setup (Chrome Developer Mode)
1. Open Chrome and go to `chrome://extensions/`.
2. Toggle **Developer mode** ON (top right).
3. Click **Load unpacked** and select the `extension/` folder.
4. Confirm the extension loads with **zero errors** (no red "Errors" button on the card) and displays its icon in the toolbar.

### Manual Test Matrix

| ID | Scenario | Steps | Expected Result |
|----|----------|-------|-----------------|
| **TC-01** | Non-YouTube Tab | 1. Open `https://example.com` or `chrome://newtab`.<br>2. Click the extension toolbar icon. | Popup displays `"Open a YouTube Shorts page to download."` and no download button is active. |
| **TC-02** | Regular YouTube Video (Non-Short) | 1. Open any regular video (`youtube.com/watch?v=...`).<br>2. Click the extension icon. | Popup displays `"This YouTube page is not a Short. Navigate to youtube.com/shorts/..."`. |
| **TC-03** | Direct MP4 Download (Short ≤ 10 MB) | 1. Open a short (10–30s) YouTube Short (`youtube.com/shorts/<id>`).<br>2. Click the extension icon.<br>3. Observe metadata pills (`360p/720p H.264`, size, `Direct MP4`).<br>4. Click **Download MP4**. | Status transitions: **Extracting...** → **Processing...** → **Saved!**. File `<title>.mp4` appears in Chrome Downloads and plays with audio locally. |
| **TC-04** | In-Browser `ffmpeg.wasm` Muxing | 1. On a YouTube Short, open the popup.<br>2. Select **480p** or **720p** from the **Resolution** dropdown.<br>3. Verify pill updates to `ffmpeg.wasm mux` and the chosen resolution.<br>4. Click **Download MP4**. | Popup shows stream download progress + `ffmpeg.wasm` muxing progress without freezing the UI, then **Saved!**. Output `.mp4` has both video and synchronized audio. |
| **TC-05** | YouTube SPA Navigation (Scrolling Shorts) | 1. Open a YouTube Short.<br>2. Scroll down to the next 2–3 Shorts in the feed (URL changes without full page reload).<br>3. Click the extension icon. | Popup extracts the **currently visible** Short's title and video ID—not the first Short loaded. |
| **TC-06** | Discord Native Embed Verification | 1. Take the downloaded `.mp4` from **TC-03** and **TC-04**.<br>2. Drag and drop each file into a Discord channel or DM. | File uploads without Nitro (if ≤ 10 MB) and renders as an **inline playable video embed** with working audio (not a generic file attachment). |
| **TC-07** | Special Characters in Video Title | 1. Open a Short whose title contains emojis, `#shorts`, `:`, `/`, `?`, or quotes.<br>2. Click **Download MP4**. | Chrome saves the file cleanly without filename errors or broken extensions; filename ends with `.mp4`. |
| **TC-08** | Large Short (> 10 MB) Warning | 1. Open a ~60s high-bitrate Short where the selected stream exceeds 10 MB (or toggle HQ mux on a long Short). | Yellow warning banner appears: *"Estimated size exceeds Discord's 10 MB standard limit. It may require Nitro to upload."* Download still works if user clicks **Download MP4**. |
| **TC-09** | Error Recovery & Retry | 1. Disconnect network (or enable DevTools Offline mode) while on a Shorts page.<br>2. Click **Download MP4**.<br>3. Reconnect network and click **Retry**. | Error notice appears cleanly with a **Retry** button; clicking **Retry** re-extracts and allows downloading once online. |
| **TC-10** | CSP & Offline Self-Containment | 1. Open DevTools on the extension popup (right-click popup → **Inspect**).<br>2. Check Console and Network tabs during **TC-04** (`ffmpeg.wasm` mux). | Zero CSP violations. Zero requests to external CDNs (`unpkg`, `jsdelivr`, etc.) or third-party downloader APIs—only local `chrome-extension://` assets and `youtube.com` / `googlevideo.com`. |
| **TC-11** | Background Download Persistence | 1. Start a `720p (HD · ffmpeg.wasm)` download on a Short.<br>2. Immediately click outside the popup or switch to another tab.<br>3. Observe the extension toolbar badge and reopen the popup. | Download & muxing continue in the background; toolbar badge shows `%` → `OK`, file saves as `<title>.mp4`, and reopening the popup shows live progress or `Saved!`. |

---

## 3. Release Packaging Verification (Milestone v0.4)

To verify the extension is ready for GitHub sharing:
1. Run `node --test tests/extractor.test.js` and verify 100% pass rate.
2. Confirm `extension/` contains no `node_modules/`, `.env`, or temp files.
3. Zip the `extension/` folder (e.g., `yt-shorts-downloader-v0.4.0.zip`) and test loading the unzipped folder on a fresh Chrome profile.
