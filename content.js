/**
 * PageMind – Content Script
 * Responsible for: extracting readable content + applying/removing highlights.
 * This script never touches the API key or makes network requests.
 */

(function () {
  'use strict';

  // ─── Message Handler ──────────────────────────────────────────────────────────

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    switch (message.type) {
      case 'EXTRACT_CONTENT':
        try {
          sendResponse(extractContent());
        } catch (e) {
          sendResponse({ error: e.message });
        }
        break;

      case 'HIGHLIGHT_PHRASES':
        try {
          highlightPhrases(message.payload.phrases);
          sendResponse({ success: true });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
        break;

      case 'REMOVE_HIGHLIGHTS':
        try {
          removeHighlights();
          sendResponse({ success: true });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
        break;

      case 'PING':
        sendResponse({ alive: true });
        break;
    }
    return true;
  });

  // ─── Content Extraction ───────────────────────────────────────────────────────

  function extractContent() {
    const title = document.title || '';
    const url = window.location.href;

    const contentEl = findMainContent();
    const text = cleanText(contentEl);
    const wordCount = countWords(text);

    return { title, url, text, wordCount };
  }

  /**
   * Finds the element most likely to contain the primary readable content.
   * Uses a priority-based selector approach, then falls back to text-density scoring.
   */
  function findMainContent() {
    // High-confidence semantic selectors
    const prioritySelectors = [
      'article[class*="post"]',
      'article[class*="article"]',
      'article[class*="content"]',
      'article',
      'main',
      '[role="main"]',
      // CMS-specific
      '.post-content', '.post-body', '.entry-content', '.entry-body',
      '.article-content', '.article-body', '.article-text',
      '.story-body', '.story-content',
      // Tech platforms
      '.markdown-body', '.readme-content',           // GitHub
      '[data-testid="article-body"]',                // various
      '.article__body', '.article__content',
      '#article-body', '#post-body', '#content-body',
      '.content-article', '.content-main',
      '[itemprop="articleBody"]',
      '.td-post-content',                            // WordPress themes
    ];

    for (const sel of prioritySelectors) {
      try {
        const el = document.querySelector(sel);
        if (el && visibleTextLength(el) > 300) return el;
      } catch { /* invalid selector – skip */ }
    }

    // Fallback: density-based scoring of all block-level candidates
    return scoreAndExtract();
  }

  function visibleTextLength(el) {
    return (el.innerText || '').trim().length;
  }

  /**
   * Score block containers by paragraph text density.
   * The element with the most "paragraph mass" is likely the article body.
   */
  function scoreAndExtract() {
    const NOISE = 'nav, header, footer, aside, [role="navigation"], [role="banner"], [role="complementary"], [role="search"], .nav, .navigation, .menu, .header, .footer, .sidebar, .sidebar-widget, .ad, .ads, .advertisement, .social-share, .comments, .related, .widget, .cookie-notice, .newsletter-signup';

    // Work on a document fragment clone so we don't mutate the live DOM
    const bodyClone = document.body.cloneNode(true);
    bodyClone.querySelectorAll(NOISE).forEach(n => n.remove());
    bodyClone.querySelectorAll('script, style, noscript, iframe, figure > figcaption').forEach(n => n.remove());

    const candidates = bodyClone.querySelectorAll('div, section, td, li');
    let bestEl = bodyClone;
    let bestScore = 0;

    candidates.forEach(el => {
      const paragraphs = el.querySelectorAll('p');
      if (paragraphs.length < 2) return;

      // Sum paragraph text lengths
      let textMass = 0;
      paragraphs.forEach(p => { textMass += (p.innerText || p.textContent || '').trim().length; });

      // Penalise very short elements and very deep nesting
      if (textMass < 200) return;
      const depth = nodeDepth(el);
      const score = textMass / Math.log2(depth + 3);

      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    });

    return bestEl;
  }

  function nodeDepth(el) {
    let d = 0;
    let p = el.parentElement;
    while (p) { d++; p = p.parentElement; }
    return d;
  }

  /**
   * Strip noise from a cloned element and return cleaned plain text.
   */
  function cleanText(el) {
    const clone = el.cloneNode(true);

    // Remove non-content nodes
    const noise = [
      'script', 'style', 'noscript', 'iframe',
      'nav', 'header', 'footer', 'aside',
      '.ad', '.ads', '.advertisement',
      '.social', '.share', '.comments', '.related',
      'button', 'form', 'input', 'select', 'textarea',
      '[aria-hidden="true"]', '[hidden]',
      'figure > figcaption',  // often decorative
    ];
    clone.querySelectorAll(noise.join(',')).forEach(n => n.remove());

    let text = clone.innerText || clone.textContent || '';

    return text
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')         // collapse horizontal whitespace
      .replace(/\n[ \t]+/g, '\n')      // trim line starts
      .replace(/\n{3,}/g, '\n\n')      // max 2 consecutive newlines
      .trim();
  }

  function countWords(text) {
    return text.split(/\s+/).filter(w => w.length > 0).length;
  }

  // ─── Highlight Engine ─────────────────────────────────────────────────────────

  const STYLE_ID = 'pagemind-hl-style';
  const MARK_CLASS = 'pagemind-hl';

  function highlightPhrases(phrases) {
    removeHighlights();

    if (!Array.isArray(phrases) || phrases.length === 0) return;

    // Inject highlight styles
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = `
        .${MARK_CLASS} {
          background: linear-gradient(135deg, rgba(255,214,0,0.55) 0%, rgba(255,180,0,0.35) 100%);
          color: inherit;
          border-radius: 3px;
          padding: 0 2px;
          box-decoration-break: clone;
          -webkit-box-decoration-break: clone;
          cursor: default;
          transition: background 0.15s ease;
        }
        .${MARK_CLASS}:hover {
          background: linear-gradient(135deg, rgba(255,214,0,0.85) 0%, rgba(255,180,0,0.65) 100%);
        }
      `;
      document.head.appendChild(style);
    }

    // Filter and escape phrases; skip very short ones
    const escapedPhrases = phrases
      .filter(p => typeof p === 'string' && p.trim().length > 3)
      .map(p => p.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

    if (escapedPhrases.length === 0) return;

    const regex = new RegExp(`(${escapedPhrases.join('|')})`, 'gi');

    // Walk text nodes, skipping script/style/already-highlighted parents
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          const tag = parent.tagName.toLowerCase();
          if (['script', 'style', 'noscript', 'textarea', 'input', 'select', 'code', 'pre'].includes(tag)) {
            return NodeFilter.FILTER_REJECT;
          }
          if (parent.classList.contains(MARK_CLASS)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      }
    );

    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) textNodes.push(node);

    // Process each text node (iterate snapshot so DOM mutations don't break walker)
    for (const textNode of textNodes) {
      const raw = textNode.textContent;
      if (!regex.test(raw)) { regex.lastIndex = 0; continue; }
      regex.lastIndex = 0;

      const frag = document.createDocumentFragment();
      let last = 0;
      let m;

      while ((m = regex.exec(raw)) !== null) {
        if (m.index > last) frag.appendChild(document.createTextNode(raw.slice(last, m.index)));
        const mark = document.createElement('mark');
        mark.className = MARK_CLASS;
        mark.textContent = m[0];
        frag.appendChild(mark);
        last = m.index + m[0].length;
      }

      if (last < raw.length) frag.appendChild(document.createTextNode(raw.slice(last)));
      textNode.parentNode.replaceChild(frag, textNode);
    }
  }

  function removeHighlights() {
    // Remove style tag
    document.getElementById(STYLE_ID)?.remove();

    // Unwrap all mark elements
    document.querySelectorAll(`.${MARK_CLASS}`).forEach(mark => {
      const parent = mark.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
      parent.normalize();
    });
  }
})();
