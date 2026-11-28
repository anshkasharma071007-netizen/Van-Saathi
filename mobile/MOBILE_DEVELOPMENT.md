# Running the mobile app

Initialize or update PostgreSQL as its owner using [the database setup](../docs/database.md#initialize-or-upgrade-a-local-database). The API connects as the restricted runtime role. In Terminal 1, from the ForestGuard-AI root, with the project's Python environment already installed:

```sh
source .venv/bin/activate
APP_ENV=development AI_MODE=auto \
  python -m uvicorn backend.main:app --host 0.0.0.0 --port 8000
```

Configure the real email sender, OTP secret and Geoapify key as described in [citizen services setup](../docs/citizen-services.md).

Use the same Wi-Fi network for the computer and phone. Find the computer’s Wi-Fi IP on macOS with `ipconfig getifaddr en0`, or read the active interface’s IP in Network settings. From the phone, open `http://<computer-ip>:8000/api/health`. A response confirms the connection before you start Expo. If it fails, check the host firewall, IP and Wi-Fi client isolation. Use AI_MODE=demo to exercise the failed-analysis and retry states. Restart with AI_MODE=auto to run the installed model.

In Terminal 2, from the same root:

```sh
cd mobile
npm ci
export EXPO_PUBLIC_API_URL="http://$(ipconfig getifaddr en0):8000"
npm run dev -- --host lan --clear
```

If Wi-Fi uses another interface or you are on another OS, substitute the IP from the connectivity check. Equivalently, set `EXPO_PUBLIC_API_URL` in `mobile/.env` using [the example](.env.example) and omit the export command. A physical phone’s `localhost` points at the phone. Changing the Expo public variable requires reloading the app with the updated bundle. This variable goes into client code, so it should contain an origin and no credentials.

Scan the Expo QR code with an Expo Go version compatible with the project's installed SDK, or open it in your development build. Allow local network access if the OS prompts. If the native runtime disallows HTTP, use a trusted HTTPS backend origin. The production app should also use HTTPS. Expo’s Metro tunnel only transports the bundle. The phone still needs separate reachability to FastAPI.

For browser development, the API defaults to Metro's hostname on port 8000. Visit `http://localhost:8081` or use the same hostname for both services. A web export can set `EXPO_PUBLIC_WEB_API_URL` when the API runs on another same-site origin. If the origins differ, include the exact web origin in `CORS_ORIGINS`. Web sessions use a same-site HttpOnly cookie. Native sessions use Expo SecureStore. A native development build must include the SecureStore module. Sign-out immediately hides private data. If a browser cannot confirm server sign-out, it keeps the sign-out pending across reloads and offers a retry. Native sign-out keeps the revocation pending across restarts until it can remove the server session and device registration.

Onboarding, reports, saved locations and alert searches share GPS, address search and map-pin selection. Remote notifications require the [Android development build and FCM credentials](../docs/citizen-services.md#android-eas-and-fcm).

## Citizen API

| Endpoint | Mobile use |
| --- | --- |
| `POST /api/citizen/email-otp/send`, `POST /api/citizen/email-otp/verify` | Send a six-digit email OTP and start a verified session. |
| `POST /api/citizen/locations/search`, `POST /api/citizen/locations/reverse` | Find addresses and resolve selected coordinates to a label. |
| `PUT /api/citizen/push/preferences`, `PUT /api/citizen/push/device` | Save notification consent and register an Android installation. |
| `GET /api/citizen/profile`, `PUT /api/citizen/profile` | Restore or edit the current profile and location. |
| `POST /api/citizen/sign-out` | Revoke the current session. |
| `GET /api/citizen/reports`, `POST /api/citizen/reports` | List owned reports and submit a report with optional photo and voice evidence. |
| `GET /api/citizen/reports/{reference}` and `…/{reference}/evidence` | Read an owned report and its private photo. |
| `POST /api/citizen/report-receipt` | Recover an owned receipt after an interrupted submission. |
| `GET /api/community/alerts?field_only=true&verified_only=true` | Read active, verified field alerts using a rounded submitted village center or a coarse GPS grid center. |
| `GET /api/community/villages` and `/api/community/guidelines` | Load supported villages, species, and safety guidance. |

See [reporting and public data](REPORTING_ASSUMPTIONS.md) for status mapping and alert sorting.

## Font assets

Inter and Fraunces were sourced from the Google Fonts repository's `ofl/inter` and `ofl/fraunces` directories and exported as static weights for consistent native rendering. The original SIL Open Font License notices are included beside the local font files. The leaf mark and app icons use the existing website artwork.

## Phase 2 lifecycle

My Reports and report details refresh every 10 seconds while active. They display the API's persisted lifecycle as Pending, Under Work, Rejected or Resolved. A rejection reason and an authority-confirmed species appear separately from original report fields. Nearby Alerts refreshes every 15 seconds while active and uses the existing distance check from the selected or saved location.

For Mac and phone startup, follow the [existing checkout instructions](../docs/setup.md#existing-macos-checkout-and-physical-phone-testing). Native acceptance still covers SecureStore after a full restart, expired sessions, failed sign-out, photo isolation during account switching, GPS, camera and gallery.

## Wildlife SOS

For an end-to-end rehearsal on an isolated development deployment, sign in as a citizen and go to **Profile → Emergency SOS**. Enter a callback number, enable Wildlife SOS, and allow foreground location. Tap **Wildlife SOS** in Profile or on Home. First try cancelling the three-second countdown. Then let it complete and check that the screen shows an emergency reference only after the API confirms receipt. On the authority site, open **Wildlife SOS** and check the phone, map marker, location timestamp, acknowledgement, resolution, and PDF. Interact with the dashboard once to let the browser enable the incoming SOS sound. You can also download a PDF from an ordinary report's detail view. The website's current language determines the PDF language.

An installed Expo development APK can exercise the in-app button from this checkout after the backend upgrade. Start Metro from `mobile/` using `npx expo start --dev-client` and open the project in that development APK. A previously installed release APK has the JavaScript bundle from its build, so use a new build or the updated Expo web app to test the new button.

The **Wildlife SOS** tile is included through the locally autolinked Android Expo module under `mobile/modules/wildlife-sos`. Build with the existing package ID and signing credentials. Keep the Android Firebase services file in its existing ignored path or supply it with the established `GOOGLE_SERVICES_JSON` build configuration. Set `EXPO_PUBLIC_API_URL` to the test deployment's API origin.

```sh
cd mobile
npm ci
npx expo prebuild --platform android --no-install
npx expo run:android
```

The local command requires Android Studio's SDK, a compatible JDK and an attached Android phone or emulator. It installs a development build. Alternatively, an authorized maintainer can explicitly start the existing signed APK profile with `npx eas-cli build --platform android --profile preview`. Install the resulting APK on the test phone, using the same signing key for an in-place update. For example, use `adb install -r /path/to/ForestGuard.apk`.

On Android 13 or later, tap **Profile → Emergency SOS → Add Quick Settings tile** and accept the system prompt. To add it manually, swipe down twice, tap **Edit** (often a pencil), and drag **Wildlife SOS** to the active tiles. Tap the tile from Quick Settings and unlock if prompted. Test both after a cold launch and with the app already running, and check denied permissions, disabled location, an expired session, and a lost connection.

## Offline submissions and voice reports

The updated app saves submissions before attempting delivery. Native uses AsyncStorage for the queue and app-private document storage for attachments. Web uses IndexedDB for the queue and its media. The queue is isolated by API origin and citizen account and contains no credentials. Native can restore a previously authenticated account offline after it has saved a SecureStore snapshot with the server's session expiry. Browser cookies still require online verification on reload. Signing out keeps queued reports and SOS available for the same account when it signs in again.

The app checks FastAPI reachability on startup and foreground return, every eight seconds while foregrounded, and on **Sync now** or **Retry**. Browsers also use the online event. Ready SOS entries run ahead of ready reports. Retry waits grow from five seconds to five minutes. Rejected submissions show **Action required**, and uncertain deliveries use the same ID to recover the receipt before resending. **Cancel pending SOS** is available while the app can confirm no attempt is in flight or awaiting confirmation. The app retains media until a server receipt is recorded and keeps up to 30 recent receipts for up to seven days. Foreground synchronization resumes on the next launch after an app force-stop.

**Record voice** accepts a voice-only report with a generated title or an optional custom title. Report category and incident location are still required. The microphone stops at 60 seconds or when the app leaves the foreground. Set `EXPO_PUBLIC_VOICE_MAX_SECONDS` to a value from 1 to 60 to shorten the recording limit. Web recording requires a browser with WebM/Opus or MP4 recording support and HTTPS or localhost. A browser reload also needs access to the web app itself.

### Install and build

From the repository root, install the updated backend dependencies and apply [migration 0013](../docs/database.md#offline-reporting-and-voice-evidence). Install the locked client dependencies with `npm --prefix frontend ci` and `npm --prefix mobile ci`.

An existing **Expo development APK** with AsyncStorage, SecureStore, FileSystem, Location and the Wildlife SOS tile can test the updated text/photo queue and in-app/tile SOS over Metro. The voice option is enabled only when the runtime has Expo Audio. An existing **installed release APK** needs a new build to receive this JavaScript. Native voice requires a new build with `expo-audio` and microphone permission.

Use the existing Android package, Firebase configuration and signing key. From `mobile/`, set `EXPO_PUBLIC_API_URL` to your isolated test API origin and run:

```sh
npx expo prebuild --platform android --no-install
npx expo run:android
```

Use a bundle-embedded test APK to test a cold launch with all radios off. On a phone configured for local test signing, set the same staging API origin and run `npx expo run:android --variant release` from `mobile/`. A Metro-only development client may need to reach Metro to reload the JavaScript bundle. For a same-key, in-place install of a separately prepared APK use `adb install -r /absolute/path/to/ForestGuard-test.apk`.

### Physical Android acceptance

1. Point the app and authority site at a disposable PostgreSQL/PostGIS staging deployment and separate private evidence storage. Use two test citizen accounts and officer accounts assigned to different test jurisdictions. Use controlled test email inboxes, a test callback number, and test evidence. Sign in online once to cache the session, confirm its location, enable SOS and grant foreground location. Add the Quick Settings tile on Android 13 or later. Confirm both clients can reach the staging API.
2. Enable airplane mode and turn off Wi-Fi. Open **New Report**, enter a title and category, capture and confirm GPS, attach a gallery photo and submit. See the local saved status without a server reference. Use **Home → Pending submissions** or **Profile → Report history → Pending submissions** to check the count. Repeat with a map pin when GPS is unavailable.
3. Still offline, tap the SOS tile and cancel within three seconds. Confirm no entry is added. Tap it again and let the countdown finish. Confirm **SOS saved — not delivered**, the retry and cancel controls, and the absence of an official reference. Cancel once to check it is removed, then save a new SOS to test delivery. Repeat with GPS disabled to verify that the app reports that no fix is available.
4. Force-stop and relaunch the bundle-embedded app while offline. Confirm both entries are still listed. Wait more than a minute, note the activation time, then re-enable connectivity with the app open. Confirm the SOS reaches the server before the regular report, each entry receives exactly one reference, and the officer sees activation, receipt, accuracy, and the stale-location flag. For the no-fix case, confirm central administration receives it without a location. Test foreground return and **Sync now** separately.
5. Select **Record voice**, deny microphone permission once, and then grant it. Record, stop, play, pause, delete and record again. Confirm the timer stops at the configured limit and that backgrounding stops capture. In airplane mode attach a photograph, choose category and location, and submit without typing a title or description. Reconnect and confirm the photo and audio arrive together. To interrupt the upload, use a large supported photograph on a throttled test connection, wait for **Sending**, then disable Wi-Fi. Reconnect and verify the same reference is recovered or the media are retried together.
6. To rehearse a lost acknowledgement deterministically, have a test proxy forward the next report POST to staging, wait for HTTP 201 from FastAPI, and return HTTP 503 to the handset. For SOS, forward the next POST and replace upstream HTTP 200 with 503. Restore pass-through, tap **Retry**, and verify that each receipt recovers the original reference without a second record. The automated suite covers the same failure outcome and concurrent retries.
7. With an entry queued, sign out and sign in as the second citizen. Confirm the first citizen's queue and media are hidden. Sign back in as the first citizen and confirm delivery resumes. On staging, expire a test session from the database, then reconnect and verify that delivery pauses until the same citizen signs in again. Keep a copy of the staging references for comparison.
8. As the assigned officer, open the voice report. Play, pause, seek, download the audio, and confirm the photo is available. Copy the authenticated voice route from the browser Network panel. Verify that the route returns 401 without an authority credential and 404 for the officer assigned to a different jurisdiction. Verify normal review actions and export the voice report and SOS PDFs in English and Hindi. Check the voice PDF shows the audio duration and reference, then submit a plain text report online as a regression check.
