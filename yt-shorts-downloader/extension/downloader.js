(function (root) {
  'use strict';

  async function fetchBufferInExtension(url, onProgress) {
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
      throw new Error(
        (result && result.error) || 'YouTube rejected the stream request (HTTP 403).'
      );
    }

    const binary = atob(result.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  /**
   * Fetches stream bytes with progress, falling back to the active tab if needed.
   * @param {string} url
   * @param {{ tabId?: number | null, onProgress?: (fraction: number) => void }} [options]
   * @returns {Promise<ArrayBuffer>}
   */
  async function fetchBufferWithProgress(url, options) {
    const { tabId = null, onProgress } = options || {};
    try {
      return await fetchBufferInExtension(url, onProgress);
    } catch (err) {
      if (tabId !== null) {
        if (onProgress) onProgress(0.25);
        const buf = await fetchBufferFromTab(tabId, url);
        if (onProgress) onProgress(1);
        return buf;
      }
      throw err;
    }
  }

  function downloadBlobAndAwait(blob, filename) {
    return new Promise((resolve, reject) => {
      const blobUrl = URL.createObjectURL(blob);
      let downloadId = null;

      const cleanup = () => {
        chrome.downloads.onChanged.removeListener(onChanged);
        if (chrome.downloads.onDeterminingFilename) {
          chrome.downloads.onDeterminingFilename.removeListener(onDetermining);
        }
        setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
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

  root.YTShortsDownloader = {
    fetchBufferWithProgress,
    downloadBlobAndAwait
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
