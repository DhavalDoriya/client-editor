# Reel Studio

Reel Studio is a browser-based editor for preparing vertical videos. The static site is built as a single self-contained `index.html`, so it works from the root of a GitHub Pages project site without asset path configuration.

## Features on GitHub Pages

- Import a video from your device and preview/edit it in the browser.
- Configure text, layout, themes, colors, and gradients.
- Import and export template/content JSON.
- Export a PNG overlay.
- Export MP4 or WebM in the browser when the browser and device support the selected codecs.

Instagram Reel fetching and FFmpeg rendering use the Python helper API (`/api/download`, `/api/export`, progress, and cancellation endpoints). GitHub Pages only serves static files, so those features are not available from the Pages site as currently configured. They remain available when running the helper locally. To offer them on the deployed site, the helper must be hosted separately and the frontend must be configured to call that service with appropriate CORS and access controls.

## Deploy to GitHub Pages

The workflow in `.github/workflows/pages.yml` builds on pushes to `main`, checks pull requests targeting `main`, and deploys successful `main` builds to GitHub Pages. It uses Node.js 22 and `npm ci` for reproducible dependency installation.

1. Push this repository to GitHub.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment → Source**, select **GitHub Actions**.
4. Push to `main` or run **Build and deploy to GitHub Pages** from the **Actions** tab.
5. Open the Pages URL shown in the successful deployment workflow or under **Settings → Pages**. For this repository, the project site URL is `https://dhavaldoriya.github.io/client-editor/`.

Pull requests run the build but do not publish a deployment. The workflow requires no repository secrets.

## Build locally

```sh
npm ci
npm run build
```

The command writes the deployable site to `dist/` and copies the self-contained page to the repository root as `index.html`. For local source development, run `npm run dev`.

## Run the local helper

From the parent project root, run:

```sh
python server.py
```

The helper requires the project’s Python dependencies and FFmpeg/ffprobe. It enables Instagram fetching and FFmpeg export for the local editor.
