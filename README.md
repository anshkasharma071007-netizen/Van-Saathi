# Forest Guard AI

**AI-assisted wildlife incident management and location-based public safety.**

Forest Guard AI connects citizens and forest authorities through a mobile reporting application, an AI-assisted surveillance pipeline and a geospatial authority dashboard. It converts wildlife observations into actionable incident records, routes them to the responsible jurisdiction and distributes verified safety warnings to nearby citizens.

The objective is to reduce the time between a wildlife encounter, authority awareness and public warning — while protecting sensitive wildlife locations and retaining human oversight.

> **Project status:** Hackathon prototype with a working cloud-connected database, Android development application and authority website. The backend currently runs on a development machine. Simulated demonstration records are labelled; real uploaded media can be analysed by the AI pipeline. This is not an official forest department service or a field-validated emergency response system.

## 1. Problem statement

Communities near forests and wildlife corridors face potentially dangerous encounters with wild animals. Effective response requires timely reporting, accurate location information, reliable identification, coordination between responsible authorities and communication with nearby residents.

| Challenge | Consequence |
| --- | --- |
| Fragmented or manual reporting | Delayed awareness and incomplete incident records |
| Uncertain species identification | Difficult initial assessment and prioritisation |
| Multiple administrative jurisdictions | Reports may reach the wrong responsible authority |
| Limited location-specific warnings | Nearby citizens may remain unaware of reported risks |
| Complicated reporting during emergencies | Citizens may be unable to complete lengthy forms safely |
| Connectivity and literacy barriers | Remote communities may struggle to submit reports |
| Exposure of sensitive wildlife coordinates | Potential misuse of location information |

## 2. Proposed solution

A unified, two-sided platform that combines citizen participation, AI-assisted surveillance, geographical intelligence and authority-led response.

| Citizen mobile application | Forest authority website |
| --- | --- |
| Email OTP authentication | Authenticated, jurisdiction-scoped access |
| Photo-based wildlife reports with location | Incoming reports and evidence review |
| Personal report history and status updates | AI-assisted image and video analysis |
| Nearby wildlife warnings and risk map | Geospatial incident and surveillance map |
| Severity-based proximity notifications | Risk assessment and verification |
| Wildlife SOS without mandatory evidence | Priority SOS queue, callback and resolution |
| English and Hindi interfaces | Analytics, CSV exports and PDF incident records |

The platform does not replace forest officials. AI supports identification and prioritisation; authorised officials retain responsibility for verifying reports and issuing public warnings.

## 3. End-to-end workflow

1. **Observe:** A citizen encounters wildlife and submits a photograph, description and location using the mobile app. GPS, address search and manual map selection support location capture.
2. **Analyse:** The FastAPI backend validates the submission and uses YOLO-World and CLIP for supported wildlife identification tasks.
3. **Route:** PostgreSQL/PostGIS determines the jurisdiction associated with the incident coordinates. The responsible officer receives the report; unmatched locations follow central review.
4. **Assess:** The risk engine evaluates species and available contextual factors, producing an explainable initial assessment.
5. **Verify:** The forest officer reviews evidence, corrects identification or severity if necessary, and approves or rejects the report.
6. **Warn:** Eligible verified, active incidents become privacy-preserving public warnings. Nearby opted-in citizens receive relevant notifications.
7. **Respond:** Officers acknowledge and resolve incidents, retain activity history and export administrative records.

```mermaid
flowchart TD
    A[Citizen mobile app] --> C[FastAPI backend]
    B[Authority camera media upload] --> C
    C --> D[YOLO-World and CLIP inference]
    C --> E[PostGIS jurisdiction routing]
    D --> F[Risk assessment]
    E --> G[(Supabase PostgreSQL)]
    F --> G
    C --> H[(Private evidence storage)]
    G --> I[Responsible forest officer]
    H --> I
    I --> J{Authority verification}
    J -->|Approved and eligible| K[Public risk map and alerts]
    J -->|Rejected or resolved| L[Status and audit history]
    K --> M[Expo Push and Firebase FCM]
    M --> A
    A -->|Wildlife SOS| N[Private priority SOS queue]
    N --> I
```

## 4. Core features and innovation

### 4.1 AI-assisted wildlife identification

- YOLO-World v2 (`yolov8s-worldv2.pt`) localises animals in uploaded images and sampled video frames.
- CLIP ViT-B/32 assists species classification using image-text similarity against supported regional wildlife labels and negative prompts.
- Low-confidence observations can remain unidentified rather than being forced into a species category.
- The surveillance workflow accepts recorded camera media associated with a registered camera station. Annotated results, confidence and evidence support officer review.
- Inference runs on the backend machine; a separate training pipeline is not required for this demonstration.

