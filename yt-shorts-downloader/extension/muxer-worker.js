'use strict';

let ffmpegCorePromise = null;

async function getFFmpegCore(coreJsUrl, wasmUrl) {
  if (!ffmpegCorePromise) {
    ffmpegCorePromise = (async () => {
      importScripts(coreJsUrl);
      if (typeof createFFmpegCore !== 'function') {
        throw new Error('Bundled ffmpeg-core.js did not expose createFFmpegCore.');
      }
      const configB64 = btoa(JSON.stringify({ wasmURL: wasmUrl }));
      return createFFmpegCore({
        mainScriptUrlOrBlob: `${coreJsUrl}#${configB64}`
      });
    })();
  }
  return ffmpegCorePromise;
}

function safeUnlink(FS, filePath) {
  try {
    FS.unlink(filePath);
  } catch { }
}

self.onmessage = async (event) => {
  const { id, type, payload } = event.data || {};
  if (type !== 'MUX') return;

  const {
    videoBuffer,
    audioBuffer,
    audioExt = 'm4a',
    needsAudioTranscode = false,
    coreJsUrl,
    wasmUrl
  } = payload;

  try {
    self.postMessage({ id, type: 'PROGRESS', progress: 0.05, stage: 'Loading ffmpeg.wasm...' });
    const core = await getFFmpegCore(coreJsUrl, wasmUrl);

    const logs = [];
    core.setLogger(({ message }) => {
      if (message) logs.push(message);
    });
    core.setProgress(({ progress }) => {
      if (Number.isFinite(progress)) {
        const clamped = Math.max(0, Math.min(1, progress));
        self.postMessage({
          id,
          type: 'PROGRESS',
          progress: 0.15 + clamped * 0.8,
          stage: 'Muxing video & audio...'
        });
      }
    });

    const videoFile = 'input_video.mp4';
    const audioFile = `input_audio.${audioExt}`;
    const outputFile = 'output.mp4';

    safeUnlink(core.FS, videoFile);
    safeUnlink(core.FS, audioFile);
    safeUnlink(core.FS, outputFile);

    core.FS.writeFile(videoFile, new Uint8Array(videoBuffer));
    core.FS.writeFile(audioFile, new Uint8Array(audioBuffer));

    self.postMessage({ id, type: 'PROGRESS', progress: 0.15, stage: 'Muxing video & audio...' });

    const args = needsAudioTranscode
      ? [
          '-i', videoFile,
          '-i', audioFile,
          '-c:v', 'copy',
          '-c:a', 'aac',
          '-b:a', '128k',
          '-shortest',
          '-movflags', '+faststart',
          outputFile
        ]
      : [
          '-i', videoFile,
          '-i', audioFile,
          '-c', 'copy',
          '-shortest',
          '-movflags', '+faststart',
          outputFile
        ];

    core.reset();
    const exitCode = core.exec(...args);

    if (exitCode !== 0) {
      const tail = logs.slice(-6).join(' | ');
      throw new Error(`ffmpeg.wasm exited with code ${exitCode}${tail ? `: ${tail}` : ''}`);
    }

    const outputBytes = core.FS.readFile(outputFile);

    safeUnlink(core.FS, videoFile);
    safeUnlink(core.FS, audioFile);
    safeUnlink(core.FS, outputFile);

    const outBuffer = outputBytes.buffer.slice(
      outputBytes.byteOffset,
      outputBytes.byteOffset + outputBytes.byteLength
    );

    self.postMessage(
      { id, type: 'DONE', buffer: outBuffer },
      [outBuffer]
    );
  } catch (err) {
    self.postMessage({
      id,
      type: 'ERROR',
      error: err && err.message ? err.message : 'In-browser muxing failed.'
    });
  }
};
