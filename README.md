# OwlMapper web viewer (static)

List + map of OwlMapper geolocations, served by GitHub Pages.

- `index.html`, `app.js`, `style.css`: the page (plain JS + Leaflet, no build step).
- `data/geos.json`: the data, made by `export_json.py` in the owlweb folder.

Nothing is sent anywhere. Edits, chosen units and "copied" marks live in your own browser
(localStorage). "Copy for production" puts tab-separated rows (A–G + unit) on the clipboard to
paste into the sheet. Short links look like `…/owlweb/#/p/123`.