**Deployment potential:** The same frame-based inference models could process network camera streams through a future video-ingestion layer. Continuous CCTV integration, real-time throughput and multi-camera capacity have not been validated. Recorded media analysis demonstrates the inference mechanism, not a deployed live surveillance network.

### 4.2 Geospatial jurisdiction management

The system uses PostGIS spatial queries and stored jurisdiction polygons to assign incidents geographically. Officers share one database but access only their authorised regions. Central administrators retain cross-jurisdiction oversight and handle unmatched reports.

| Demonstration region | Purpose |
| --- | --- |
| Greater Noida, Uttar Pradesh | Live citizen reporting and local workflow demonstration |
| Mohan–Corbett landscape, Uttarakhand | Populated wildlife activity and multi-jurisdiction demonstration |

Both regions use approximate demonstration boundaries, not certified government boundaries. The Mohan dataset contains fabricated observations persisted as database records, not hardcoded dashboard values. Simulation records and representative evidence are labelled and excluded from real public emergency alarms.

### 4.3 Explainable risk assessment

The platform distinguishes low, moderate and high severity. Camera-based risk assessment considers configured factors such as proximity, recency, frequency, incident history, movement indicators and species weighting. Citizen reports use species and available context; officers can review and correct the final assessment.

The system distinguishes inferred movement from actual telemetry. It does not claim to track an animal's live GPS position or predict its exact path.

### 4.4 Proactive wildlife proximity warnings

The existing Expo Push/FCM worker delivers ordinary nearby notifications and severity-based urgent alerts. Urgent alerts require opt-in consent and a verified, active, non-simulated incident.

| Final authority severity | Notification policy |
| --- | --- |
| Low | Ordinary nearby warnings using the citizen's 5, 10, 20 or 25 km preference |
| Moderate | Urgent notification within a configurable default radius of 2 km |
| High | Urgent notification within a configurable default radius of 5 km |

- Saved-location alerts can arrive while the application is backgrounded or closed, subject to Android and delivery restrictions.
- Current-location monitoring operates while the app is in the foreground with permission.
- Persistent deduplication prevents repeated urgent warnings for the same incident unless its severity increases.
- The urgent alert policy uses a 24-hour sighting eligibility limit and push expiry of up to ten minutes.
- Separate high-importance Android channels support distinctive vibration and bundled warning/alarm sounds (1.5 seconds and 3.6 seconds respectively).
- Public maps show approximate sighting areas, not exact protected coordinates or predicted danger boundaries.

The radii are demonstration defaults, not scientifically established safe distances. Custom sound playback depends on the installed native build and device settings. Push delivery is best effort and does not override Do Not Disturb or system permissions.

### 4.5 Wildlife SOS: rapid emergency reporting

Citizens can initiate a private emergency request without taking a photograph, identifying a species or completing a detailed form.

```mermaid
flowchart LR
    A[In-app SOS or Android Quick Settings tile] --> B[3-second cancellation window and GPS]
    B --> C[Authenticated SOS request]
    C --> D[PostGIS jurisdiction routing]
    D --> E[Priority authority queue]
    E --> F[Callback, acknowledge and resolve]
```

- Fresh foreground GPS and a previously configured callback number reduce emergency interaction.
- A reference number is shown only after the API confirms receipt.
- Authorised officers see the contact number, coordinates, timestamps, status and audit history.
- The authority website provides a pending count and incoming sound where browser permissions allow it.
- SOS records remain private and do not automatically create public wildlife warnings.
- The Android Quick Settings integration has been implemented in a native Expo module; native compilation and physical tile verification were still pending at the latest recorded implementation checkpoint.

The user must grant permissions and configure the callback number. An entered phone number is not necessarily verified. An SOS is not a guarantee of immediate assistance.

### 4.6 Accessible reporting and intermittent connectivity — next development milestone

The following upgrades are planned for the next feature branch and are **not counted as completed** in this README:

| Planned upgrade | Intended behaviour |
| --- | --- |
| Persistent offline report queue | Preserve reports, media, original GPS and timestamps on the device |
| Offline SOS | Save undelivered requests, prioritise retry and clearly distinguish saved from delivered |
| Automatic synchronisation | Retry when connectivity and backend access return; prevent duplicates with idempotency keys |
| Voice reporting | Allow a citizen to choose a written description or a short voice recording |
| Authority audio playback | Review private recordings directly without requiring transcription |

