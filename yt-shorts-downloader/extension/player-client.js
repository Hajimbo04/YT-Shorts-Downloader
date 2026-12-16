(function (root) {
  'use strict';

  const INNERTUBE_CLIENTS = [
    {
      name: 'ANDROID_VR',
      context: {
        client: {
          clientName: 'ANDROID_VR',
          clientVersion: '1.60.19',
          deviceMake: 'Oculus',
          deviceModel: 'Quest 3',
          androidSdkVersion: 32,
          hl: 'en',
          gl: 'US'
        }
      }
    },
    {
      name: 'ANDROID',
      context: {
        client: {
          clientName: 'ANDROID',
          clientVersion: '20.10.38',
          androidSdkVersion: 35,
          hl: 'en',
          gl: 'US'
        }
      }
    },
    {
      name: 'IOS',
      context: {
        client: {
          clientName: 'IOS',
          clientVersion: '20.10.4',
          deviceMake: 'Apple',
          deviceModel: 'iPhone16,2',
          osName: 'iPhone',
          osVersion: '18.3.2.22D82',
          hl: 'en',
          gl: 'US'
        }
      }
    }
  ];

  async function fetchInnertubeFromExtension(videoId) {
    const log = [];
    for (const c of INNERTUBE_CLIENTS) {
      try {
        const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
          method: 'POST',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            videoId,
            context: c.context,
            contentCheckOk: true,
            racyCheckOk: true
          })
        });
        if (!res.ok) {
          log.push(`${c.name}: HTTP ${res.status}`);
          continue;
        }
        const data = await res.json();
        const status = data?.playabilityStatus?.status || 'NO_STATUS';
        const allStreams = [
          ...(data?.streamingData?.formats || []),
          ...(data?.streamingData?.adaptiveFormats || [])
        ];
        const hasDirect = allStreams.some(
          (f) => typeof f.url === 'string' && f.url.startsWith('https://')
        );
        log.push(`${c.name}: HTTP 200, status=${status}, direct=${hasDirect}`);
        if (data?.streamingData && hasDirect) {
          return { ok: true, source: `ext:${c.name}`, debugLog: log, playerResponse: data };
        }
      } catch (e) {
        log.push(`${c.name}: err=${e?.message || e}`);
      }
    }
    return { ok: false, debugLog: log };
  }

  async function readPlayerFromMainWorld(targetVideoId) {
    const matchesTarget = (resp) =>
      resp &&
      resp.streamingData &&
      (!targetVideoId || resp?.videoDetails?.videoId === targetVideoId);

    function collectLivePlaybackUrls() {
      const byItag = new Map();
      let latestPot = null;
      let latestN = null;

      try {
        const entries = performance.getEntriesByType('resource') || [];
        for (let i = entries.length - 1; i >= 0; i--) {
          const name = entries[i] && entries[i].name;
          if (!name || !name.includes('googlevideo.com/videoplayback')) continue;

          let u;
          try {
            u = new URL(name);
          } catch {
            continue;
          }

          const itag = u.searchParams.get('itag');
          const pot = u.searchParams.get('pot');
          const n = u.searchParams.get('n');
          if (pot && !latestPot) latestPot = pot;
          if (n && !latestN) latestN = n;

          if (itag && !byItag.has(itag)) {
            u.searchParams.delete('range');
            u.searchParams.delete('rn');
            u.searchParams.delete('rbuf');
            u.searchParams.delete('ump');
            u.searchParams.delete('srfvp');
            byItag.set(itag, u.toString());
          }
        }
      } catch { }

      return { byItag, latestPot, latestN };
    }

    function patchWithLiveTokens(resp) {
      const { byItag, latestPot, latestN } = collectLivePlaybackUrls();
      if (byItag.size === 0 && !latestPot && !latestN) return resp;

      const patchList = (list) => {
        if (!Array.isArray(list)) return list;
        return list.map((fmt) => {
          if (!fmt || !fmt.url) return fmt;
          const itagStr = fmt.itag ? String(fmt.itag) : '';
          if (itagStr && byItag.has(itagStr)) {
            return { ...fmt, url: byItag.get(itagStr) };
          }
          try {
            const u = new URL(fmt.url);
            if (latestPot && !u.searchParams.get('pot')) {
              u.searchParams.set('pot', latestPot);
            }
            if (latestN && u.searchParams.get('n')) {
              u.searchParams.set('n', latestN);
            }
            return { ...fmt, url: u.toString() };
          } catch {
            return fmt;
          }
        });
      };

      return {
        ...resp,
        streamingData: {
          ...resp.streamingData,
          formats: patchList(resp.streamingData.formats),
          adaptiveFormats: patchList(resp.streamingData.adaptiveFormats)
        }
      };
    }

    const { byItag } = collectLivePlaybackUrls();
    const debugLog = [`liveItags=[${Array.from(byItag.keys()).join(',')}]`];

    const playerSelectors = ['#shorts-player', '#movie_player', '.html5-video-player'];
    for (const sel of playerSelectors) {
      const el = document.querySelector(sel);
      if (el && typeof el.getPlayerResponse === 'function') {
        try {
          const resp = el.getPlayerResponse();
          if (matchesTarget(resp)) {
            return {
              ok: true,
              source: `player:${sel}`,
              debugLog,
              playerResponse: patchWithLiveTokens(resp)
            };
          }
        } catch { }
      }
    }

    if (matchesTarget(window.ytInitialPlayerResponse)) {
      return {
        ok: true,
        source: 'window.ytInitialPlayerResponse',
        debugLog,
        playerResponse: patchWithLiveTokens(window.ytInitialPlayerResponse)
      };
    }

    return { ok: false, debugLog, error: 'Live player response not found in page context.' };
  }

  /**
   * Obtains the YouTube `playerResponse` for the active Short tab.
   *
   * @param {number} tabId
   * @param {string} videoId
   * @returns {Promise<{ playerResponse: object, source: string }>}
   */
  async function extractPlayerResponse(tabId, videoId) {
    const extResult = await fetchInnertubeFromExtension(videoId);
    console.log('[YTShorts] ext innertube:', extResult.source, extResult.debugLog);
    if (extResult.ok && extResult.playerResponse) {
      return {
        playerResponse: extResult.playerResponse,
        source: `${extResult.source} (${extResult.debugLog.join('; ')})`
      };
    }

    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: readPlayerFromMainWorld,
        args: [videoId]
      });
      const first = results && results[0] && results[0].result;
      if (first && first.debugLog) {
        console.log('[YTShorts] MAIN fallback:', first.source, first.debugLog);
      }
      if (first && first.ok && first.playerResponse) {
        const extInfo = extResult.debugLog ? `ext=[${extResult.debugLog.join('; ')}] | ` : '';
        return {
          playerResponse: first.playerResponse,
          source: `${extInfo}${first.source} (${(first.debugLog || []).join('; ')})`
        };
      }
    } catch { }

    try {
      const resp = await chrome.tabs.sendMessage(tabId, {
        type: 'GET_SHORTS_PLAYER_DATA',
        videoId
      });
      if (resp && resp.ok && resp.playerResponse) {
        return {
          playerResponse: resp.playerResponse,
          source: resp.source || 'content.js'
        };
      }
    } catch { }

    throw new Error('Could not read YouTube player data. Refresh the Shorts page and try again.');
  }

  root.YTShortsPlayerClient = { extractPlayerResponse };
})(typeof globalThis !== 'undefined' ? globalThis : this);
