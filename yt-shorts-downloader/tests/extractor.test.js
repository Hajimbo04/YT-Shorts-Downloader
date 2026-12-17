'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Extractor = require('../extension/extractor.js');

const EXT_DIR = path.resolve(__dirname, '../extension');

test('parseShortsUrl: accepts standard, mobile, bare, and query-param Shorts URLs', () => {
  const validUrls = [
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ/', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/shorts/abc_123-XYZ', 'abc_123-XYZ'],
    ['https://youtube.com/shorts/0123456789A?si=test', '0123456789A']
  ];

  for (const [url, expectedId] of validUrls) {
    const res = Extractor.parseShortsUrl(url);
    assert.equal(res.isShort, true, `Expected valid Short for ${url}`);
    assert.equal(res.videoId, expectedId);
  }
});

test('parseShortsUrl: rejects non-Shorts YouTube pages and other domains', () => {
  const invalidUrls = [
    '',
    null,
    'not-a-url',
    'https://www.youtube.com/',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/shorts/',
    'https://www.youtube.com/shorts/shortid', // too short (<11 chars)
    'https://vimeo.com/shorts/dQw4w9WgXcQ',
    'chrome://extensions/'
  ];

  for (const url of invalidUrls) {
    const res = Extractor.parseShortsUrl(url);
    assert.equal(res.isShort, false, `Expected non-Short for ${url}`);
    assert.equal(res.videoId, null);
    assert.ok(res.reason && res.reason.length > 0);
  }
});

test('sanitizeFilename: strips illegal OS characters and produces .mp4', () => {
  assert.equal(
    Extractor.sanitizeFilename('Epic: Cat/Dog? "Win" <2026> | *Best*'),
    'Epic CatDog Win 2026 Best.mp4'
  );
  assert.equal(Extractor.sanitizeFilename('   ...   ', 'abc12345678'), 'youtube-short-abc12345678.mp4');
  assert.equal(Extractor.sanitizeFilename('CON', 'abc12345678'), 'CON_video.mp4');

  const longTitle = 'A'.repeat(120);
  const sanitized = Extractor.sanitizeFilename(longTitle);
  assert.ok(sanitized.endsWith('.mp4'));
  assert.ok(sanitized.length <= 84);
});

test('MIME and codec helpers identify H.264 MP4 and AAC MP4 accurately', () => {
  assert.equal(
    Extractor.isH264Mp4Video({ mimeType: 'video/mp4; codecs="avc1.64001F, mp4a.40.2"' }),
    true
  );
  assert.equal(
    Extractor.isH264Mp4Video({ mimeType: 'video/webm; codecs="vp9"' }),
    false
  );
  assert.equal(
    Extractor.isH264Mp4Video({ mimeType: 'video/mp4; codecs="av01.0.04M.08"' }),
    false
  );
  assert.equal(
    Extractor.isAacMp4Audio({ mimeType: 'audio/mp4; codecs="mp4a.40.2"' }),
    true
  );
  assert.equal(
    Extractor.isAacMp4Audio({ mimeType: 'audio/webm; codecs="opus"' }),
    false
  );
  assert.equal(
    Extractor.isSupportedAudio({ mimeType: 'audio/webm; codecs="opus"' }),
    true
  );
});

function makeMockPlayerResponse({ formats = [], adaptiveFormats = [], lengthSeconds = '30', status = 'OK' } = {}) {
  return {
    playabilityStatus: { status },
    videoDetails: {
      videoId: 'dQw4w9WgXcQ',
      title: 'Sample Short #shorts',
      author: 'TestChannel',
      lengthSeconds
    },
    streamingData: {
      formats,
      adaptiveFormats
    }
  };
}

test('selectBestStreams: prefers combined H.264 MP4 under 10 MB (direct mode)', () => {
  const payload = makeMockPlayerResponse({
    formats: [
      {
        itag: 18,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=18',
        mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
        width: 360,
        height: 640,
        qualityLabel: '360p',
        contentLength: String(3 * 1024 * 1024) // 3 MB
      }
    ],
    adaptiveFormats: [
      {
        itag: 137,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=137',
        mimeType: 'video/mp4; codecs="avc1.640028"',
        width: 1080,
        height: 1920,
        qualityLabel: '1080p',
        contentLength: String(7 * 1024 * 1024)
      },
      {
        itag: 140,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=140',
        mimeType: 'audio/mp4; codecs="mp4a.40.2"',
        bitrate: 128000,
        contentLength: String(500 * 1024)
      }
    ]
  });

  const res = Extractor.selectBestStreams(payload);
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'direct');
  assert.equal(res.videoStream.itag, 18);
  assert.equal(res.audioStream, null);
  assert.equal(res.exceedsDiscordLimit, false);
  assert.equal(res.filename, 'Sample Short #shorts.mp4');
});

