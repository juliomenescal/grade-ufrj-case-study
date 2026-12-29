# Media

- `screenshots/`: untouched captures of the demo. Regenerate with `npm run build && node scripts/screenshots.mjs`.
- `professional/`: compositions for this README and for social media, in 1× and `@2x`. Regenerate with `node scripts/render-media.mjs`.
- `video/`: 90-second demo (Full HD, 60 fps, no sound) and a short animated preview. Real interactions recorded with Playwright on the production build; the desktop part is continuous. The pointer and touch marks are drawn because a headless browser does not show them, and pages were opened once before recording, so the video is not evidence of loading speed.
- `professional/source/`: editable HTML and CSS. Course states and scenarios in `data.js` are computed by the app's own code.

All academic data is fictional. The app icon includes the Minerva symbol, which belongs to UFRJ; see [Copyright and data](../../README.md#copyright-and-data).
