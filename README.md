# NetPulse — Firefox Traffic Monitor

A Firefox Manifest V3 extension that monitors network traffic per domain in real-time. Track how much data each website transfers, how many requests it makes, and how long you spend there.

## Features

- **Per-domain tracking** — See exactly which sites consume the most bandwidth
- **Accurate byte counting** — Uses `filterResponseData()` for precise download measurement (handles chunked encoding)
- **Upload tracking** — Counts outgoing bytes via Content-Length headers
- **Time spent** — Tracks how long each domain is the active tab
- **Request breakdown** — Counts requests by type (document, script, XHR, image, etc.)
- **Persistent storage** — Data survives browser restarts via `storage.local`
- **Smart sorting** — Sort by data transferred, request count, time spent, or recency
- **Auto-pruning** — Removes entries older than 7 days, caps at 500 domains

## Installation

### Temporary (for development)

1. Open Firefox and navigate to `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on…**
3. Select the `manifest.json` file from this directory
4. The NetPulse icon appears in the toolbar — click it to see traffic stats

### From Source

1. Clone this repository
2. Open `about:debugging#/runtime/this-firefox`
3. Load `manifest.json` as a temporary add-on

## Usage

1. Browse the web normally
2. Click the NetPulse toolbar icon to see:
   - **Total downloaded/uploaded** bytes across all domains
   - **Request count** and **active domain count**
   - Per-domain breakdown with visual bar chart
3. Use the **Sort by** dropdown to reorder by data, requests, time, or recency
4. Click the **reset button** (circular arrow) to clear all data

## Architecture

```
browser-internet-monitor/
├── manifest.json          # MV3 manifest with webRequest + storage permissions
├── background.js          # Core traffic monitoring logic (event-driven)
├── popup.html             # Popup UI structure
├── popup.css              # Dark theme with responsive layout
├── popup.js               # Popup data fetching and rendering
├── icons/
│   ├── icon-48.svg        # Toolbar icon (48×48)
│   └── icon-96.svg        # High-res icon (96×96)
└── README.md              # This file
```

### Data Flow

```
[Network] → webRequest API → background.js → storage.local
                                                  ↑
                                          popup.js (reads via sendMessage)
```

### Background Script

- Listens to `onBeforeRequest` for request counting and byte filter installation
- Listens to `onSendHeaders` for upload byte estimation
- Listens to `onHeadersReceived` for download size estimation (non-document types)
- Tracks active tab via `tabs.onActivated` / `tabs.onUpdated` for time-spent
- Saves to `storage.local` every 30 seconds
- Prunes entries older than 7 days on each save

### Popup

- Fetches data from background via `runtime.sendMessage`
- Renders summary cards and scrollable domain list
- Sort preference persisted in `storage.local`
- XSS-safe: all domain names escaped before DOM insertion

## Permissions

| Permission | Why |
|---|---|
| `webRequest` | Monitor network requests |
| `storage` | Persist traffic data across sessions |
| `tabs` | Track which tab is active for time-spent |
| `<all_urls>` | Monitor traffic on all websites |

## Design Decisions

1. **filterResponseData for documents only** — Attaching byte filters to every sub-resource would be expensive. Documents use `filterResponseData()` for accuracy; sub-resources use Content-Length headers.

2. **30-second save interval** — Balances data safety with storage write frequency. Data is also saved on extension unload.

3. **7-day auto-prune** — Prevents unbounded storage growth while keeping recent history useful.

4. **500 domain cap** — Even without age-based pruning, the total entry count is bounded.

5. **www. stripping** — `www.example.com` and `example.com` are grouped together for cleaner stats.

## Browser Compatibility

- **Firefox 109+** (Manifest V3 support)
- Firefox retains `webRequest` blocking in MV3 (unlike Chrome)
- Uses `browser.*` API namespace (Firefox standard)

## License

MIT