test('selectBestStreams: falls back to adaptive H.264 + AAC mux when no combined stream fits under 10 MB', () => {
  const payload = makeMockPlayerResponse({
    formats: [
      {
        itag: 22,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=22',
        mimeType: 'video/mp4; codecs="avc1.64001F, mp4a.40.2"',
        width: 720,
        height: 1280,
        qualityLabel: '720p',
        contentLength: String(14 * 1024 * 1024)
      }
    ],
    adaptiveFormats: [
      {
        itag: 137,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=137',
        mimeType: 'video/mp4; codecs="avc1.640028"',
        width: 1080,
        height: 1920,
        qualityLabel: '1080p',
        contentLength: String(12 * 1024 * 1024)
      },
      {
        itag: 136,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=136',
        mimeType: 'video/mp4; codecs="avc1.4d401f"',
        width: 720,
        height: 1280,
        qualityLabel: '720p',
        contentLength: String(6 * 1024 * 1024)
      },
      {
        itag: 140,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=140',
        mimeType: 'audio/mp4; codecs="mp4a.40.2"',
        bitrate: 128000,
        contentLength: String(500 * 1024)
      }
    ]
  });

  const res = Extractor.selectBestStreams(payload);
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'mux');
  assert.equal(res.videoStream.itag, 136);
  assert.equal(res.audioStream.itag, 140);
  assert.equal(res.needsAudioTranscode, false);
  assert.equal(res.exceedsDiscordLimit, false);
});

test('selectBestStreams: flags needsAudioTranscode when only WebM/Opus audio is available', () => {
  const payload = makeMockPlayerResponse({
    formats: [],
    adaptiveFormats: [
      {
        itag: 135,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=135',
        mimeType: 'video/mp4; codecs="avc1.4d401e"',
        width: 480,
        height: 854,
        qualityLabel: '480p',
        contentLength: String(4 * 1024 * 1024)
      },
      {
        itag: 251,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=251',
        mimeType: 'audio/webm; codecs="opus"',
        bitrate: 128000,
        contentLength: String(400 * 1024)
      }
    ]
  });

  const res = Extractor.selectBestStreams(payload);
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'mux');
  assert.equal(res.needsAudioTranscode, true);
});

test('selectBestStreams: picks smallest H.264 stream and sets exceedsDiscordLimit when all exceed 10 MB', () => {
  const payload = makeMockPlayerResponse({
    formats: [
      {
        itag: 22,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=22',
        mimeType: 'video/mp4; codecs="avc1.64001F, mp4a.40.2"',
        height: 720,
        qualityLabel: '720p',
        contentLength: String(15 * 1024 * 1024)
      }
    ],
    adaptiveFormats: [
      {
        itag: 135,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=135',
        mimeType: 'video/mp4; codecs="avc1.4d401e"',
        height: 480,
        qualityLabel: '480p',
        contentLength: String(11 * 1024 * 1024)
      },
      {
        itag: 140,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=140',
        mimeType: 'audio/mp4; codecs="mp4a.40.2"',
        bitrate: 128000,
        contentLength: String(600 * 1024)
      }
    ]
  });

  const res = Extractor.selectBestStreams(payload);
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'mux');
  assert.equal(res.videoStream.itag, 135);
  assert.equal(res.exceedsDiscordLimit, true);
});

