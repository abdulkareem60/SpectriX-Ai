# SpectriX AI website v1: design handover

Figma file: https://www.figma.com/design/aul49PR0zr28gbrtKUBORz (3 pages: *Design system*, *Pages — desktop & mobile*, *Assets & specs*).
Spec it implements: [SpectriX AI website architecture and page specifications](https://claude.ai/artifact/XUNgajZzTUWU81BPDp789q).
Brand name: **SpectriX AI** (owner approval 2026-12-27, `docs/decisions.md` A1).

Nothing here is application code. This folder is not committed.

## State of the Figma work (2026-12-27)

| Deliverable | State |
|---|---|
| Tokens: 29 colour + 14 space/radius variables, 14 Inter text styles, 1 elevation style | Built |
| Components: icons (8), logo (light, on ink), Button (4 variants × 2 sizes), Status badge (4), Section header, FAQ row, Text link, Nav desktop/mobile, Footer desktop/mobile, Footage frame, Capability card, Plan card, Incident card (product UI), CTA band | Built |
| Home: desktop 1440 and mobile 390 | Built, checked by screenshot |
| Platform: desktop 1440 and mobile 390 | Built; desktop checked by screenshot, then the camera tiles were fixed to a 2×2 grid without a second check |
| AI Capabilities: desktop 1440 | Built; **not checked by screenshot** |
| AI Capabilities mobile, Solutions desktop and mobile, Pricing desktop and mobile | **Not built.** Specs below are ready to build |
| Prototype links, footage caption wrap fix, canvas tidy (component overlaps on the Design system page) | **Not done** |

**Why it stopped.** The Figma account is on the Starter plan with a View seat, which allows 20 Figma MCP calls a month, and the limit was reached during the build. Every Figma call, writes included, now returns the limit error. To continue, either upgrade the seat to Full (Professional plan: up to 5,000 calls a day) or wait for the monthly reset. The Starter plan also caps a file at 3 pages, so pages are grouped as frames on one page.

## Visual direction

"Evidence, not hype": light editorial pages (`bg/page` #F8F9F7), ink text (#101C2C) and one brand colour (#0A6C7E). Real footage always sits in a dark frame with a caption. Cyan (#65D9E8) marks people, amber (#F1C46F) marks zones and red (#FF6B6B) marks an alert, the same in every picture. There are no gradients, glows, stock photos of people being watched or decorative 3D. Inter is the product font (`frontend/app/layout.tsx`).

## Asset register

Every footage asset combines:
- footage from the MEVA dataset (Kitware/IARPA, **CC BY 4.0**, staged with consenting participants);
- person boxes from the project's own detector (YOLO26s + ByteTrack), stored in `frontend/public/footage/*.json`;
- a restricted-zone rule replayed offline on those boxes (body centre, 3-frame confirm, 5-frame exit; the same logic as `worker/nigah_worker/rules.py`).

Zones are drawn for demonstration. The pictures are therefore real recorded video with real detector output; they are **not** a live product recording and not a customer site. Captions must say "Recorded footage".

| File (`assets/`) | Source clip | What it shows | Used on |
|---|---|---|---|
| `hero-loop-1280x720.mp4` / `.webm`, `hero-loop-960x540.mp4` (622 KB), `hero-loop-mobile-576x720.mp4`, `hero-loop-poster-1280x720.jpg` | loading-dock | 30 s loop; two people walk into a restricted bay; boxes turn red once entry is confirmed | Home hero |
| `hero-1-watching-*` (1600×900, 800×450, 720×900) | loading-dock, detector frame 125 (15.6 s) | Before entry: zone amber, people cyan | Home steps, AI Capabilities |
| `hero-2-entry-*` | loading-dock, detector frame 165 (20.6 s), first confirmed entry | Entry confirmed, box red "In zone" | Home steps, Platform console tile |
| `incident-snapshot-640x480.jpg` | loading-dock, same frame, no overlay | The snapshot an incident stores | Incident card |
| `cap-restricted-zone-1600x900.jpg` | east-corridor | Person inside a corridor zone | Capability cards, Platform |
| `cap-person-detection-1600x900.jpg` | staff-parking | 11 people tracked in a car park | Capability cards |
| `cap-people-counting-1600x900.jpg` | south-entrance | "In zone now: 5" | Capability cards, Platform |
| `cap-tracking-lobby-1600x900.jpg` | main-lobby | People tracked across a lobby | Platform (mobile module) |
| `generated/industry-*.png` and `-1200x800.jpg` (warehouse, manufacturing, retail, commercial property, education) | **AI-generated** with Figma `generate_image` (gpt-image-2.5-flare), using Figma AI credits | Empty sites, no people | Industry tiles only, always tagged "Illustrative image" |

Rules:
- Credit MEVA in the footage caption and on `/legal/credits`: "Footage: MEVA dataset, Kitware Inc. and IARPA, CC BY 4.0. Cut, resized, annotated."
- Generated images never go in a Footage frame and never illustrate a detection result.
- Before replacing illustrative images with photos, take them on real sites with the owner's written permission and no identifiable people.
- Regenerate all footage assets with `python scripts/render_assets.py <footage folder> <out folder>`.

**Not produced, and why:**
- *Google Flow video:* no Google Flow tool is available in this environment. Also, by the brief's own rule, a generated video could not show product behaviour.
- *Screen recording of the real console:* this needs a sign-in, which Claude may not enter. The owner or a teammate should record it. The incident card and console in Figma are design renditions and are labelled so.

## Video and motion specs

| Element | Behaviour |
|---|---|
| Hero loop | `<video muted playsinline loop preload="metadata" poster>`. Serve WebM first, then MP4; `960x540` under 768 px wide; `576x720` crop on phones. Autoplay only when `prefers-reduced-motion: no-preference` and `navigator.connection.saveData` is false; otherwise show the poster with a Play button. Always show a visible Pause control (WCAG 2.2.2). Pause when off screen (IntersectionObserver). Size budget ≤ 1 MB on mobile. |
| Event timeline under the hero | Steps light up in sync with the video's first confirmed entry (20.6 s). The clock times shown in the Figma timeline (17:31:38, 17:31:44) are example labels, not timestamps from the clip. Without video, all steps are shown at once. |
| Incident card | Slides up 12 px and fades in over 240 ms when the video reaches the entry; static when motion is reduced. |
| Section entry | No scroll-triggered animation of text. Images fade in once loaded (150 ms). |
| Hover | Cards: border to `border/strong`, no lift. Buttons: background to the `-hover` token, 120 ms. |
| Mega menu | Opens on click, 160 ms fade; Esc closes; focus moves into the panel. |
| Carousel (mobile capabilities) | CSS scroll-snap, the next card peeks by 40 px, no auto-advance. |

## Responsive and performance

- Breakpoints: 390 (phone), 834 (tablet: two-column grids, desktop nav collapses to the menu button below 1024), 1440 (desktop, 1312 content width, 64 px margins).
- Images: AVIF/WebP with JPEG fallback, `srcset` 800/1200/1600, lazy-loaded below the fold, with explicit width and height to avoid layout shift. Hero poster `fetchpriority="high"`.
- Targets: LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 at p75.
- Contrast: all text tokens on their backgrounds are AA or better. Detection colours are used only inside footage, never as text on light surfaces.

## Specs ready to build (pages blocked by the Figma limit)

Build these from the existing components; all copy is draft.

### AI Capabilities, mobile 390
1. Nav.
2. Hero: eyebrow, H1, lede.
3. Status legend as three rows.
4. Filter chips in a horizontal scroll.
5. The four groups as stacked capability cards at full width (media 16:9).
6. "How the zone rule works": three frames stacked, then a 2-column parameter list.
7. "Not offered" list.
8. Request form: email field and full-width button.
9. CTA.
10. Footer.

### Solutions hub (T8), desktop 1440 and mobile 390
1. **Hero:** H1 "Find what SpectriX AI does for a site like yours". Lede. Three tabs: Industries, Use cases, Teams (Teams marked "Phase 2", disabled).
2. **Industries grid:** 5 tiles. Each has an illustrative image (4:3), the industry name, three typical zones, and the restricted-zone capability badge (Early access). Use the five generated images.
3. **Use cases:** 4 rows.
   - Restricted-area intrusion: Early access.
   - After-hours monitoring: Early access, with the inline note "Supervised sessions of up to 60 minutes today".
   - Workplace safety zones: Early access.
   - Occupancy monitoring: Planned.
   - Each row has an image (recorded footage for Early access, none for Planned), one sentence and a link.
4. **"How a pilot works" strip:**
   - Demo: 30 min.
   - Pilot with written pass criteria.
   - Decision.
5. **Proof:** "Results pending" card, the same component as on Home.
6. CTA.
7. Footer.
8. **Mobile:** tabs become a segmented control; tiles become a list with 72×56 thumbnails, as on Home mobile.

### Pricing (T10, launch state = quotation based), desktop 1440 and mobile 390
1. **Hero:** H1 "How SpectriX AI pricing works". Lede: "You pay for the cameras you monitor. There are no video storage fees, because no video is archived. Plans are quoted while early access runs." No billing or currency switch.
2. **Plan cards** (Plan card component, 4 across, 1 column on mobile). Every price reads "Pricing on request".
   - **Pilot:** Early access. "Prove it on your site." Supervised pilot, written pass criteria, up to 4 cameras. Button: "Ask about a pilot".
   - **Essentials:** Early access. "One site, phone and laptop cameras." Button: "Request a quote".
   - **Professional:** Planned. "Several sites, CCTV cameras, team roles." Button: "Join the list".
   - **Enterprise:** Planned. "SSO, custom terms, on-site options." Button: "Talk to us".
3. **Every plan includes:** the six items from Platform ("Included, whatever you choose").
4. **What drives the price:** number of cameras, hours monitored per day, plan. Plain text, no calculator.
5. **Comparison table:** rows grouped as Cameras, Detection, Incidents and reports, Security, Support. Planned cells show the Planned badge, never a tick.
6. **How to buy:** request a quote, then demo, then pilot, then order. Payment terms on request.
7. **FAQ:**
   - Why no public prices yet?
   - Is there a free trial? (Answer: a supervised pilot instead.)
   - What does the pilot cost?
   - Can I cancel?
   - Do you charge for storage?
8. CTA, labelled "Request a quote".
9. Footer.
10. **Data retention and deletion:** state only "Retention and deletion policies are being finalised and will be published before general release" (owner instruction, 2026-12-27).

### Prototype links (once calls are available)

- Nav items link to their page frames, and Book a demo links to the CTA band.
- Home capability cards link to AI Capabilities.
- The Home industry tile links to Solutions.
- The Home pricing card links to Pricing.
- The mobile menu button opens an overlay frame.

## Website v1 implementation assets (2026-12-27)

The implemented pages (`frontend/app/(marketing)`) replace the MEVA visuals with licensed Pexels warehouse clips
(videos 4280746, 4281236, 4281237, 6046361; Pexels licence: free use and modification, attribution optional).

1. `scripts/detect_clips.py` runs the worker's detector settings (YOLO26s, conf 0.35, iou 0.5, 640 px,
   `worker/config/trackers/bytetrack-nigah.yaml`) on 1080p copies and stores every box as JSON.
2. `scripts/render_pexels.py` replays the live zone rule (body centre, min score 0.40, 3-frame entry, 5-frame exit)
   and renders `frontend/public/marketing/*` plus `app/(marketing)/opengraph-image.jpg`.
3. Stills were chosen by eye so that every box is a real person and no person is double-counted: the automatic pick
   showed a pallet jack as "Person #6" and a duplicate box ("4 people" for 3). The fixed frame numbers are in the script.
4. Hero: first confirmed entry at 2.24 s (frame 56 of 305, 25 fps); the incident card shows from then on.
   Sizes: 1280 MP4 1.5 MB, 1280 WebM 1.4 MB, phone 576x720 crop 0.7 MB.

Inputs (`source-footage/`, `models/`) are git-ignored. Re-create them with the Pexels download URLs above and
`python -I scripts/detect_clips.py yolo26s.pt <tracker.yaml> <out> <clips>` from the worker venv.
Google Flow footage: not produced yet (needs the owner's DBMS Project Google account in Flow).
