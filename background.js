/**
 * PageMind – Background Service Worker
 * Handles AI API calls, caching, and message routing.
 * API keys are ONLY ever used here – never exposed to content scripts or popup.
 */

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_CONTENT_CHARS = 12000;

// ─── Message Router ────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const { type, payload } = message;

  switch (type) {
    case 'SUMMARIZE':
      handleSummarize(payload)
        .then(sendResponse)
        .catch(err => sendResponse({ error: err.message, rawPreview: err.rawPreview || null }));
      return true;

    case 'CLEAR_CACHE':
      clearCache(payload.url)
        .then(() => sendResponse({ success: true }))
        .catch(() => sendResponse({ success: false }));
      return true;

    case 'CHECK_SETTINGS':
      getSettings()
        .then(s => sendResponse({ configured: Boolean(s.apiKey && s.provider) }))
        .catch(() => sendResponse({ configured: false }));
      return true;

    default:
      return false;
  }
});

// ─── Core Summarize Flow ───────────────────────────────────────────────────────

async function handleSummarize({ url, text, title, wordCount }) {
  if (!text || text.trim().length < 50) {
    throw new Error('This page has very little readable content to summarize.');
  }

  const cached = await getCached(url);
  if (cached) return { ...cached, fromCache: true };

  const settings = await getSettings();
  if (!settings.apiKey)   throw new Error('No API key configured. Open the Settings page to add your key.');
  if (!settings.provider) throw new Error('No AI provider selected. Open Settings to configure.');

  const truncated = truncateContent(text, MAX_CONTENT_CHARS);
  const result = await callAI(settings, truncated, title, wordCount);

  await setCached(url, result);
  return { ...result, fromCache: false };
}

function truncateContent(text, maxChars) {
  if (text.length <= maxChars) return text;
  const firstPart = Math.floor(maxChars * 0.75);
  const lastPart = maxChars - firstPart;
  return text.slice(0, firstPart) + '\n\n[...content truncated...]\n\n' + text.slice(-lastPart);
}

// ─── AI Provider Dispatch ──────────────────────────────────────────────────────

async function callAI(settings, text, title, wordCount) {
  const { apiKey, provider, model } = settings;
  const prompt = buildPrompt(text, title, wordCount);

  switch (provider) {

    case 'gemini':
      return callGemini(apiKey, model || 'gemini-2.5-flash', prompt);
    default:
      throw new Error(`Unknown provider: "${provider}". Open Settings and re-select your provider.`);
  }
}

function buildPrompt(text, title, wordCount) {
  const readingTime = Math.max(1, Math.ceil(wordCount / 238));
  return `Analyze this webpage and respond with ONLY a JSON object — no other text, no markdown fences.

Title: ${title}
Words: ~${wordCount}

Content:
${text}

Respond with exactly this JSON structure:
{"summary":["short sentence 1","short sentence 2","short sentence 3","short sentence 4"],"keyInsights":["insight 1","insight 2","insight 3"],"readingTime":${readingTime},"keyPhrases":["phrase1","phrase2","phrase3","phrase4","phrase5"],"sentiment":"neutral","category":"article"}

Keep each summary bullet under 20 words. Keep each insight under 15 words. sentiment = positive|neutral|negative|mixed. category = news|tutorial|research|product|opinion|reference|entertainment.`;
}




// ─── Google Gemini ─────────────────────────────────────────────────────────────

async function callGemini(apiKey, model, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 2048,
        responseMimeType: 'application/json',
      },
    }),
  });

  await assertOK(res, 'Gemini');
  const data = await res.json();

  // Gemini can block requests with finishReason: SAFETY and no candidates
  const candidate = data?.candidates?.[0];
  if (!candidate) {
    const reason = data?.promptFeedback?.blockReason || 'unknown reason';
    const err = new Error(`Gemini blocked this request (${reason}). Try a different page.`);
    err.rawPreview = JSON.stringify(data).slice(0, 400);
    throw err;
  }

  const raw = candidate?.content?.parts?.[0]?.text;
  if (!raw) {
    const finishReason = candidate?.finishReason || 'unknown';
    const err = new Error(`Gemini returned empty content (finishReason: ${finishReason}).`);
    err.rawPreview = JSON.stringify(data).slice(0, 400);
    throw err;
  }

  return parseAIResponse(raw, 'Gemini');
}

// ─── Response Parsing ──────────────────────────────────────────────────────────