Background synchronisation will be subject to OS scheduling, authentication and connectivity. An offline SOS cannot reach an authority until connectivity returns. The design must preserve event time, show delayed delivery and avoid implying emergency assistance is already on its way.

### 4.7 Administrative intelligence and exports

The authority website combines report review, monitoring uploads, GIS intelligence, wildlife activity, incident alerts and analytics. Officers can inspect evidence and response history, export analytical data as CSV and download individual wildlife report or SOS records as PDFs.

PDF generation supports English and Hindi, available private evidence and simulation labels. Export access follows the same jurisdiction permissions as report details.

### 4.8 Bilingual and inclusive experience

The mobile application and website support English and Hindi with persistent language preferences. Clear reporting controls, location selection, status feedback and the streamlined SOS workflow aim to reduce interaction barriers. Voice and offline reporting are the next accessibility improvements.

## 5. Technical architecture and stack

| Layer | Technology | Purpose |
| --- | --- | --- |
| Citizen app | React Native, Expo, TypeScript | Android application, reporting, permissions, notifications |
| Authority website | React, Vite, Tailwind CSS | Dashboard, review, analytics and administrative operations |
| Backend | Python, FastAPI, Pydantic | Authenticated APIs, validation, business logic and inference orchestration |
| AI | YOLO-World v2, CLIP ViT-B/32, PyTorch | Animal localisation and visual classification |
| Media processing | OpenCV | Image/video frame processing and annotation |
| Database | Supabase PostgreSQL, PostGIS | Persistent data, spatial routing and geographical queries |
| Data access | SQLAlchemy, Alembic | ORM and versioned schema migrations |
| Evidence | Private Supabase Storage | Controlled media storage and retrieval |
| Maps | Leaflet, OpenStreetMap | Interactive maps, jurisdiction and risk visualisation |
| Address search | Geoapify | Location autocomplete and geocoding |
| Citizen authentication | Email OTP via Brevo, secure session storage | Account verification and session continuity |
| Notifications | Expo Push Service, Firebase Cloud Messaging | Android report updates and nearby warnings |
| Analytics | Recharts | Data-driven operational charts |
| Native Android | Expo native modules, Android TileService | Quick Settings SOS integration |
| Testing | pytest, mobile/localisation tests, frontend builds | Regression and integration verification |

The current development deployment consists of a FastAPI backend and React website running on a development machine, an installed Android development APK connected to Metro, and cloud-hosted database and evidence storage. Cloud data persistence does not imply the API is publicly deployed. A hosted HTTPS backend and standalone APK remain deployment milestones.

## 6. Security, privacy and integrity

- Authenticated citizen sessions and authority role-based access control.
- Backend-enforced jurisdiction scoping for reports, evidence, alerts, maps and exports; not merely UI filtering.
- Restricted database runtime role, private owner migration credentials and TLS-protected cloud connectivity.
- Private media storage and authorised evidence retrieval.
- Exact SOS coordinates and callback details restricted to authorised officials.
- Approximate public wildlife locations to reduce sensitive location exposure.
- Human verification before eligible citizen sightings generate public warnings.
- Simulation labels and notification suppression for fabricated demonstration incidents.
- Notification consent, deduplication and expiry; audit history for authority actions.
- No public production credentials, private keys or connection strings belong in this README or Git history.

## 7. Implementation status and validation

| Capability | Status |
| --- | --- |
| Android citizen application and authority website | Working development application |
| Cloud PostgreSQL/PostGIS and private evidence storage | Integrated |
| Email OTP and Android push notifications | Implemented; prior physical delivery verified |
| AI image/video analysis | Implemented; recorded media demonstration |
| Multi-jurisdiction routing and access controls | Implemented |
| English/Hindi localisation | Integrated |
| Proximity warnings and custom audio assets | Implemented; final device regression needed |
| In-app SOS and authority SOS queue | Implemented; user reported feature working |
| PDF report and SOS export | Implemented; user reported feature working |
| Android Quick Settings native tile | Implemented in code; native/device verification pending |
| Offline reporting and SOS queue | Planned / next implementation |
| Voice-based reporting | Planned / next implementation |
| Hosted API and standalone release | Pending |

### Evidence of engineering validation

Latest reported SOS/PDF implementation checkpoint:

