(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.YTShortsExtractor = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DISCORD_MAX_BYTES = 10 * 1024 * 1024;
  const MUX_OVERHEAD_MARGIN = 0.96;

  /**
   * Validates whether a URL is a YouTube Shorts page and extracts its video ID.
   * Supports www.youtube.com, m.youtube.com, and youtube.com.
   * @param {string} rawUrl
   * @returns {{ isShort: boolean, videoId: string | null, reason?: string }}
   */
  function parseShortsUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') {
      return { isShort: false, videoId: null, reason: 'No active URL found.' };
    }

    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { isShort: false, videoId: null, reason: 'Invalid URL.' };
    }

    const host = parsed.hostname.toLowerCase();
    const isYouTubeHost =
      host === 'youtube.com' ||
      host === 'www.youtube.com' ||
      host === 'm.youtube.com';

    if (!isYouTubeHost) {
      return {
        isShort: false,
        videoId: null,
        reason: 'Open a YouTube Shorts page to download.'
      };
    }

    const match = parsed.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]{11})(?:\/|$)/);
    if (!match) {
      return {
        isShort: false,
        videoId: null,
        reason: 'This YouTube page is not a Short. Navigate to youtube.com/shorts/...'
      };
    }

    return { isShort: true, videoId: match[1] };
  }

  /**
   * Produces a clean, cross-platform safe `.mp4` filename.
   * @param {string} title
   * @param {string} [videoId]
   * @returns {string}
   */
  function sanitizeFilename(title, videoId) {
    const fallback = videoId ? `youtube-short-${videoId}` : 'youtube-short';
    if (!title || typeof title !== 'string') {
      return `${fallback}.mp4`;
    }

    let cleaned = title
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/, '');

    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(cleaned)) {
      cleaned = `${cleaned}_video`;
    }

    if (!cleaned) {
      cleaned = fallback;
    }

    if (cleaned.length > 80) {
      cleaned = cleaned.slice(0, 80).trim().replace(/[. ]+$/, '');
    }

    return `${cleaned || fallback}.mp4`;
  }

  /**
   * Parses a YouTube `mimeType` string such as:
   *   `video/mp4; codecs="avc1.64001F, mp4a.40.2"`
   *   `audio/mp4; codecs="mp4a.40.2"`
   * @param {string} mimeType
   * @returns {{ mediaType: string, container: string, codecs: string[] }}
   */
  function parseMimeType(mimeType) {
    if (!mimeType || typeof mimeType !== 'string') {
      return { mediaType: '', container: '', codecs: [] };
    }

    const typeMatch = mimeType.match(/^\s*([a-z0-9]+)\/([a-z0-9.+-]+)/i);
    const mediaType = typeMatch ? typeMatch[1].toLowerCase() : '';
    const container = typeMatch ? typeMatch[2].toLowerCase() : '';

    const codecsMatch = mimeType.match(/codecs\s*=\s*"([^"]+)"/i);
    const codecs = codecsMatch
      ? codecsMatch[1]
          .split(',')
          .map((c) => c.trim().toLowerCase())
          .filter(Boolean)
      : [];

    return { mediaType, container, codecs };
  }

  function isH264Mp4Video(format) {
    if (!format) return false;
    const { mediaType, container, codecs } = parseMimeType(format.mimeType);
    if (mediaType !== 'video' || container !== 'mp4') return false;
    return codecs.some((c) => c.startsWith('avc1') || c.startsWith('avc3'));
  }

  function isAacMp4Audio(format) {
    if (!format) return false;
    const { mediaType, container, codecs } = parseMimeType(format.mimeType);
    if (mediaType !== 'audio' || container !== 'mp4') return false;
    return codecs.some((c) => c.startsWith('mp4a'));
  }

  function isSupportedAudio(format) {
    if (!format) return false;
    const { mediaType, container } = parseMimeType(format.mimeType);
    return mediaType === 'audio' && (container === 'mp4' || container === 'webm');
  }

  function estimateSizeBytes(format, durationSeconds) {
    if (!format) return null;
    const cl = Number(format.contentLength);
    if (Number.isFinite(cl) && cl > 0) {
      return cl;
    }
    const bitrate = Number(format.averageBitrate || format.bitrate);
    const dur =
      Number(durationSeconds) ||
      (Number(format.approxDurationMs) ? Number(format.approxDurationMs) / 1000 : 0);
    if (Number.isFinite(bitrate) && bitrate > 0 && Number.isFinite(dur) && dur > 0) {
      return Math.round((bitrate / 8) * dur);
    }
    return null;
  }

  function getDirectUrl(format) {
    if (!format || typeof format !== 'object') return null;
    if (typeof format.url === 'string' && format.url.startsWith('https://')) {
      return format.url;
    }
    return null;
  }

  function getResolutionTier(format) {
    if (!format) return 0;
    const labelMatch = String(format.qualityLabel || '').match(/(\d{3,4})p/i);
    if (labelMatch) return Number(labelMatch[1]);
    const w = Number(format.width) || 0;
    const h = Number(format.height) || 0;
    if (w > 0 && h > 0) return Math.min(w, h);
    return h || w || 0;
  }

  function normalizeFormat(format, durationSeconds) {
    const parsedMime = parseMimeType(format.mimeType);
    const tier = getResolutionTier(format);
    return {
      itag: format.itag || null,
      url: getDirectUrl(format),
      mimeType: format.mimeType || '',
      container: parsedMime.container,
      codecs: parsedMime.codecs,
      width: Number(format.width) || 0,
      height: Number(format.height) || 0,
      resolutionTier: tier,
      fps: Number(format.fps) || 0,
      qualityLabel: format.qualityLabel || (tier ? `${tier}p` : ''),
      bitrate: Number(format.averageBitrate || format.bitrate) || 0,
      audioBitrate: Number(format.averageBitrate || format.bitrate) || 0,
      estimatedBytes: estimateSizeBytes(format, durationSeconds),
      hasAudio: Boolean(format.audioQuality || format.audioChannels || parsedMime.mediaType === 'audio'),
      hasVideo: parsedMime.mediaType === 'video'
    };
  }

  function selectBestAudio(adaptiveFormats, durationSeconds) {
    const directAudio = adaptiveFormats
      .filter((f) => getDirectUrl(f) && isSupportedAudio(f))
      .map((f) => ({
        raw: f,
        norm: normalizeFormat(f, durationSeconds),
        isAac: isAacMp4Audio(f)
      }));

    if (directAudio.length === 0) return null;
    const aacCandidates = directAudio.filter((a) => a.isAac);
    const pool = aacCandidates.length > 0 ? aacCandidates : directAudio;
    pool.sort((a, b) => b.norm.bitrate - a.norm.bitrate);
    return {
      ...pool[0].norm,
      needsAudioTranscode: !pool[0].isAac
    };
  }

  /**
   * Main entry point: inspects `playerResponse` and returns the optimal stream
   * selection for Discord (H.264 `.mp4`, targeting <= 10 MB).
   * @param {object} playerResponse - YouTube player response payload
   * @param {object} [options]
   * @param {number} [options.maxBytes=DISCORD_MAX_BYTES]
   * @param {boolean} [options.preferHighQualityMux=false] - If true, prefers highest-res adaptive <= maxBytes over lower-res combined
   * @returns {object}
   */
  function selectBestStreams(playerResponse, options) {
    const opts = options || {};
    const maxBytes = Number.isFinite(opts.maxBytes) ? opts.maxBytes : DISCORD_MAX_BYTES;
    const preferHighQualityMux = Boolean(opts.preferHighQualityMux);
    const targetHeight = Number.isFinite(opts.targetHeight) ? opts.targetHeight : null;

    if (!playerResponse || typeof playerResponse !== 'object') {
      return {
        ok: false,
        code: 'NO_PLAYER_DATA',
        error: 'Could not read YouTube player data from this tab. Try refreshing the page.'
      };
    }

    const playability = playerResponse.playabilityStatus;
    if (playability && playability.status && playability.status !== 'OK') {
      return {
        ok: false,
        code: 'UNPLAYABLE',
        error: playability.reason || `Video is unavailable (${playability.status}).`
      };
    }

    const streamingData = playerResponse.streamingData;
    if (!streamingData) {
      return {
        ok: false,
        code: 'NO_STREAMING_DATA',
        error: 'YouTube player format changed / unsupported stream (no streamingData).'
      };
    }

    const videoDetails = playerResponse.videoDetails || {};
    const videoId = videoDetails.videoId || '';
    const title = videoDetails.title || '';
    const author = videoDetails.author || '';
    const durationSeconds = Number(videoDetails.lengthSeconds) || 0;
    const filename = sanitizeFilename(title, videoId);

    const rawCombined = Array.isArray(streamingData.formats) ? streamingData.formats : [];
    const rawAdaptive = Array.isArray(streamingData.adaptiveFormats)
      ? streamingData.adaptiveFormats
      : [];

    const allRaw = [...rawCombined, ...rawAdaptive];
    if (allRaw.length === 0) {
      return {
        ok: false,
        code: 'EMPTY_STREAMS',
        error: 'YouTube player format changed / unsupported stream (no streams listed).'
      };
    }

    const hasAnyDirectUrl = allRaw.some((f) => Boolean(getDirectUrl(f)));
    const hasCiphered = allRaw.some((f) => Boolean(f.signatureCipher || f.cipher));
    if (!hasAnyDirectUrl) {
      return {
        ok: false,
        code: hasCiphered ? 'CIPHERED_STREAM' : 'UNSUPPORTED_STREAM',
        error: hasCiphered
          ? 'YouTube player format changed / unsupported stream (signature-ciphered stream).'
          : 'YouTube player format changed / unsupported stream.'
      };
    }

    const combinedH264 = rawCombined
      .filter((f) => getDirectUrl(f) && isH264Mp4Video(f))
      .map((f) => normalizeFormat(f, durationSeconds))
      .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));

    const combinedUnderLimit = combinedH264.filter(
      (f) => f.estimatedBytes === null || f.estimatedBytes <= maxBytes
    );

    const bestAudio = selectBestAudio(rawAdaptive, durationSeconds);
    const adaptiveH264Videos = rawAdaptive
      .filter((f) => getDirectUrl(f) && isH264Mp4Video(f))
      .map((f) => normalizeFormat(f, durationSeconds))
      .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));

    const muxBudget = Math.floor(maxBytes * MUX_OVERHEAD_MARGIN);
    const adaptivePairs = bestAudio
      ? adaptiveH264Videos.map((v) => {
          const totalBytes =
            v.estimatedBytes !== null && bestAudio.estimatedBytes !== null
              ? v.estimatedBytes + bestAudio.estimatedBytes
              : v.estimatedBytes;
          return {
            videoStream: v,
            audioStream: bestAudio,
            estimatedBytes: totalBytes
          };
        })
      : [];

    const adaptiveUnderLimit = adaptivePairs.filter(
      (p) => p.estimatedBytes === null || p.estimatedBytes <= muxBudget
    );

    const baseMeta = {
      ok: true,
      videoId,
      title: title || `YouTube Short (${videoId || 'unknown'})`,
      author,
      durationSeconds,
      filename
    };

    if (targetHeight !== null) {
      const exactCombined = combinedH264.find((f) => f.resolutionTier === targetHeight);
      if (exactCombined) {
        return {
          ...baseMeta,
          mode: 'direct',
          videoStream: exactCombined,
          audioStream: null,
          qualityLabel: exactCombined.qualityLabel || `${targetHeight}p`,
          estimatedBytes: exactCombined.estimatedBytes,
          exceedsDiscordLimit:
            exactCombined.estimatedBytes !== null && exactCombined.estimatedBytes > maxBytes,
          needsAudioTranscode: false
        };
      }

      if (adaptivePairs.length > 0) {
        const atOrBelow = adaptivePairs
          .filter((p) => p.videoStream.resolutionTier > 0 && p.videoStream.resolutionTier <= targetHeight)
          .sort((a, b) => b.videoStream.resolutionTier - a.videoStream.resolutionTier);

        const chosen =
          atOrBelow[0] ||
          [...adaptivePairs].sort(
            (a, b) =>
              Math.abs(a.videoStream.resolutionTier - targetHeight) -
              Math.abs(b.videoStream.resolutionTier - targetHeight)
          )[0];

        return {
          ...baseMeta,
          mode: 'mux',
          videoStream: chosen.videoStream,
          audioStream: chosen.audioStream,
          qualityLabel: chosen.videoStream.qualityLabel || `${targetHeight}p`,
          estimatedBytes: chosen.estimatedBytes,
          exceedsDiscordLimit:
            chosen.estimatedBytes !== null && chosen.estimatedBytes > maxBytes,
          needsAudioTranscode: Boolean(chosen.audioStream.needsAudioTranscode)
        };
      }
    }

    if (!preferHighQualityMux && combinedUnderLimit.length > 0) {
      const chosen = combinedUnderLimit[0];
      return {
        ...baseMeta,
        mode: 'direct',
        videoStream: chosen,
        audioStream: null,
        qualityLabel: chosen.qualityLabel || 'MP4',
        estimatedBytes: chosen.estimatedBytes,
        exceedsDiscordLimit: false,
        needsAudioTranscode: false
      };
    }

    if (adaptiveUnderLimit.length > 0) {
      const chosen = adaptiveUnderLimit[0];
      return {
        ...baseMeta,
        mode: 'mux',
        videoStream: chosen.videoStream,
        audioStream: chosen.audioStream,
        qualityLabel: chosen.videoStream.qualityLabel || 'MP4',
        estimatedBytes: chosen.estimatedBytes,
        exceedsDiscordLimit: false,
        needsAudioTranscode: Boolean(chosen.audioStream.needsAudioTranscode)
      };
    }

    if (combinedUnderLimit.length > 0) {
      const chosen = combinedUnderLimit[0];
      return {
        ...baseMeta,
        mode: 'direct',
        videoStream: chosen,
        audioStream: null,
        qualityLabel: chosen.qualityLabel || 'MP4',
        estimatedBytes: chosen.estimatedBytes,
        exceedsDiscordLimit: false,
        needsAudioTranscode: false
      };
    }

    const allOversized = [
      ...combinedH264.map((c) => ({
        mode: 'direct',
        videoStream: c,
        audioStream: null,
        estimatedBytes: c.estimatedBytes,
        needsAudioTranscode: false
      })),
      ...adaptivePairs.map((p) => ({
        mode: 'mux',
        videoStream: p.videoStream,
        audioStream: p.audioStream,
        estimatedBytes: p.estimatedBytes,
        needsAudioTranscode: Boolean(p.audioStream.needsAudioTranscode)
      }))
    ];

    if (allOversized.length > 0) {
      allOversized.sort((a, b) => {
        const sizeA = a.estimatedBytes || Number.MAX_SAFE_INTEGER;
        const sizeB = b.estimatedBytes || Number.MAX_SAFE_INTEGER;
        return sizeA - sizeB;
      });
      const smallest = allOversized[0];
      return {
        ...baseMeta,
        mode: smallest.mode,
        videoStream: smallest.videoStream,
        audioStream: smallest.audioStream,
        qualityLabel: smallest.videoStream.qualityLabel || 'MP4',
        estimatedBytes: smallest.estimatedBytes,
        exceedsDiscordLimit: true,
        needsAudioTranscode: smallest.needsAudioTranscode
      };
    }

    return {
      ok: false,
      code: 'NO_H264_STREAM',
      error: 'YouTube player format changed / unsupported stream (no H.264 MP4 stream found).'
    };
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return 'Unknown size';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  return {
    DISCORD_MAX_BYTES,
    parseShortsUrl,
    sanitizeFilename,
    parseMimeType,
    isH264Mp4Video,
    isAacMp4Audio,
    isSupportedAudio,
    estimateSizeBytes,
    selectBestStreams,
    formatBytes
  };
});