function parseAIResponse(raw, providerName = 'AI') {
  if (!raw || typeof raw !== 'string') {
    const err = new Error(`${providerName} returned an empty response.`);
    err.rawPreview = String(raw);
    throw err;
  }

  let parsed = null;

  // Attempt 1: direct parse (works when model respects json_object / responseMimeType)
  try { parsed = JSON.parse(raw.trim()); } catch { /* continue */ }

  // Attempt 2: strip markdown fences anywhere in the string
  if (!parsed) {
    try {
      const stripped = raw
        .replace(/^[\s\S]*?```(?:json)?[ \t]*\n?/i, '')
        .replace(/\n?[ \t]*```[\s\S]*$/i, '')
        .trim();
      parsed = JSON.parse(stripped);
    } catch { /* continue */ }
  }

  // Attempt 3: bracket-depth scan — finds first complete { } object even with surrounding text
  if (!parsed) {
    const block = extractOutermostObject(raw);
    if (block) {
      try { parsed = JSON.parse(block); } catch { /* continue */ }
    }
  }

  // All attempts failed — surface the actual raw text so the user can diagnose
  if (!parsed) {
    const preview = raw.slice(0, 400);
    const err = new Error(
      `${providerName} response could not be parsed as JSON.\n\nWhat the AI actually returned:\n"${preview}${raw.length > 400 ? '…' : ''}"\n\nIf you see an error message above, that's the real problem. Otherwise try refreshing and summarizing again.`
    );
    err.rawPreview = preview;
    throw err;
  }

  return {
    summary:     Array.isArray(parsed.summary)     ? parsed.summary.map(String)     : [],
    keyInsights: Array.isArray(parsed.keyInsights) ? parsed.keyInsights.map(String) : [],
    readingTime: Number.isFinite(parsed.readingTime) ? Math.round(parsed.readingTime) : 1,
    keyPhrases:  Array.isArray(parsed.keyPhrases)  ? parsed.keyPhrases.map(String)  : [],
    sentiment:   ['positive','neutral','negative','mixed'].includes(parsed.sentiment)
                   ? parsed.sentiment : 'neutral',
    category:    typeof parsed.category === 'string' ? parsed.category : 'article',
  };
}

/**
 * Bracket-depth scan — correctly handles strings containing braces,
 * escaped quotes, etc. Much more reliable than a greedy regex.
 */
function extractOutermostObject(str) {
  let depth = 0, start = -1;
  let inString = false, escape = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (escape)              { escape = false; continue; }
    if (ch === '\\' && inString) { escape = true; continue; }
    if (ch === '"')          { inString = !inString; continue; }
    if (inString)            { continue; }
    if (ch === '{')          { if (depth === 0) start = i; depth++; }
    else if (ch === '}')     {
      depth--;
      if (depth === 0 && start !== -1) return str.slice(start, i + 1);
    }
  }
  return null;
}

// ─── Cache Helpers ─────────────────────────────────────────────────────────────

function cacheKey(url) {
  let h = 5381;
  for (let i = 0; i < url.length; i++) h = (h * 33) ^ url.charCodeAt(i);
  return `pm_cache_${(h >>> 0).toString(16)}`;
}

async function getCached(url) {
  const key = cacheKey(url);
  return new Promise(resolve => {
    chrome.storage.local.get([key], result => {
      const entry = result[key];
      resolve(entry && Date.now() - entry.ts < CACHE_TTL_MS ? entry.data : null);
    });
  });
}

async function setCached(url, data) {
  const key = cacheKey(url);
  return new Promise(resolve =>
    chrome.storage.local.set({ [key]: { data, ts: Date.now(), url } }, resolve)
  );
}

async function clearCache(url) {
  const key = cacheKey(url);
  return new Promise(resolve => chrome.storage.local.remove([key], resolve));
}

// ─── Settings ──────────────────────────────────────────────────────────────────

async function getSettings() {
  return new Promise(resolve =>
    chrome.storage.local.get(['apiKey', 'provider', 'model'], resolve)
  );
}

// ─── assertOK ─────────────────────────────────────────────────────────────────

async function assertOK(res, provider) {
  if (res.ok) return;

  let body;
  try { body = await res.json(); } catch { /* body might not be JSON */ }

  // Extract message from known error shapes
  let msg = body?.error?.message || body?.message || `${provider} API error (HTTP ${res.status})`;

  // Override with friendly hints for common codes
  const hints = {
    401: `${provider}: Invalid or expired API key. Check your key in Settings.`,
    403: `${provider}: API key lacks permission for this model/endpoint.`,
    429: `${provider}: Rate limit hit. Wait a moment, then try again.`,
    500: `${provider}: Server error on their side. Try again shortly.`,
    503: `${provider}: Service temporarily unavailable. Try again shortly.`,
  };
  if (hints[res.status]) msg = hints[res.status];

  const err = new Error(msg);
  err.status = res.status;
  err.rawPreview = body ? JSON.stringify(body).slice(0, 400) : `HTTP ${res.status}`;
  throw err;
}
