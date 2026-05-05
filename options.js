/**
 * PageMind – Options Page Script
 * Manages API key entry, provider selection, and advanced settings.
 */

'use strict';

const $ = id => document.getElementById(id);

// DOM refs
const providerSelect = $('providerSelect');
const modelInput     = $('modelInput');
const apiKeyInput    = $('apiKeyInput');
const saveBtn        = $('saveBtn');
const testBtn        = $('testBtn');
const clearKeyBtn    = $('clearKeyBtn');
const clearCacheBtn  = $('clearCacheBtn');
const resetAllBtn    = $('resetAllBtn');
const toggleKeyVis   = $('toggleKeyVisibility');
const banner         = $('banner');
const providerCards  = document.querySelectorAll('.provider-card');
const navLinks       = document.querySelectorAll('.nav-link');

// ── Init ──────────────────────────────────────────────────────────────────────

(async () => {
  await loadSettings();
  updateProviderHint();
  updateProviderCards();
  setupNavHighlight();
})();

// ── Load Settings ─────────────────────────────────────────────────────────────

async function loadSettings() {
  const { apiKey, provider, model } = await storageGet(['apiKey', 'provider', 'model']);
  if (provider) providerSelect.value = provider;
  if (model) modelInput.value = model;
  if (apiKey) apiKeyInput.value = apiKey;
}

// ── Save Settings ─────────────────────────────────────────────────────────────

saveBtn.addEventListener('click', async () => {
  const provider = providerSelect.value.trim();
  const model    = modelInput.value.trim();
  const apiKey   = apiKeyInput.value.trim();

  if (!provider) { showBanner('Please select an AI provider.', 'error'); return; }
  if (!apiKey)   { showBanner('Please enter your API key.', 'error'); return; }

  saveBtn.textContent = 'Saving…';
  saveBtn.disabled = true;

  try {
    await storageSet({ provider, model, apiKey });
    showBanner('✓ Settings saved successfully!', 'success');
  } catch (e) {
    showBanner('Failed to save settings: ' + e.message, 'error');
  } finally {
    saveBtn.textContent = 'Save Settings';
    saveBtn.disabled = false;
  }
});

// ── Test Connection ───────────────────────────────────────────────────────────

testBtn.addEventListener('click', async () => {
  const provider = providerSelect.value.trim();
  const model    = modelInput.value.trim();
  const apiKey   = apiKeyInput.value.trim();

  if (!provider || !apiKey) {
    showBanner('Please fill in provider and API key first.', 'error');
    return;
  }

  testBtn.textContent = 'Testing…';
  testBtn.disabled = true;
  showBanner('Testing connection…', 'info');

  try {
    const result = await testConnection(provider, model, apiKey);
    showBanner(`✓ Connection successful! Model responded: "${result.slice(0, 80)}…"`, 'success');
  } catch (e) {
    showBanner(`✗ Connection failed: ${e.message}`, 'error');
  } finally {
    testBtn.textContent = 'Test Connection';
    testBtn.disabled = false;
  }
});

async function testConnection(provider, model, apiKey) {
  const testPrompt = 'Reply with exactly: "PageMind connection test successful."';

  if (provider === 'gemini') {
    const m = model || 'gemini-2.5-flash';
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: testPrompt }] }], generationConfig: { maxOutputTokens: 30 } }),
    });
    if (!res.ok) { const d = await res.json(); throw new Error(d.error?.message || `HTTP ${res.status}`); }
    const d = await res.json();
    return d.candidates[0].content.parts[0].text;
  }

  throw new Error('Unknown provider');
}

// ── Clear Key ─────────────────────────────────────────────────────────────────

clearKeyBtn.addEventListener('click', async () => {
  if (!confirm('Remove your API key from storage?')) return;
  await storageRemove(['apiKey']);
  apiKeyInput.value = '';
  showBanner('API key removed.', 'info');
});

// ── Clear Cache ───────────────────────────────────────────────────────────────

clearCacheBtn.addEventListener('click', async () => {
  const allItems = await storageGetAll();
  const cacheKeys = Object.keys(allItems).filter(k => k.startsWith('pm_cache_'));
  if (cacheKeys.length === 0) {
    showBanner('No cached summaries found.', 'info');
    return;
  }
  await storageRemove(cacheKeys);
  showBanner(`✓ Cleared ${cacheKeys.length} cached summary${cacheKeys.length === 1 ? '' : 's'}.`, 'success');
});

// ── Reset All ─────────────────────────────────────────────────────────────────

resetAllBtn.addEventListener('click', async () => {
  if (!confirm('This will permanently delete your API key, all cached summaries, and settings. Continue?')) return;
  await new Promise(resolve => chrome.storage.local.clear(resolve));
  providerSelect.value = '';
  modelInput.value = '';
  apiKeyInput.value = '';
  showBanner('All data has been reset.', 'info');
  updateProviderCards();
});

// ── Toggle Key Visibility ─────────────────────────────────────────────────────

toggleKeyVis.addEventListener('click', () => {
  const isPassword = apiKeyInput.type === 'password';
  apiKeyInput.type = isPassword ? 'text' : 'password';
  toggleKeyVis.setAttribute('aria-label', isPassword ? 'Hide API key' : 'Show API key');
  $('eyeIcon').innerHTML = isPassword
    ? `<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>`
    : `<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>`;
});

// ── Provider Selector UX ──────────────────────────────────────────────────────

providerSelect.addEventListener('change', () => {
  updateProviderHint();
  updateProviderCards();
});

function updateProviderHint() {
  const hints = {
    gemini:    'Default: gemini-2.5-flash — free tier available. Other options: gemini-2.5-pro.',
  };
  const hint = document.querySelector('.field-hint#providerHint');
  if (hint) {
    hint.textContent = hints[providerSelect.value] || '';
    hint.style.display = providerSelect.value ? 'flex' : 'none';
  }
}

function updateProviderCards() {
  providerCards.forEach(card => {
    card.classList.toggle('active', card.dataset.provider === providerSelect.value);
  });
}

providerCards.forEach(card => {
  card.addEventListener('click', e => {
    // Only update selector if not navigating to URL
    if (e.target.closest('.provider-link') || e.target.tagName === 'A') return;
    e.preventDefault();
    providerSelect.value = card.dataset.provider;
    updateProviderHint();
    updateProviderCards();
  });
});

// ── Nav Smooth Scroll ─────────────────────────────────────────────────────────

function setupNavHighlight() {
  navLinks.forEach(link => {
    link.addEventListener('click', e => {
      e.preventDefault();
      const targetId = link.getAttribute('href').slice(1);
      const target = document.getElementById(targetId);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth' });
        navLinks.forEach(l => l.classList.remove('active'));
        link.classList.add('active');
      }
    });
  });
}

// ── Banner ────────────────────────────────────────────────────────────────────

let bannerTimer;
function showBanner(message, type = 'info') {
  banner.textContent = message;
  banner.className = `banner ${type}`;
  banner.hidden = false;
  clearTimeout(bannerTimer);
  if (type === 'success') bannerTimer = setTimeout(() => { banner.hidden = true; }, 4000);
  banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ── Storage Helpers ───────────────────────────────────────────────────────────

function storageGet(keys) {
  return new Promise(resolve => chrome.storage.local.get(keys, resolve));
}

function storageSet(items) {
  return new Promise(resolve => chrome.storage.local.set(items, resolve));
}

function storageRemove(keys) {
  return new Promise(resolve => chrome.storage.local.remove(keys, resolve));
}

function storageGetAll() {
  return new Promise(resolve => chrome.storage.local.get(null, resolve));
}