test('selectBestStreams: respects explicit targetHeight (360, 480, 720) on vertical Shorts', () => {
  const payload = makeMockPlayerResponse({
    formats: [
      {
        itag: 18,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=18',
        mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
        width: 360,
        height: 640,
        qualityLabel: '360p',
        contentLength: String(1.5 * 1024 * 1024)
      }
    ],
    adaptiveFormats: [
      {
        itag: 136,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=136',
        mimeType: 'video/mp4; codecs="avc1.4d401f"',
        width: 720,
        height: 1280,
        qualityLabel: '720p',
        contentLength: String(5 * 1024 * 1024)
      },
      {
        itag: 135,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=135',
        mimeType: 'video/mp4; codecs="avc1.4d401e"',
        width: 480,
        height: 854,
        qualityLabel: '480p',
        contentLength: String(3 * 1024 * 1024)
      },
      {
        itag: 140,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=140',
        mimeType: 'audio/mp4; codecs="mp4a.40.2"',
        bitrate: 128000,
        contentLength: String(400 * 1024)
      }
    ]
  });

  const res720 = Extractor.selectBestStreams(payload, { targetHeight: 720 });
  assert.equal(res720.ok, true);
  assert.equal(res720.mode, 'mux');
  assert.equal(res720.videoStream.itag, 136);
  assert.equal(res720.qualityLabel, '720p');

  const res480 = Extractor.selectBestStreams(payload, { targetHeight: 480 });
  assert.equal(res480.ok, true);
  assert.equal(res480.mode, 'mux');
  assert.equal(res480.videoStream.itag, 135);
  assert.equal(res480.qualityLabel, '480p');

  const res360 = Extractor.selectBestStreams(payload, { targetHeight: 360 });
  assert.equal(res360.ok, true);
  assert.equal(res360.mode, 'direct');
  assert.equal(res360.videoStream.itag, 18);
});

test('selectBestStreams: returns clear errors for ciphered, missing, or unplayable payloads', () => {
  const ciphered = makeMockPlayerResponse({
    formats: [
      {
        itag: 18,
        signatureCipher: 's=abc&sp=sig&url=https%3A%2F%2Fexample.com',
        mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"'
      }
    ]
  });
  const resCipher = Extractor.selectBestStreams(ciphered);
  assert.equal(resCipher.ok, false);
  assert.equal(resCipher.code, 'CIPHERED_STREAM');
  assert.match(resCipher.error, /unsupported stream/i);

  const unplayable = makeMockPlayerResponse({ status: 'LOGIN_REQUIRED' });
  const resUnplayable = Extractor.selectBestStreams(unplayable);
  assert.equal(resUnplayable.ok, false);
  assert.equal(resUnplayable.code, 'UNPLAYABLE');

  const noData = Extractor.selectBestStreams(null);
  assert.equal(noData.ok, false);
  assert.equal(noData.code, 'NO_PLAYER_DATA');
});

test('manifest.json is valid MV3 with required permissions, CSP, and existing referenced files', () => {
  const manifestPath = path.join(EXT_DIR, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes('activeTab'));
  assert.ok(manifest.permissions.includes('scripting'));
  assert.ok(manifest.permissions.includes('downloads'));
  assert.ok(manifest.permissions.includes('offscreen'));
  assert.ok(manifest.permissions.includes('storage'));
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.match(manifest.content_security_policy.extension_pages, /wasm-unsafe-eval/);

  const requiredFiles = [
    manifest.action.default_popup,
    manifest.background.service_worker,
    ...Object.values(manifest.icons),
    'offscreen.html',
    'offscreen.js',
    'content.js',
    'extractor.js',
    'player-client.js',
    'downloader.js',
    'muxer.js',
    'muxer-worker.js',
    'rules.json',
    'popup.css',
    'popup.js',
    'lib/ffmpeg-core.js',
    'lib/ffmpeg.wasm'
  ];

  for (const rel of requiredFiles) {
    const abs = path.join(EXT_DIR, rel);
    assert.ok(fs.existsSync(abs), `Missing extension asset: ${rel}`);
    assert.ok(fs.statSync(abs).size > 0, `Empty extension asset: ${rel}`);
  }
});

test('bundled ffmpeg.wasm initializes and executes cleanly', async () => {
  const createFFmpegCore = require('../extension/lib/ffmpeg-core.js');
  const wasmPath = path.join(EXT_DIR, 'lib/ffmpeg.wasm');
  const configB64 = Buffer.from(JSON.stringify({ wasmURL: wasmPath })).toString('base64');

  const core = await createFFmpegCore({
    mainScriptUrlOrBlob: `ffmpeg-core.js#${configB64}`
  });

  const logs = [];
  core.setLogger(({ message }) => {
    if (message) logs.push(message);
  });

  const code = core.exec('-version');
  assert.equal(code, 0);
  assert.ok(
    logs.some((line) => line.includes('ffmpeg version')),
    'Expected ffmpeg version output from bundled wasm'
  );
});
