# OwlMapper web viewer (static)

List + map of OwlMapper geolocations, served by GitHub Pages: https://slowt-osint.github.io/owlweb/

| path | |
|---|---|
| `index.html`, `app.js`, `style.css` | the viewer (plain JS + Leaflet, no build step) |
| `status/` | ProDesk status page (green/red), also the Status button in the viewer |
| `data/geos.json` | geolocations, made by `export_json.py` (owlweb folder on the Mac / ProDesk) |
| `data/status.json` | sample status; the live one comes from the `data` branch |

**Live data:** the ProDesk force-pushes a branch `data` (one commit, no history) with `status.json`
(and later `geos.json`). The pages read it from raw.githubusercontent.com and fall back to `data/` here.

Nothing is sent anywhere. Edits, positions, units, merges, dismissals and "copied" marks live in your own
browser (localStorage). "Copy for production" puts tab-separated rows (A–G + unit) on the clipboard.
Short links: `…/owlweb/#/p/123`. The version label next to the logo goes up with every change.
