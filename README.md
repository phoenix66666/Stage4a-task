# PageMind – AI Page Summarizer (Chrome Extension)

> A privacy-first, Manifest V3 Chrome Extension that extracts webpage content and generates AI-powered structured summaries — bullet points, key insights, reading time, and in-page highlights.

---

## Features

- **Bullet-point summaries** — 4–6 concise points covering the main content
- **Key Insights** — 2–4 important facts and takeaways
- **Reading time estimate** — calibrated per page word count
- **In-page highlights** — toggle yellow highlights on key phrases in the actual page
- **Copy to clipboard** — formatted plain-text export
- **Smart caching** — 24-hour per-URL cache to avoid duplicate API calls
- **provider** —  Google Gemini
- **Dark/light mode** — follows system preference
- **Secure** — API keys stored locally, never transmitted to PageMind servers

---

## Installation (Developer Mode)

Since this is a local extension (not on the Chrome Web Store), install it via Developer Mode:

### Step 1 – Load the Extension

1. Open Chrome and navigate to `chrome://extensions/`
2. Toggle **Developer mode** on (top-right corner)
3. Click **"Load unpacked"**
4. Select the `pagemind-extension/` folder

The PageMind icon will appear in your Chrome toolbar.

### Step 2 – Configure Your API Key

1. Click the PageMind icon → click the ⚙ gear icon (Settings)
2. Select your **AI Provider** (Gemini-2.5-flash recommended for free use)
3. Enter your **API Key**
4. Click **"Save Settings"**, then optionally **"Test Connection"**

### Step 3 – Summarize Any Page

1. Navigate to any webpage (news article, blog post, documentation, etc.)
2. Click the PageMind toolbar icon
3. Click **"Summarize Page"**
4. Read the summary, toggle highlights, copy, or clear

---

## 🔑 Getting an API Key

| Provider  | Model Default     | Cost Estimate | Get Key |

| **Google**    | `gemini-2.5-flash`    | Free tier      | [makersuite.google.com](https://makersuite.google.com/app/apikey) |

---

## 🏗 Architecture

```
pagemind-extension/
├── manifest.json          # MV3 manifest — permissions, CSP, entry points
├── background.js          # Service worker: AI calls, caching, error handling
├── content.js             # Content script: extraction + highlight engine
├── popup.html/js/css      # Extension popup UI
├── options.html/js/css    # Settings page
└── icons/                 # 16, 32, 48, 128px PNGs
```

### Data Flow

```
[User clicks Summarize]
        │
        ▼
  popup.js → sendMessage → content.js (EXTRACT_CONTENT)
        │
        ▼ (text, title, wordCount, url)
        │
  popup.js → sendMessage → background.js (SUMMARIZE)
        │
        ├─ Check chrome.storage.local cache
        │        └─ Hit? Return cached result immediately
        │
        └─ Miss? Call AI API (Gemini)
                 │
                 ▼
           Parse JSON response
                 │
                 ▼
           Cache in chrome.storage.local
                 │
                 ▼
           Return to popup → Render UI
```



---


##  UI States

| State | Description |
|-------|-------------|
| **Idle** | Floating icon animation + "Summarize Page" button |
| **Loading** | Spinner + progress bar + dynamic status messages |
| **Error** | Friendly error message + retry + settings shortcuts |
| **Result** | Meta badges, summary bullets, insights, action toolbar |

---

## 🛠 Development

No build step required — pure vanilla JS/CSS.

```bash
# Clone and load
cd pagemind-extension
# Load in chrome://extensions → Developer mode → Load unpacked
```

To modify and reload:
1. Edit any file
2. Go to `chrome://extensions/`
3. Click the refresh ↺ icon on the PageMind card
4. Reopen the popup

---

## AI Integration

### Provider Abstraction
Providers are called from background.js through a thin abstraction. The callAI() function reads the stored provider name and delegates to callGemini().

### Prompt Design
The prompt is intentionally short and instruction-heavy rather than example-heavy. It embeds the exact JSON schema the model should fill in, including the computed reading time as a literal integer so the model does not need to calculate it. Output length is constrained by asking for bullets under 20 words and insights under 15 words — this reduces token usage and, more importantly, prevents response truncation on longer pages.

### JSON Enforcement
Gemini accepts responseMimeType: "application/json" in generationConfig, which is Google's equivalent of OpenAI's response_format. It constrains the model's output to valid JSON at the API level.

Direct parse — JSON.parse(raw.trim()). Succeeds when the model correctly returns a clean JSON string.

### Caching
Summaries are cached in chrome.storage.

## Security Decisions
### API Keys Never Leave the Background Script
The API key is written to chrome.storage.local by the options page and read exclusively by background.js. The popup and content script have no access to it — they send messages to the background worker and receive structured results back. 

### No innerHTML for User-Derived Content
All content extracted from the page and all text returned by the AI is inserted into the DOM using textContent on elements, or using createTextNode for highlight injection. The only innerHTML = '' calls in the codebase are used to clear empty list containers before repopulating them 


## Trade-offs
### Local API Key 
Storing the API key locally means the user bears the cost of their own API usage and the key is never transmitted to a third-party server. The downside is that the key lives on the user's device in chrome.storage.local, which is not encrypted at rest by Chrome — it is protected only by the operating system's user account security.

### Manifest V3 Service Worker vs. Persistent Background Page
Manifest V3 requires service workers instead of persistent background pages. Service workers are event-driven and terminate when idle, which means no in-memory state survives between popup opens. This is why all caching goes through chrome.storage.local rather than a module-level Map. The trade-off is slightly more storage I/O per request (reading settings and checking cache on every invocation) in exchange for lower memory usage and alignment with Google's long-term extension platform direction.