- **112 backend tests passed** on isolated PostgreSQL/PostGIS and also on SQLite.
- **22 mobile and localisation tests passed.**
- Frontend production build, mobile type checking, Expo prebuild and Android JavaScript export passed.
- Browser testing covered SOS cancellation, network failure/retry, officer actions, Hindi interface and both PDF downloads; Hindi PDF rendering and pagination were visually checked.

These are reported development results, not an independent certification or a guarantee that every native feature works on every device. Rerun the suites after the next integration.

The original AI smoke evaluation used six reference photographs and reported six correct top-1 classifications. This is **not an accuracy benchmark**. A larger representative dataset, per-species precision/recall, false-positive analysis, night/low-resolution testing and inference latency measurement are required before making field-performance claims.

## 8. Impact, feasibility and scaling

**Intended beneficiaries:** Forest-fringe communities, rural residents, forest range officers, wildlife response teams and conservation administrators.

**Expected benefits (not measured outcomes):** Faster structured reporting, better geographical coordination, more accessible submission, timely local awareness and consistent incident documentation. Protecting wildlife locations while informing citizens supports coexistence rather than indiscriminate intervention.

**Scaling approach:** Provision additional jurisdiction polygons and officer assignments within the shared system. Separate inference workers from API traffic as volume grows, introduce reliable job processing and monitoring, and evaluate edge inference for remote camera deployments. Partner with forest departments for official boundaries, escalation protocols and field validation.

**Suggested pilot evaluation:** Report-to-review latency, warning delivery latency, duplicate rate, jurisdiction routing accuracy, officer acknowledgement time, offline recovery rate, usability in local languages and species-level detection performance. No measured reduction in conflict incidents or lives saved is claimed.

## 9. Hackathon presentation and demonstration

### Three-sentence pitch

Forest Guard AI is an AI-assisted wildlife monitoring and public safety platform that connects citizens with forest authorities through geospatial incident management. Citizens submit sightings or emergency SOS requests, while authorities use AI-assisted identification, surveillance media analysis and jurisdiction-specific dashboards to verify and manage incidents. Verified risks can trigger location-based mobile warnings, enabling better-informed communities and coordinated authority response.

### Suggested PPT storyline

| Slide | Core message |
| --- | --- |
| 1. Title and vision | Connect wildlife detection to actionable public safety |
| 2. Problem | Fragmented reporting, delayed awareness, jurisdiction and accessibility barriers |
| 3. Solution | Citizen app + authority dashboard + AI + GIS |
| 4. User journey | Sighting → analysis → routing → verification → notification |
| 5. Innovation | Jurisdiction isolation, human oversight, proximity alerts and rapid SOS |
| 6. Technology | Explain technologies through the incident workflow, not a logo wall |
| 7. Working product | Current mobile and authority screenshots, real inference and report lifecycle |
| 8. Validation | Automated tests, real integration, honest AI evaluation limits |
| 9. Impact and scalability | Regional rollout, pilot metrics and field validation |
| 10. Roadmap | Offline/voice reporting, hosted API, standalone release and operational pilots |

### Recommended live demo (5–7 minutes)

1. Open the Mohan officer dashboard and explain that its populated dataset is simulated, stored in the actual cloud database.
2. Switch to the Greater Noida officer and submit a controlled citizen report with an image and appropriate location.
3. Show the AI result and geographical assignment; review and verify the report in the appropriate authorised test environment.
4. Demonstrate the citizen risk map and targeted notification on a consenting test device.
5. Show that the other jurisdiction cannot access the report.
6. Demonstrate in-app Wildlife SOS, callback information, acknowledgement and PDF download.
7. Show Hindi localisation and, if time permits, recorded surveillance media analysis.

Use isolated test accounts and controlled test incidents for any notification demonstration. Do not broadcast fabricated emergency warnings to real users. Add offline/voice reporting to the demo only after implementation and verification; show the native Quick Settings tile only after physical testing.

## 10. Development setup

### Prerequisites

Python 3.11+ (current development environment uses Python 3.12), Node.js 20+, an authorised Supabase/PostGIS project for cloud mode, and the appropriate Expo Android development APK. AI inference requires the existing model weights and full inference dependencies. See [setup](docs/setup.md), [database](docs/database.md) and [citizen services](docs/citizen-services.md) for configuration details.

