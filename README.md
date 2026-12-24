# Offshoot — static showcase

Generated static evidence snapshot for GitHub Pages. **Not a live demo**: the page makes no API calls and has no controls.

- Source template/renderer: `scripts/build-showcase.ts`
- Data source: `evidence/latest.json` (copied to `showcase/evidence.json`, no secrets)
- Styles and self-hosted fonts: `showcase/showcase.css`, `showcase/fonts/`
- Build: `pnpm showcase:build`
- Publish (founder/public repo): push the `showcase/` directory to the `gh-pages` branch, e.g. `git subtree push --prefix showcase origin gh-pages`, and enable GitHub Pages for that branch.

Do not edit `index.html`, `evidence.json` or `fonts/` by hand; re-run the build instead.
