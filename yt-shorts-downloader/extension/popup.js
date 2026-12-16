/**
 * popup.js
 * Slim UI controller for the extension popup.
 * Delegates player fetching to `player-client.js`, stream selection to
 * `extractor.js`, downloading/saving to `downloader.js`, and muxing to `muxer.js`.
 */
(function () {
  'use strict';

  const Extractor = window.YTShortsExtractor;
  const PlayerClient = window.YTShortsPlayerClient;
  const Downloader = window.YTShortsDownloader;
  const Muxer = window.YTShortsMuxer;
  const viewNotShort = document.getElementById('view-not-short');
  const notShortMessage = document.getElementById('not-short-message');
  const viewShort = document.getElementById('view-short');
  const videoTitleEl = document.getElementById('video-title');
  const pillQuality = document.getElementById('pill-quality');
  const pillSize = document.getElementById('pill-size');
  const pillMode = document.getElementById('pill-mode');
  const discordWarning = document.getElementById('discord-warning');
  const resolutionSelect = document.getElementById('resolution-select');
  const progressWrap = document.getElementById('progress-wrap');
  const progressFill = document.getElementById('progress-fill');
  const statusText = document.getElementById('status-text');
  const progressPct = document.getElementById('progress-pct');
  const errorBox = document.getElementById('error-box');
  const successBox = document.getElementById('success-box');
  const btnDownload = document.getElementById('btn-download');
  const btnRetry = document.getElementById('btn-retry');
  let activeTabId = null;
  let activeVideoId = null;
  let cachedPlayerResponse = null;
  let cachedSource = 'unknown';
  let currentSelection = null;
  let isBusy = false;

  const show = (el) => el.classList.remove('hidden');
  const hide = (el) => el.classList.add('hidden');

  function setProgress(text, fraction) {
    show(progressWrap);
    statusText.textContent = text;
    if (fraction === null || fraction === undefined) {
      progressFill.style.width = '';
      progressFill.classList.add('indeterminate');
      progressPct.textContent = '';
    } else {
      const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
      progressFill.classList.remove('indeterminate');
      progressFill.style.width = `${pct}%`;
      progressPct.textContent = `${pct}%`;
    }
  }

  function clearFeedback() {
    hide(errorBox);
    hide(successBox);
    errorBox.textContent = '';
    successBox.textContent = '';
  }

  function showError(message) {
    hide(progressWrap);
    hide(successBox);
    errorBox.textContent = message;
    show(errorBox);
    show(btnRetry);
  }

  function showSuccess(message) {
    hide(errorBox);
    successBox.textContent = message;
    show(successBox);
  }

  function applySelection() {
    clearFeedback();
    hide(discordWarning);

    if (!cachedPlayerResponse) return;

    const selectedRes = resolutionSelect.value;
    const targetHeight = selectedRes === 'auto' ? null : Number(selectedRes);

    const selection = Extractor.selectBestStreams(cachedPlayerResponse, { targetHeight });
    currentSelection = selection;

    if (!selection.ok) {
      videoTitleEl.textContent = cachedPlayerResponse?.videoDetails?.title || 'YouTube Short';
      hide(pillQuality);
      hide(pillSize);
      hide(pillMode);
      btnDownload.disabled = true;
      showError(selection.error || 'YouTube player format changed / unsupported stream.');
      return;
    }

    videoTitleEl.textContent = selection.title;

    pillQuality.textContent = `${selection.qualityLabel} H.264`;
    show(pillQuality);

    pillSize.textContent = Extractor.formatBytes(selection.estimatedBytes);
    show(pillSize);

    pillMode.textContent = selection.mode === 'direct' ? 'Direct MP4' : 'ffmpeg.wasm mux';
    show(pillMode);

    if (selection.exceedsDiscordLimit) {
      show(discordWarning);
    }

    hide(progressWrap);
    hide(btnRetry);
    btnDownload.disabled = false;
  }

  async function handleDownload() {
    if (isBusy || !currentSelection || !currentSelection.ok) return;

    isBusy = true;
    btnDownload.disabled = true;
    resolutionSelect.disabled = true;
    hide(btnRetry);
    clearFeedback();

    try {
      const { mode, videoStream, audioStream, filename, needsAudioTranscode } = currentSelection;

      if (mode === 'direct') {
        setProgress('Processing... (downloading MP4)', 0.05);
        const buffer = await Downloader.fetchBufferWithProgress(videoStream.url, {
          tabId: activeTabId,
          onProgress: (p) => setProgress('Processing... (downloading MP4)', 0.05 + p * 0.85)
        });

        setProgress('Processing... (saving file)', 0.95);
        const blob = new Blob([buffer], { type: 'video/mp4' });
        await Downloader.downloadBlobAndAwait(blob, filename);
      } else {
        let videoPct = 0;
        let audioPct = 0;
        const updateFetchProgress = () => {
          setProgress('Processing... (downloading streams)', videoPct * 0.45 + audioPct * 0.15);
        };

        setProgress('Processing... (downloading streams)', 0.02);
        const [videoBuffer, audioBuffer] = await Promise.all([
          Downloader.fetchBufferWithProgress(videoStream.url, {
            tabId: activeTabId,
            onProgress: (p) => {
              videoPct = p;
              updateFetchProgress();
            }
          }),
          Downloader.fetchBufferWithProgress(audioStream.url, {
            tabId: activeTabId,
            onProgress: (p) => {
              audioPct = p;
              updateFetchProgress();
            }
          })
        ]);

        const audioExt = audioStream.container === 'webm' ? 'webm' : 'm4a';
        const mp4Bytes = await Muxer.muxStreams({
          videoBuffer,
          audioBuffer,
          audioExt,
          needsAudioTranscode,
          onProgress: ({ progress, stage }) => {
            setProgress(`Processing... (${stage})`, 0.6 + progress * 0.34);
          }
        });

        setProgress('Processing... (saving file)', 0.96);
        const blob = new Blob([mp4Bytes], { type: 'video/mp4' });
        await Downloader.downloadBlobAndAwait(blob, filename);
      }

      setProgress('Saved!', 1);
      showSuccess(`Saved! ${filename}`);
    } catch (err) {
      const baseMsg = err && err.message ? err.message : 'Download failed. Please try again.';
      const diag = ` [src=${cachedSource}, mode=${currentSelection?.mode}, itag=${currentSelection?.videoStream?.itag}]`;
      console.error('[YTShorts] download error:', baseMsg + diag);
      showError(baseMsg + diag);
    } finally {
      isBusy = false;
      resolutionSelect.disabled = false;
      btnDownload.disabled = !currentSelection || !currentSelection.ok;
    }
  }

  async function init() {
    clearFeedback();
    hide(viewNotShort);
    hide(viewShort);

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const parsed = Extractor.parseShortsUrl(tab && tab.url);

      if (!parsed.isShort) {
        notShortMessage.textContent = parsed.reason || 'Open a YouTube Short to download';
        show(viewNotShort);
        return;
      }

      activeTabId = tab.id;
      activeVideoId = parsed.videoId;
      show(viewShort);
      btnDownload.disabled = true;
      setProgress('Extracting...', null);

      const extracted = await PlayerClient.extractPlayerResponse(activeTabId, activeVideoId);
      cachedPlayerResponse = extracted.playerResponse;
      cachedSource = extracted.source;
      applySelection();
    } catch (err) {
      show(viewShort);
      videoTitleEl.textContent = activeVideoId ? `Short (${activeVideoId})` : 'YouTube Short';
      showError(err && err.message ? err.message : 'Failed to inspect this tab.');
    }
  }

  btnDownload.addEventListener('click', handleDownload);
  btnRetry.addEventListener('click', init);
  resolutionSelect.addEventListener('change', applySelection);

  document.addEventListener('DOMContentLoaded', init);
})();
