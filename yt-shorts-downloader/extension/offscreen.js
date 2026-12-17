(function () {
  'use strict';

  const Muxer = window.YTShortsMuxer;

  async function fetchBufferInOffscreen(url, onProgress) {
    const response = await fetch(url);
    if (!response.ok) {
      const err = new Error(`Stream download failed (HTTP ${response.status}).`);
      err.status = response.status;
      throw err;
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType.startsWith('text/')) {
      const err = new Error(`Unexpected response type (${contentType}).`);
      err.status = 403;
      throw err;
    }

    const total = Number(response.headers.get('content-length')) || 0;
    if (!response.body) {
      const buf = await response.arrayBuffer();
      if (buf.byteLength < 1024) {
        throw new Error('Downloaded stream was empty or truncated.');
      }
      if (onProgress) onProgress(1);
      return buf;
    }

    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      if (onProgress && total > 0) {
        onProgress(Math.min(1, received / total));
      }
    }

    if (received < 1024) {
      throw new Error('Downloaded stream was empty or truncated.');
    }

    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (onProgress) onProgress(1);
    return merged.buffer;
  }

  async function fetchBufferWithFallback(url, { tabId = null, onProgress }) {
    try {
      return await fetchBufferInOffscreen(url, onProgress);
    } catch (err) {
      if (tabId !== null) {
        if (onProgress) onProgress(0.25);
        const resp = await chrome.runtime.sendMessage({
          type: 'BG_FETCH_FROM_TAB',
          tabId,
          url
        });
        if (!resp || !resp.ok || !resp.base64) {
          throw new Error((resp && resp.error) || err.message || 'Stream fetch failed.');
        }
        const binary = atob(resp.base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        if (onProgress) onProgress(1);
        return bytes.buffer;
      }
      throw err;
    }
  }

  function sendProgress(jobId, stage, progress) {
    chrome.runtime.sendMessage({
      type: 'OFFSCREEN_JOB_PROGRESS',
      jobId,
      stage,
      progress
    }).catch(() => {});
  }

  async function runJob({ jobId, selection, tabId, cachedSource }) {
    const { mode, videoStream, audioStream, filename, needsAudioTranscode } = selection;

    try {
      let finalBlob;

      if (mode === 'direct') {
        sendProgress(jobId, 'Processing... (downloading MP4)', 0.05);
        const buffer = await fetchBufferWithFallback(videoStream.url, {
          tabId,
          onProgress: (p) => sendProgress(jobId, 'Processing... (downloading MP4)', 0.05 + p * 0.85)
        });
        finalBlob = new Blob([buffer], { type: 'video/mp4' });
      } else {
        let videoPct = 0;
        let audioPct = 0;
        const updateFetchProgress = () => {
          sendProgress(jobId, 'Processing... (downloading streams)', videoPct * 0.45 + audioPct * 0.15);
        };

        sendProgress(jobId, 'Processing... (downloading streams)', 0.02);
        const [videoBuffer, audioBuffer] = await Promise.all([
          fetchBufferWithFallback(videoStream.url, {
            tabId,
            onProgress: (p) => {
              videoPct = p;
              updateFetchProgress();
            }
          }),
          fetchBufferWithFallback(audioStream.url, {
            tabId,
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
            sendProgress(jobId, `Processing... (${stage})`, 0.6 + progress * 0.34);
          }
        });
        finalBlob = new Blob([mp4Bytes], { type: 'video/mp4' });
      }

      sendProgress(jobId, 'Processing... (saving file)', 0.96);
      const blobUrl = URL.createObjectURL(finalBlob);
      const safetyTimer = setTimeout(() => URL.revokeObjectURL(blobUrl), 120_000);
      const saveRes = await chrome.runtime.sendMessage({
        type: 'BG_SAVE_BLOB_URL',
        jobId,
        blobUrl,
        filename
      });

      clearTimeout(safetyTimer);
      URL.revokeObjectURL(blobUrl);

      if (!saveRes || !saveRes.ok) {
        throw new Error((saveRes && saveRes.error) || 'Failed to save MP4.');
      }

      chrome.runtime.sendMessage({
        type: 'OFFSCREEN_JOB_DONE',
        jobId,
        filename
      }).catch(() => {});
    } catch (err) {
      const baseMsg = err && err.message ? err.message : 'Download failed. Please try again.';
      const diag = ` [src=${cachedSource}, mode=${mode}, itag=${videoStream?.itag}]`;
      chrome.runtime.sendMessage({
        type: 'OFFSCREEN_JOB_ERROR',
        jobId,
        error: baseMsg + diag
      }).catch(() => {});
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message) return false;
    if (message.type === 'OFFSCREEN_START_JOB') {
      runJob(message.payload);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });
})();
