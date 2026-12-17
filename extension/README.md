# SubSense AI Usage Tracker (local development)

The extension is not published in the Chrome Web Store. Do not distribute it as a published product until the store listing and production extension origin are configured.

## Load locally

1. Start the SubSense backend and frontend.
2. Sign in to SubSense AI and open Analytics → How to Enable Automatic Tracking.
3. Review and accept the tracking consent checkbox, then choose Prepare extension connection. Copy the scoped token shown there.
4. In Chrome, open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select this `extension` directory.
5. Open the extension popup, paste the token, leave the API URL as `http://localhost:5000/api` for local development, then choose **Connect Usage Tracker**.
6. The popup asks for access only to the configured HTTPS API origin. Supported service-site host access is declared in `manifest.json`.

## What is recorded

While Chrome is focused and not idle, one heartbeat per minute records an observed coverage day for enabled subscriptions. If the active tab remains on a supported, connected provider domain across consecutive minute checks, a one-minute usage event is recorded. The first event requires a full observed minute, and repeated checks cannot count the same minute twice. The server accepts only the service domain, subscription ID, active minutes, and a random deduplication key. The extension does not send URLs, page titles, page content, messages, passwords, or unrelated browsing history. Missed network events are not replayed as activity.

Pause and resume in the popup. Disconnect from Analytics to revoke the stored extension connection. A paused/disconnected browser is not treated as evidence of non-use. Usage classifications use real active minutes in the rolling 30-day window: Frequently Used (300+), Moderately Used (60–299), Rarely Used (1–59). “Potentially Unused” is shown only after 30 observed coverage days with zero active minutes.

Supported service domains are currently Netflix, Spotify, YouTube, Disney+, Prime Video, ChatGPT, Microsoft 365, Adobe, Canva, and Notion. A subscription is tracked only when its service name maps to one of these supported providers.

## Production setup

Set `USAGE_EXTENSION_ORIGINS` on the backend to the published Chrome extension origin(s), comma separated. Configure the popup API base URL to the deployed HTTPS API. The extension token is scoped to `/api/usage/*` and expires after 90 days; it cannot be used as a normal SubSense account session.
