/**
 * PageMind – Popup Script
 * Handles UI state, messaging with content script & background worker,
 * highlight toggle, copy, clear, and toast notifications.
 */

'use strict';

// ─── DOM References ────────────────────────────────────────────────────────────

const $ = id => document.getElementById(id);

const stateIdle    = $('stateIdle');
const stateLoading = $('stateLoading');
const stateError   = $('stateError');
const stateResult  = $('stateResult');

const summarizeBtn = $('summarizeBtn');
const retryBtn     = $('retryBtn');
const clearBtn     = $('clearBtn');
const highlightBtn = $('highlightBtn');
const copyBtn      = $('copyBtn');
const settingsBtn  = $('settingsBtn');
const footerSettings = $('footerSettings');
const openSettingsFromError = $('openSettingsFromError');

const pageTitle    = $('pageTitle');
const pageFavicon  = $('pageFavicon');
const loadingText  = $('loadingText');
const loadingBarFill = $('loadingBarFill');
const errorMessage = $('errorMessage');
const summaryList  = $('summaryList');
const insightList  = $('insightList');
const metaCategory = $('metaCategory');
const metaSentiment = $('metaSentiment');
const metaTime     = $('metaTime');
const metaTimeText = $('metaTimeText');
const metaCache    = $('metaCache');
const toast        = $('toast');

// ─── State ─────────────────────────────────────────────────────────────────────

let currentTab = null;
let currentResult = null;
let isHighlighting = false;
let loadingTimer = null;

// ─── Init ──────────────────────────────────────────────────────────────────────

