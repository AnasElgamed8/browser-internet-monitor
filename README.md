# NetPulse — Traffic Monitor v2

A Firefox MV3 extension for real-time per-domain network traffic monitoring with advanced features.

## Features

### 📊 Data Plan Tracking
- Set a monthly data cap (in GB)
- Visual progress bar with color-coded states (green → orange → red)
- Browser notifications at 80% and 100% usage
- Auto-reset at the start of each month via Alarms API
- Monthly usage history archived for 12 months

### 🕐 Time Filtering
- **Today** — traffic from midnight today
- **Week** — traffic from the current ISO week
- **Month** — traffic from the current calendar month
- **All Time** — cumulative totals

Domain list and summary stats update instantly when switching periods.

### 🏠 Local vs Internet Classification
- RFC1918 private IPs (10.x, 172.16-31.x, 192.168.x)
- Loopback (127.x), link-local (169.254.x), CGNAT (100.64-127.x)
- Local domain suffixes (.local, .lan, .home, .internal, .localhost)
- IPv6 private ranges (::1, fe80::, fc/fd::)
- Visual badge (🏠) distinguishes local domains in the list

### 🔄 Sorting
- **By Data** — highest bandwidth consumers first
- **By Requests** — most active domains first
- **By Recent** — most recently seen first

### 🌙 Dark Theme UI
- Firefox Proton-inspired dark theme with CSS custom properties
- Automatic light theme via `prefers-color-scheme`
- Compact 400×600 popup with smooth transitions
- Modern card layout with tabbed navigation
- Settings modal for data cap and display preferences

## Architecture

```
manifest.json      — MV3 manifest with alarms, notifications, dns permissions
background.js      — Traffic recording, classification, alarms, notifications
popup.html         — Popup structure with settings modal
popup.css          — Firefox Proton dark/light theme
popup.js           — Popup logic: filtering, sorting, data plan display
icons/             — SVG icons at 48px and 96px
```

## Permissions

| Permission | Purpose |
|---|---|
| `webRequest` | Monitor network requests |
| `storage` | Persist traffic data and settings |
| `tabs` | Associate requests with tabs |
| `alarms` | Periodic save, cleanup, monthly reset |
| `notifications` | Data cap warning alerts |
| `dns` | Resolve hostnames for local classification |
| `<all_urls>` | Monitor traffic on all sites |

## Installation

1. Open `about:debugging#/runtime/this-firefox`
2. Click "Load Temporary Add-on"
3. Select `manifest.json` from this directory

## Usage

1. Click the NetPulse icon in the toolbar
2. Switch between time periods using the tabs
3. Sort domains by data, requests, or recency
4. Click ⚙ to set your monthly data cap
5. Get notified when approaching or exceeding your cap

## Build

No build step required — pure vanilla JS/CSS/HTML.
For development, use `web-ext`:

```bash
web-ext run          # Launch Firefox with the extension loaded
web-ext build        # Package for distribution
```

## Version History

- **v2.0.0** — Data plan tracking, time filtering, local/internet classification, sorting, dark theme
- **v1.0.0** — Basic per-domain traffic monitoring with webRequest API
