(function () {
  'use strict';

  function extractJsonObjectAfter(text, marker) {
    const idx = text.indexOf(marker);
    if (idx === -1) return null;

    const start = text.indexOf('{', idx + marker.length);
    if (start === -1) return null;

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1));
          } catch {
            return null;
          }
        }
      }
    }
    return null;
  }

  function readFromDomScripts(targetVideoId) {
    const scripts = document.querySelectorAll('script');
    for (const script of scripts) {
      const text = script.textContent;
      if (!text || !text.includes('ytInitialPlayerResponse')) continue;
      const parsed =
        extractJsonObjectAfter(text, 'var ytInitialPlayerResponse =') ||
        extractJsonObjectAfter(text, 'window["ytInitialPlayerResponse"] =') ||
        extractJsonObjectAfter(text, 'ytInitialPlayerResponse =');
      if (parsed && (!targetVideoId || parsed?.videoDetails?.videoId === targetVideoId)) {
        return parsed;
      }
    }
    return null;
  }

  async function fetchFromPageHtml(targetVideoId) {
    const url = targetVideoId
      ? `https://www.youtube.com/shorts/${encodeURIComponent(targetVideoId)}`
      : window.location.href;

    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return null;
    const html = await res.text();
    const parsed =
      extractJsonObjectAfter(html, 'var ytInitialPlayerResponse =') ||
      extractJsonObjectAfter(html, 'window["ytInitialPlayerResponse"] =') ||
      extractJsonObjectAfter(html, 'ytInitialPlayerResponse =');

    if (parsed && (!targetVideoId || parsed?.videoDetails?.videoId === targetVideoId)) {
      return parsed;
    }
    return null;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== 'GET_SHORTS_PLAYER_DATA') {
      return false;
    }

    const targetVideoId = message.videoId || null;

    (async () => {
      try {
        const fromDom = readFromDomScripts(targetVideoId);
        if (fromDom && fromDom.streamingData) {
          sendResponse({ ok: true, source: 'content-dom', playerResponse: fromDom });
          return;
        }

        const fromHtml = await fetchFromPageHtml(targetVideoId);
        if (fromHtml && fromHtml.streamingData) {
          sendResponse({ ok: true, source: 'content-html', playerResponse: fromHtml });
          return;
        }

        sendResponse({
          ok: false,
          error: 'Could not locate ytInitialPlayerResponse in page content.'
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err && err.message ? err.message : 'Content script extraction failed.'
        });
      }
    })();

    return true;
  });
})();
