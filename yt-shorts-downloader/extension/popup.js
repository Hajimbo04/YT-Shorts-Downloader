/**
 * popup.js
 * Slim UI controller for the extension popup.
 * Delegates player fetching to `player-client.js`, stream selection to
 * `extractor.js`, and background download/muxing to `background.js` + `offscreen.js`
 * so closing the popup or switching tabs never aborts an active download.
 */
(function () {
  'use strict';

  const Extractor = window.YTShortsExtractor;
  const PlayerClient = window.YTShortsPlayerClient;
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

  function renderJobState(job) {
    if (!job) return;

    if (job.status === 'running') {
      isBusy = true;
      btnDownload.disabled = true;
      resolutionSelect.disabled = true;
      hide(btnRetry);
      clearFeedback();
      const label =
        activeVideoId && job.videoId !== activeVideoId
          ? `${job.stage} (${job.title})`
          : job.stage;
      setProgress(label, job.progress);
      return;
    }

    isBusy = false;
    resolutionSelect.disabled = false;
    btnDownload.disabled = !currentSelection || !currentSelection.ok;

    if (job.status === 'done') {
      setProgress('Saved!', 1);
      showSuccess(`Saved! ${job.filename}`);
    } else if (job.status === 'error') {
      showError(job.error || 'Download failed. Please try again.');
    }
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

    if (!isBusy) {
      hide(progressWrap);
      hide(btnRetry);
      btnDownload.disabled = false;
    }
  }

  async function handleDownload() {
    if (isBusy || !currentSelection || !currentSelection.ok) return;

    isBusy = true;
    btnDownload.disabled = true;
    resolutionSelect.disabled = true;
    hide(btnRetry);
    clearFeedback();
    setProgress('Starting...', 0.02);

    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'START_DOWNLOAD_JOB',
        payload: {
          selection: currentSelection,
          tabId: activeTabId,
          cachedSource
        }
      });

      if (!resp || !resp.ok) {
        throw new Error((resp && resp.error) || 'Failed to start background download.');
      }
    } catch (err) {
      isBusy = false;
      resolutionSelect.disabled = false;
      btnDownload.disabled = !currentSelection || !currentSelection.ok;
      showError(err && err.message ? err.message : 'Download failed. Please try again.');
    }
  }

  async function init() {
    clearFeedback();
    hide(viewNotShort);
    hide(viewShort);

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const parsed = Extractor.parseShortsUrl(tab && tab.url);

      // Check if a background download is already running or just finished
      const stateResp = await chrome.runtime.sendMessage({ type: 'GET_JOB_STATE' }).catch(() => null);
      const existingJob = stateResp && stateResp.job;

      if (!parsed.isShort) {
        if (existingJob && existingJob.status === 'running') {
          show(viewShort);
          videoTitleEl.textContent = existingJob.title || 'Downloading Short...';
          pillQuality.textContent = `${existingJob.qualityLabel || ''} H.264`.trim();
          show(pillQuality);
          pillMode.textContent = existingJob.mode === 'direct' ? 'Direct MP4' : 'ffmpeg.wasm mux';
          show(pillMode);
          renderJobState(existingJob);
          return;
        }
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

      if (existingJob) {
        if (existingJob.status === 'running' || existingJob.videoId === activeVideoId) {
          renderJobState(existingJob);
        } else {
          // Clear stale badge/state from a different completed Short
          chrome.runtime.sendMessage({ type: 'CLEAR_JOB_STATE' }).catch(() => {});
        }
      }
    } catch (err) {
      show(viewShort);
      videoTitleEl.textContent = activeVideoId ? `Short (${activeVideoId})` : 'YouTube Short';
      showError(err && err.message ? err.message : 'Failed to inspect this tab.');
    }
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === 'JOB_STATE_UPDATED') {
      renderJobState(message.job);
    }
  });

  btnDownload.addEventListener('click', handleDownload);
  btnRetry.addEventListener('click', init);
  resolutionSelect.addEventListener('change', applySelection);

  document.addEventListener('DOMContentLoaded', init);
})();
