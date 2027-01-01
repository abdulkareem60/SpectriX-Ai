# Google Flow clips: storyboard and prompts (2026-12-27)

Account: the owner's "DBMS Project" Google account (Flow, paid membership). Model: Veo Fast, 16:9, 8 s, no audio used.

**Purpose.** Short ambient loops for the five industry sections on `/solutions` (and the Home industry tiles as stills).
They set the scene only. They are **illustrative, AI-generated** footage: no detection boxes, zones, UI or text are
added to them, and every use is captioned "Illustrative footage, AI-generated". Detection is only ever shown with real
SpectriX AI detector output (see README).

**Shared rules for every prompt.** Realistic, documentary look; locked-off or very slow camera move so the loop is calm;
muted natural colours; people, if any, at a distance with no recognisable faces; no text, signage words, logos or brands;
no security-camera UI or overlays.

| # | Section | Shot (storyboard) | Prompt |
|---|---|---|---|
| 1 | Warehousing | High wide shot down a racking aisle; forklift working far end; a worker crosses on the painted walkway | see below |
| 2 | Manufacturing | Elevated view of a robot cell behind yellow mesh fencing and hazard floor tape; operator walks past outside the fence | see below |
| 3 | Retail | After-hours stockroom, security lighting, door to the dark shop floor; slow push-in, nobody present | see below |
| 4 | Commercial property | Rooftop plant area at dusk, HVAC units and an access door; slow lateral move | see below |
| 5 | Education | Empty school science lab in early evening; benches, stools, fume cupboard; slow dolly | see below |

Prompts as sent are recorded with the generation results below.

## Results (2026-12-27)

Flow project "SpectriX AI website" on the DBMS Project account. Model **Veo 3.1 Lite**, 720p, 8 s, x1, 10 credits each.
Six generations, **60 credits** (604 → 544; pool resets 8 Jan).

| Clip | Verdict | Note |
|---|---|---|
| warehouse | Used | Forklift and hi-vis worker at a distance on the yellow walkway |
| manufacturing | Used | Robot cell behind yellow fencing, operator walks past outside |
| retail | Used | Stockroom, security lighting; only a tiny generic exit sign |
| property v1 | **Rejected** | An X-shaped mast grows out of the sky mid-clip (generation artefact) |
| property v2 | Used | Re-prompted: locked-off camera, "no cranes, no antennas, no masts" |
| education | Used | Empty lab, early evening |

All checked frame by frame at 2 s intervals and one full-size frame: no visible watermark, no readable text, no faces.

Processing (`scripts/encode_flow.sh`): 7.5 s seamless loop (last 0.5 s cross-fades into the first frame), 960 px MP4 + WebM
for desktop, 640 px MP4 for phones, 960 px poster. Desktop sizes 0.15–1.06 MB per clip. Used on `/solutions` as
looping videos (play only on screen, pause control, no autoplay with reduced motion) and as Home industry tiles (poster).
Every use says "AI-generated"; none shows boxes, zones or alerts.

## Prompts as sent

Each prompt began "Realistic documentary footage," and ended "No text, no signs with words, no logos, no on-screen graphics."

1. **warehouse:** slow steady dolly forward along a wide warehouse aisle with tall orange pallet racking, cardboard boxes and shrink-wrapped pallets; yellow painted pedestrian walkway; a forklift reverses far away; a worker in a hi-vis vest, seen from behind and far away, walks the walkway; daylight from high windows with cool LED light; muted colours; 35mm.
2. **manufacturing:** elevated wide shot of a clean factory floor; robot arm inside a cell enclosed by yellow mesh fencing, hazard tape on grey epoxy floor; operator in safety glasses walks past outside the fence, small in frame; very slow lateral move; cool LED light, slight haze.
3. **retail:** after-hours stockroom at night; metal shelving with unbranded boxes and tote crates, a cage trolley, open doorway to a dark shop floor; security lighting only; nobody present; very slow push-in; "no brands".
4. **property v2:** locked-off tripod shot of an office roof at blue hour; grey HVAC units and insulated ducting, a steel stairwell door with a small warm light, low railing, city lights out of focus; nobody present; camera does not move; "no cranes, no antennas, no masts, no aircraft". (v1 used a slow lateral move and produced the mast artefact.)
5. **education:** empty school science lab in early evening; black benches with gas taps and sinks, stools tucked in, glass fume cupboard, large windows with fading daylight, lights off; nobody present; very slow dolly; "no writing on boards, no posters with words".