(async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tab;

    if (tab?.title) {
      pageTitle.textContent = tab.title;
      pageTitle.title = tab.title;
    }

    if (tab?.url) {
      const faviconUrl = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(new URL(tab.url).hostname)}&sz=32`;
      const img = document.createElement('img');
      img.src = faviconUrl;
      img.alt = '';
      img.width = 14;
      img.height = 14;
      pageFavicon.appendChild(img);
    }

    // Check settings
    const { configured } = await sendToBackground({ type: 'CHECK_SETTINGS', payload: {} });
    if (!configured) {
      showError('No API key configured. Open Settings to get started.', true);
      return;
    }

    showState('idle');
  } catch (err) {
    showError(err.message || 'Could not load page info.');
  }
})();

// ─── Button Wiring ─────────────────────────────────────────────────────────────

summarizeBtn.addEventListener('click', runSummarize);
retryBtn.addEventListener('click', runSummarize);
clearBtn.addEventListener('click', handleClear);
highlightBtn.addEventListener('click', toggleHighlight);
copyBtn.addEventListener('click', handleCopy);
settingsBtn.addEventListener('click', openSettings);
footerSettings.addEventListener('click', (e) => { e.preventDefault(); openSettings(); });
openSettingsFromError.addEventListener('click', openSettings);

// Keyboard: Enter/Space on tool buttons
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && document.activeElement === summarizeBtn) {
    e.preventDefault();
    runSummarize();
  }
});

// ─── Core Flow ─────────────────────────────────────────────────────────────────

async function runSummarize() {
  if (!currentTab?.id) { showError('Cannot access this tab.'); return; }

  showState('loading');
  startLoadingAnimation();

  try {
    // 1. Ping content script (it might not be injected on restricted pages)
    const ping = await sendToTab(currentTab.id, { type: 'PING' }).catch(() => null);
    if (!ping?.alive) {
      // Try to inject it
      try {
        await chrome.scripting.executeScript({
          target: { tabId: currentTab.id },
          files: ['content.js'],
        });
      } catch {
        throw new Error('Cannot access this page. Extension cannot run on chrome:// or browser internal pages.');
      }
    }

    updateLoadingStep('Extracting page content…', 20);

    // 2. Extract content
    const extracted = await sendToTab(currentTab.id, { type: 'EXTRACT_CONTENT' });
    if (extracted?.error) throw new Error(extracted.error);
    if (!extracted?.text) throw new Error('Could not extract readable content from this page.');

    updateLoadingStep('Sending to AI…', 50);

    // 3. Send to background for AI processing
    const result = await sendToBackground({
      type: 'SUMMARIZE',
      payload: {
        url: extracted.url,
        text: extracted.text,
        title: extracted.title,
        wordCount: extracted.wordCount,
      },
    });

    if (result?.error) {
      const isSettingsError = result.error.includes('API key') || result.error.includes('Settings');
      throw Object.assign(new Error(result.error), { isSettings: isSettingsError });
    }

    updateLoadingStep('Rendering summary…', 90);

    currentResult = result;

    // Small delay for UX smoothness
    await sleep(200);

    renderResult(result);
    showState('result');

  } catch (err) {
    showError(err.message || 'An unexpected error occurred.', err.isSettings || false);
  } finally {
    stopLoadingAnimation();
  }
}

// ─── Render ────────────────────────────────────────────────────────────────────

function renderResult(result) {
  // Meta badges
  metaCategory.textContent = result.category || 'article';
  metaSentiment.textContent = result.sentiment || 'neutral';
  metaSentiment.setAttribute('data-value', result.sentiment || 'neutral');
  metaTimeText.textContent = `${result.readingTime} min read`;
  metaCache.hidden = !result.fromCache;

  // Summary bullets
  summaryList.innerHTML = '';
  (result.summary || []).forEach(point => {
    const li = document.createElement('li');
    li.textContent = sanitize(point);
    summaryList.appendChild(li);
  });

  // Key insights
  insightList.innerHTML = '';
  (result.keyInsights || []).forEach(insight => {
    const li = document.createElement('li');
    li.textContent = sanitize(insight);
    insightList.appendChild(li);
  });

  // Reset highlight state
  isHighlighting = false;
  updateHighlightBtn();
}

// ─── Highlight Toggle ──────────────────────────────────────────────────────────

async function toggleHighlight() {
  if (!currentTab?.id || !currentResult) return;

  isHighlighting = !isHighlighting;

  try {
    if (isHighlighting) {
      await sendToTab(currentTab.id, {
        type: 'HIGHLIGHT_PHRASES',
        payload: { phrases: currentResult.keyPhrases || [] },
      });
      showToast('Key phrases highlighted on page');
    } else {
      await sendToTab(currentTab.id, { type: 'REMOVE_HIGHLIGHTS' });
      showToast('Highlights removed');
    }
    updateHighlightBtn();
  } catch {
    isHighlighting = !isHighlighting; // Revert
    showToast('Could not apply highlights to this page');
  }
}

function updateHighlightBtn() {
  highlightBtn.setAttribute('aria-pressed', String(isHighlighting));
  highlightBtn.querySelector('svg').style.color = isHighlighting ? 'var(--accent-light)' : '';
}

// ─── Copy ──────────────────────────────────────────────────────────────────────

async function handleCopy() {
  if (!currentResult) return;

  const lines = [
    `📄 ${currentTab?.title || 'Page Summary'}`,
    `🔗 ${currentTab?.url || ''}`,
    '',
    '── Summary ──',
    ...(currentResult.summary || []).map(b => `• ${b}`),
    '',
    '── Key Insights ──',
    ...(currentResult.keyInsights || []).map(i => `→ ${i}`),
    '',
    `⏱ ${currentResult.readingTime} min read  |  ${currentResult.category}  |  ${currentResult.sentiment}`,
    '',
    'Summarized by PageMind',
  ];

  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    showToast('✓ Copied to clipboard');
  } catch {
    showToast('Could not copy – try again');
  }
}

// ─── Clear / Reset ─────────────────────────────────────────────────────────────

async function handleClear() {
  // Remove highlights
  if (isHighlighting && currentTab?.id) {
    try { await sendToTab(currentTab.id, { type: 'REMOVE_HIGHLIGHTS' }); } catch { /* ok */ }
    isHighlighting = false;
  }

  // Clear cache for this URL
  if (currentTab?.url) {
    try { await sendToBackground({ type: 'CLEAR_CACHE', payload: { url: currentTab.url } }); } catch { /* ok */ }
  }

  currentResult = null;
  showState('idle');
  showToast('Summary cleared');
}

// ─── Settings ──────────────────────────────────────────────────────────────────

function openSettings() {
  chrome.runtime.openOptionsPage();
}

// ─── State Machine ─────────────────────────────────────────────────────────────

function showState(name) {
  stateIdle.classList.toggle('hidden', name !== 'idle');
  stateLoading.classList.toggle('hidden', name !== 'loading');
  stateError.classList.toggle('hidden', name !== 'error');
  stateResult.classList.toggle('hidden', name !== 'result');
}

function showError(message, isSettings = false) {
  // Errors can be multiline diagnostic strings — render newlines as <br>
  errorMessage.innerHTML = '';
  message.split('\n').forEach((line, i) => {
    if (i > 0) errorMessage.appendChild(document.createElement('br'));
    errorMessage.appendChild(document.createTextNode(line));
  });
  openSettingsFromError.hidden = !isSettings;
  showState('error');
}

// ─── Loading Animation ─────────────────────────────────────────────────────────

const LOADING_STEPS = [
  { text: 'Reading the page…', pct: 10 },
  { text: 'Extracting content…', pct: 30 },
  { text: 'Thinking with AI…', pct: 55 },
  { text: 'Structuring results…', pct: 80 },
  { text: 'Almost done…', pct: 92 },
];

function startLoadingAnimation() {
  let step = 0;
  loadingBarFill.style.width = '5%';

  loadingTimer = setInterval(() => {
    if (step >= LOADING_STEPS.length) {
      clearInterval(loadingTimer);
      return;
    }
    const { text, pct } = LOADING_STEPS[step++];
    loadingText.textContent = text;
    loadingBarFill.style.width = pct + '%';
  }, 600);
}

function updateLoadingStep(text, pct) {
  loadingText.textContent = text;
  loadingBarFill.style.width = pct + '%';
}

function stopLoadingAnimation() {
  if (loadingTimer) { clearInterval(loadingTimer); loadingTimer = null; }
  loadingBarFill.style.width = '100%';
}

// ─── Toast ─────────────────────────────────────────────────────────────────────

let toastTimer;
function showToast(message, duration = 2000) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.add('show');
  toastTimer = setTimeout(() => toast.classList.remove('show'), duration);
}

// ─── Messaging Helpers ─────────────────────────────────────────────────────────

function sendToBackground(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, response => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(response);
    });
  });
}

function sendToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, response => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(response);
    });
  });
}

// ─── Utilities ─────────────────────────────────────────────────────────────────

function sanitize(str) {
  // Prevent XSS when setting textContent (which is inherently safe, but let's be explicit)
  return String(str || '').trim();
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
