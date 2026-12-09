# Setup

## 1. Run it

No package installs are required. Run the included Node.js 22+ server:

```bash
git clone https://github.com/richspeech/editor.git
cd editor
npm start
```

Open the URL it prints. The app is named **Rich Speech Editor**.

## Docker hosting

The container listens on port **80**, matching the existing reverse proxy.
Build and run it with:

```bash
docker build -t rich-speech-editor .
docker run --rm -p 3000:80 rich-speech-editor
```

Open http://localhost:3000. Hosting platforms can override `PORT` if needed;
the server binds to `0.0.0.0` inside the container.

## 2. Use it

Upload audio -> **Upload an SRT** (if you already have a transcript) or
**Continue manually** (runs voice-activity detection in your browser to seed
segments) -> type RSML into each segment -> **Export SRT**.

Audio and RSML/SRT transcripts can also be imported using the **Import link** fields. Use public direct-file or Google Drive sharing links; JavaScript downloads files directly when possible and falls back to the included Node.js server when CORS blocks the browser. Files must be public. Google Drive large-file download confirmations are handled automatically. If a host requires login, use a publicly shared file or the file picker.

Everything is saved in the browser's IndexedDB, so a reload never loses
progress. There's no account and nothing is uploaded anywhere.

---

## Deploy to Netlify

Static hosting supports local files and direct URL imports when the host permits
browser downloads. CORS-blocked links need the Node.js server (also included in
the Docker image). GitHub Pages and this static Netlify configuration cannot run
that fallback endpoint.

1. Push this repo to your own GitHub (or use it directly).
2. In Netlify: **Add new site -> Import an existing project**, pick the repo.
3. Build settings: leave the build command empty, publish directory `web`.
   (A `netlify.toml` at the repo root already sets this, so Netlify usually
   picks it up without asking.)
4. Deploy. That's the whole thing - no environment variables, no functions,
   no server to keep running.

---

## Looking for the ML backend version?

Music removal (Demucs), server-side VAD, speaker diarization (pyannote), and
server-side transcription (Whisper and other ASR providers) live on the
`full-stack` branch of this repo, which keeps its own `server/` FastAPI
service. This `main` branch is the static-only rebuild and intentionally
doesn't have any of that.
