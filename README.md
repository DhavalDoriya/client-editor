# Reel Studio Standalone

`index.html` is the generated, self-contained editor. It supports local video import, editing, preview, PNG overlay export, and browser-based MP4/WebM export without a server or network connection.

## Use

Open `index.html` in a modern browser. Automatic export checks the codecs available on that device and prefers MP4/H.264, then WebM. Browser-based quality settings are approximate; they do not reproduce FFmpeg CRF/preset/thread behavior exactly.

Instagram Reel fetching and exact FFmpeg export use the existing project helper. From the repository root, run:

```sh
python server.py
```

Then open the local address printed by the server. This helper mode requires the project’s Python dependencies and FFmpeg/ffprobe. The HTML still works without it for local video editing and browser export.

## Build

The generated HTML is built from the Astro source and bundled Mediabunny library:

```sh
cd standalone-editor
npm install
npm run build
```

The build writes `standalone-editor/index.html`, with CSS and JavaScript inlined. `npm run dev` starts an Astro development server for editing the source.
# client-editor
