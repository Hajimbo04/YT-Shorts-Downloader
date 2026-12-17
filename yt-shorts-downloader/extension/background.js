'use strict';

const JOB_STORAGE_KEY = 'ytShortsJob';
const OFFSCREEN_PATH = 'offscreen.html';

let currentJob = null;
let creatingOffscreen = null;

async function persistJob(job) {
  currentJob = job;
  try {
    await chrome.storage.session.set({ [JOB_STORAGE_KEY]: job });
  } catch { }
  updateBadge(job);
  chrome.runtime.sendMessage({ type: 'JOB_STATE_UPDATED', job }).catch(() => {});
}

async function loadJob() {
  if (currentJob) return currentJob;
  try {
    const data = await chrome.storage.session.get(JOB_STORAGE_KEY);
    if (data && data[JOB_STORAGE_KEY]) {
      currentJob = data[JOB_STORAGE_KEY];
    }
  } catch { }
  return currentJob;
}

function updateBadge(job) {
  if (!job) {
    chrome.action.setBadgeText({ text: '' }).catch(() => {});
    return;
  }
  if (job.status === 'running') {
    const pct = typeof job.progress === 'number' ? `${Math.round(job.progress * 100)}%` : '...';
    chrome.action.setBadgeBackgroundColor({ color: '#5865F2' }).catch(() => {});
    chrome.action.setBadgeText({ text: pct }).catch(() => {});
  } else if (job.status === 'done') {
    chrome.action.setBadgeBackgroundColor({ color: '#23A55A' }).catch(() => {});
    chrome.action.setBadgeText({ text: 'OK' }).catch(() => {});
  } else if (job.status === 'error') {
    chrome.action.setBadgeBackgroundColor({ color: '#F23F43' }).catch(() => {});
    chrome.action.setBadgeText({ text: '!' }).catch(() => {});
  } else {
    chrome.action.setBadgeText({ text: '' }).catch(() => {});
  }
}

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  if (chrome.runtime.getContexts) {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    });
    if (existing.length > 0) return;
  }

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['WORKERS'],
    justification: 'Download and mux YouTube Shorts with ffmpeg.wasm in the background.'
  });

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function fetchBufferFromTab(tabId, url) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: async (streamUrl) => {
      try {
        const res = await fetch(streamUrl);
        if (!res.ok) {
          return { ok: false, status: res.status, error: `HTTP ${res.status}` };
        }
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.startsWith('text/')) {
          return { ok: false, status: 403, error: `Unexpected content-type: ${ct}` };
        }
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const chunkSize = 0x8000;
        const parts = [];
        for (let i = 0; i < bytes.length; i += chunkSize) {
          parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
        }
        return { ok: true, base64: btoa(parts.join('')) };
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : 'Tab fetch failed.' };
      }
    },
    args: [url]
  });

  const result = results && results[0] && results[0].result;
  if (!result || !result.ok || !result.base64) {
    throw new Error((result && result.error) || 'YouTube rejected the stream request (HTTP 403).');
  }
  return result.base64;
}

function downloadBlobUrlAndAwait(blobUrl, filename) {
  return new Promise((resolve, reject) => {
    let downloadId = null;

    const cleanup = () => {
      chrome.downloads.onChanged.removeListener(onChanged);
      if (chrome.downloads.onDeterminingFilename) {
        chrome.downloads.onDeterminingFilename.removeListener(onDetermining);
      }
    };

    function onDetermining(item, suggest) {
      if (item.url === blobUrl || (downloadId !== null && item.id === downloadId)) {
        suggest({ filename, conflictAction: 'uniquify' });
      }
    }

    function onChanged(delta) {
      if (delta.id !== downloadId || !delta.state) return;
      if (delta.state.current === 'complete') {
        cleanup();
        resolve(downloadId);
      } else if (delta.state.current === 'interrupted') {
        const reason = (delta.error && delta.error.current) || 'Download interrupted';
        cleanup();
        reject(new Error(`Download failed: ${reason}`));
      }
    }

    if (chrome.downloads.onDeterminingFilename) {
      chrome.downloads.onDeterminingFilename.addListener(onDetermining);
    }
    chrome.downloads.onChanged.addListener(onChanged);

    chrome.downloads.download(
      {
        url: blobUrl,
        filename,
        saveAs: false,
        conflictAction: 'uniquify'
      },
      (id) => {
        if (chrome.runtime.lastError) {
          cleanup();
          reject(new Error(chrome.runtime.lastError.message));
        } else if (typeof id !== 'number') {
          cleanup();
          reject(new Error('Chrome did not start the download.'));
        } else {
          downloadId = id;
        }
      }
    );
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message) return false;

  if (message.type === 'GET_JOB_STATE') {
    loadJob().then((job) => sendResponse({ ok: true, job }));
    return true;
  }

  if (message.type === 'CLEAR_JOB_STATE') {
    persistJob(null).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'START_DOWNLOAD_JOB') {
    const { selection, tabId, cachedSource } = message.payload;
    const jobId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    (async () => {
      try {
        await ensureOffscreenDocument();
        await persistJob({
          jobId,
          videoId: selection.videoId,
          title: selection.title,
          filename: selection.filename,
          qualityLabel: selection.qualityLabel,
          mode: selection.mode,
          status: 'running',
          stage: 'Starting...',
          progress: 0.02,
          error: null,
          updatedAt: Date.now()
        });

        await chrome.runtime.sendMessage({
          type: 'OFFSCREEN_START_JOB',
          payload: { jobId, selection, tabId, cachedSource }
        });

        sendResponse({ ok: true, jobId });
      } catch (err) {
        await persistJob({
          jobId,
          videoId: selection.videoId,
          title: selection.title,
          filename: selection.filename,
          qualityLabel: selection.qualityLabel,
          mode: selection.mode,
          status: 'error',
          stage: 'Error',
          progress: null,
          error: err && err.message ? err.message : 'Failed to start background download.',
          updatedAt: Date.now()
        });
        sendResponse({ ok: false, error: err && err.message ? err.message : 'Start failed.' });
      }
    })();

    return true;
  }

  if (message.type === 'OFFSCREEN_JOB_PROGRESS') {
    loadJob().then((job) => {
      if (!job || job.jobId !== message.jobId) return;
      persistJob({
        ...job,
        status: 'running',
        stage: message.stage,
        progress: message.progress,
        updatedAt: Date.now()
      });
    });
    return false;
  }

  if (message.type === 'OFFSCREEN_JOB_DONE') {
    loadJob().then((job) => {
      if (!job || job.jobId !== message.jobId) return;
      persistJob({
        ...job,
        status: 'done',
        stage: 'Saved!',
        progress: 1,
        error: null,
        updatedAt: Date.now()
      });
    });
    return false;
  }

  if (message.type === 'OFFSCREEN_JOB_ERROR') {
    loadJob().then((job) => {
      if (!job || job.jobId !== message.jobId) return;
      persistJob({
        ...job,
        status: 'error',
        stage: 'Failed',
        progress: null,
        error: message.error,
        updatedAt: Date.now()
      });
    });
    return false;
  }

  if (message.type === 'BG_FETCH_FROM_TAB') {
    fetchBufferFromTab(message.tabId, message.url)
      .then((base64) => sendResponse({ ok: true, base64 }))
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Tab fetch failed.' }));
    return true;
  }

  if (message.type === 'BG_SAVE_BLOB_URL') {
    downloadBlobUrlAndAwait(message.blobUrl, message.filename)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Download failed.' }));
    return true;
  }

  return false;
});