From the repository root, for a fresh environment:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix mobile ci
```

On Windows PowerShell, activate with `.venv\Scripts\Activate.ps1`. Use `requirements-core.txt` for the documented non-inference setup; `AI_MODE=demo` does not provide real inference. Configure ignored environment files through an authorised project maintainer. Do not initialise or seed a shared cloud database as part of routine startup.

### Run the cloud-connected development system

**Terminal 1 — API (repository root):**

```bash
FOREST_GUARD_DB_MODE=cloud SEED_ON_START=false EXPO_PUSH_ENABLED=true \
  .venv/bin/python -m uvicorn backend.main:app --host 0.0.0.0 --port 8000
```

Verify `http://localhost:8000/api/health`. API documentation is available at `http://localhost:8000/docs` in development.

**Terminal 2 — Authority website (repository root):**

```bash
npm --prefix frontend run dev
```

Open `http://localhost:5173`.

**Terminal 3 — Android development application (repository root):**

Set `EXPO_PUBLIC_API_URL` in the ignored `mobile/.env` to the reachable backend origin. For LAN development, use the computer's current local IPv4 address and port 8000. Connect both devices to the same network.

```bash
cd mobile
npx expo start --dev-client --lan
```

Scan the Metro QR code inside the installed development application. A network change may require updating the API origin and restarting Metro. The Expo development tunnel does not automatically expose the backend.

### Database changes and native builds

The latest documented SOS migration is Alembic revision `0012`. Apply migrations as the authorised database owner, then grant only the documented runtime permissions. See [database instructions](docs/database.md) and [citizen services](docs/citizen-services.md). Never reset or reseed a shared database just to run the application.

Custom notification sounds and native Quick Settings integration require a compatible native APK. See [mobile development](mobile/MOBILE_DEVELOPMENT.md). A development build uses Metro; a standalone preview build needs a reachable backend origin configured before building. Neither requires publishing private credentials.

### Model weights and testing

The original project uses `yolov8s-worldv2.pt` in the repository root and CLIP `ViT-B-32.pt` in the model cache. Weights are excluded from Git. Verify the current runtime configuration before a real inference demonstration.

```bash
.venv/bin/python -m pytest -q
npm --prefix frontend run build
```

Use isolated test databases and the mobile test/type-check scripts defined in `mobile/package.json`. Do not run destructive tests against shared Supabase. See [testing](docs/testing.md).

## 11. Repository structure

```text
backend/       FastAPI APIs, models, schemas and domain services
ai_engine/     Wildlife inference, classification and annotation
geospatial/    Geospatial analysis and risk utilities
frontend/      React authority website and localisation
mobile/        Expo citizen app, localisation, assets and native modules
demo_data/    Demonstration assets and configuration
docs/         Setup, architecture, database, testing and AI limitations
tests/        Backend regression and integration tests
tools/        Provisioning, seeding and evaluation utilities
```

## 12. Known limitations and next steps

- No continuous CCTV network, GPS collar integration or government surveillance access has been demonstrated.
- AI identification is not field-validated and can be inaccurate in poor visibility or for visually similar species.
- Jurisdiction polygons and alert radii are approximate demonstration configurations, not official boundaries or validated safety distances.
- Push notifications and emergency response are not guaranteed; current-location proximity checks are foreground-only.
- Urgent warning age limits need field-informed expiry and renewal policies.
- Native SOS shortcut compilation and physical testing, offline and voice reporting, hosted backend deployment and standalone APK regression remain to be completed or confirmed.
- Production operation requires credential rotation, HTTPS deployment, monitoring, backups, load testing, data-retention rules and formal authority partnerships.

## 13. Documentation and credits

| Resource | Purpose |
| --- | --- |
| [Setup](docs/setup.md) | Installation and configuration |
| [Architecture](docs/architecture.md) | Technical design (check against current implementation) |
| [Database](docs/database.md) | Database configuration and migrations |
| [Citizen services](docs/citizen-services.md) | OTP, notifications and proximity alerts |
| [Mobile development](mobile/MOBILE_DEVELOPMENT.md) | Android development and native SOS |
| [AI limitations](docs/ai-limitations.md) | Model design and evaluation caveats |
| [Testing](docs/testing.md) | Test strategy |
| [API](docs/api.md) | API reference notes |
| [Image credits](docs/image-credits.md) | Wildlife imagery attribution |

Earlier screenshots and architecture diagrams in `docs/` may predate the current cloud/mobile implementation. Capture fresh screenshots from the running product for the final pitch rather than presenting obsolete screenshots or design mockups as implemented functionality.

Basemap © OpenStreetMap contributors. Wildlife reference imagery is attributed in the project image credits; model and dependency licences remain applicable. No government affiliation or endorsement is implied.
