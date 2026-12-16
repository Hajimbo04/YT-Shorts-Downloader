(function (root) {
  'use strict';

  let workerInstance = null;
  let nextJobId = 1;

  function getWorker() {
    if (!workerInstance) {
      const workerUrl = chrome.runtime.getURL('muxer-worker.js');
      workerInstance = new Worker(workerUrl);
    }
    return workerInstance;
  }

  /**
   * Muxes separate video & audio ArrayBuffers into a single MP4 Uint8Array.
   *
   * @param {object} params
   * @param {ArrayBuffer} params.videoBuffer
   * @param {ArrayBuffer} params.audioBuffer
   * @param {string} [params.audioExt='m4a']
   * @param {boolean} [params.needsAudioTranscode=false]
   * @param {(info: { progress: number, stage: string }) => void} [params.onProgress]
   * @returns {Promise<Uint8Array>}
   */
  function muxStreams({
    videoBuffer,
    audioBuffer,
    audioExt = 'm4a',
    needsAudioTranscode = false,
    onProgress
  }) {
    return new Promise((resolve, reject) => {
      const worker = getWorker();
      const id = nextJobId++;

      const handleMessage = (event) => {
        const msg = event.data || {};
        if (msg.id !== id) return;

        if (msg.type === 'PROGRESS') {
          if (typeof onProgress === 'function') {
            onProgress({ progress: msg.progress, stage: msg.stage });
          }
          return;
        }

        cleanup();
        if (msg.type === 'DONE') {
          resolve(new Uint8Array(msg.buffer));
        } else {
          reject(new Error(msg.error || 'Muxing failed.'));
        }
      };

      const handleError = (err) => {
        cleanup();
        if (workerInstance) {
          workerInstance.terminate();
          workerInstance = null;
        }
        reject(new Error(err && err.message ? err.message : 'Muxer worker crashed.'));
      };

      function cleanup() {
        worker.removeEventListener('message', handleMessage);
        worker.removeEventListener('error', handleError);
      }

      worker.addEventListener('message', handleMessage);
      worker.addEventListener('error', handleError);

      worker.postMessage(
        {
          id,
          type: 'MUX',
          payload: {
            videoBuffer,
            audioBuffer,
            audioExt,
            needsAudioTranscode,
            coreJsUrl: chrome.runtime.getURL('lib/ffmpeg-core.js'),
            wasmUrl: chrome.runtime.getURL('lib/ffmpeg.wasm')
          }
        },
        [videoBuffer, audioBuffer]
      );
    });
  }

  function terminate() {
    if (workerInstance) {
      workerInstance.terminate();
      workerInstance = null;
    }
  }

  root.YTShortsMuxer = { muxStreams, terminate };
})(typeof globalThis !== 'undefined' ? globalThis : this);
