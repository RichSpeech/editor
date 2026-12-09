# Rich Speech Editor - single-page RSML transcription workbench

A no-login, no-database transcription tool with a lightweight URL download server. It walks you
through

**upload audio -> import an RSML/SRT file or run in-browser VAD to seed
segments -> per-segment RSML annotation -> RSML export (or plain SRT)**

Every transcript field is bound to the [`rsml`](https://www.npmjs.com/package/rsml)
library (`RSMLAnnotator`), with a live preview beside it. All progress is saved
in the browser's IndexedDB, so a reload never loses work.

```
web/   the whole app - index.html + ES modules, Bootstrap 5
```

The local server serves files and downloads public URLs. Editing - waveform, RSML editing, "continue manually"
segmentation, RSML/SRT import/export - runs client-side. That last one uses
[`@ricky0123/vad-web`](https://www.npmjs.com/package/@ricky0123/vad-web) (a
Silero VAD model running in-browser via ONNX Runtime Web/WASM), loaded from a
CDN on demand only when you click "Continue manually" - an import-based
project never downloads it.

## Import from a link

Use **Import link** on the audio screen or the transcript setup screen to download
an audio file or an RSML/SRT transcript. Direct HTTP/HTTPS links and Google Drive
file sharing links (`/file/d/…`, `/open?id=…`, or `/uc?id=…`) are accepted.
For Drive, set sharing to **Anyone with the link**. Imports are saved in the
browser just like local files.

URL imports first try a direct browser download. If CORS blocks the request,
the included Node.js server downloads the file through `/api/import`.
No third-party proxy or login credentials are used.
Files must be publicly shared. Google Drive large-file confirmation pages are
handled automatically. Sign-in requirements, sharing restrictions, and download
quotas still need to be resolved in Drive. Imports are limited to 512 MB.
Static-only hosting supports URL imports from hosts that permit browser downloads.
CORS-blocked hosts need the Node.js fallback; GitHub Pages cannot run that endpoint.
Both URL and local-file imports show loading progress. Downloads and file reads
show bytes and percentages when the size is known; decoding, parsing, and saving
show the current stage.

## File formats

**RSML (`.rsml`)** is the primary format for export and import: an SRT with
extras. Every cue is still an index, a timestamp line and the text, so anything
that reads SRT still finds the transcript in it. On top of that it carries:

- a **metadata line** under each cue's timestamps - that segment's own facts
  only: `primary=1|verified=0|flagged=0|note=` (which speaker, verified,
  flagged, note);
- a **config block** at the very end of the file - not a cue, no index or
  timestamps - introduced by a `# Rich Speech Editor config` comment line:

```
# Rich Speech Editor config
[versions]
rich_speech_editor = 1.0.1
rsml = 3.3.3

[settings]
default_code_mixing_language = en

[speakers]
1 = male, te

[tags]
hesitations = @umm, @uhh
disfluencySpans = filler, repetition

[entities]
GPE = Geo Political Entity

[languages]
hi = Hindi
te = Telugu
```

The config is what wrote the file (`[versions]` - the numbers shown here are just
an example), the project's settings, and its complete tag set. The tag set is
the *effective* one - the `rsml` library's built-in defaults plus whatever was
customized in Settings -> RSML tags - not just the customizations. `[tags]`
holds the self-explanatory sets (hesitations, paralinguistic sounds, fillers,
prosody, ...), which need no legend. Every set written as a code or id
(entities, languages, dialects, domains, accents) is its own section of
`code = description` lines - the legend - e.g. entities `GPE` -> `Geo Political
Entity`, languages `hi` -> `Hindi`. `[settings]` and `[speakers]` hold the
default code-mixing language and the speaker roster (gender + language code,
decoded by `[languages]`). A speaker's language is the one they speak in; the
code-mixing language is the one mixed in within it (e.g. English inside Telugu
speech). Anything the config defines is never repeated per cue.

**SRT (`.srt`)** is the plain, standard option: index, timestamps, text, and
nothing else (the text is the raw RSML markup). It is lossy by nature - no
speaker, flags, notes or config survive it.

**Importing** takes either, from the one import control on the setup screen. An
`.rsml` file restores everything: the segments with their speaker / verified /
flagged / note, and the config - the default code-mixing language, the speaker
roster, and every tag set the file lists. Whatever the file states **replaces**
the project's value, even when the project already has settings (so editing the
config block in an `.rsml` and importing it again takes effect): the roster
becomes exactly the file's roster, a listed tag set replaces the project's, and
the default language and accents are set to the file's. Anything the file doesn't
mention - a tag set it leaves out, or a roster when it has no `[speakers]` section
- is left alone. The config block is cut
off before the cues are read, so it is never a transcript segment. A plain SRT
just seeds the segments. If a hand-edited file's tag set is invalid (say, one
tag registered under two categories), the import still brings in the segments
but leaves the project's own settings and tag set untouched, and says so. Files
exported by earlier builds of this app (SRTs with per-cue `speakers=` fields,
or with the config written as an extra last cue) still import.

## Math

Math goes in the `(normalized)` part of a tag - the round brackets - wrapped in
dollar signs, and the segment preview draws it with
[MathJax](https://www.mathjax.org/): `[two x squared]($2x^2$)` shows `2x²` (and
the verbatim `two x squared` in Verbatim mode). `$...$` is inline; `$$...$$` is a
centred display equation. Write `\$` for a literal dollar sign. Only the preview
changes - the transcript, the saved text and exports stay exactly what you
typed.

Nothing outside the round brackets is rendered: plain prose and the `[verbatim]`
half keep their `$` as typed. That is where RSML keeps special characters (the
`rsml` validator flags a stray `$` anywhere else), and it keeps `$` free to mean
what it already means in RSML - an accent (`$en[text](normalized)`) or, doubled, a
dialect (`$$TG[text](normalized)`). Each pair of brackets is typeset on its own,
so an expression never reaches across two tags. The round brackets still have to
balance for RSML to read the tag at all, so an expression with a lone `(` or `)`
in it (a half-open interval like `[0,1)`) isn't read as a tag, and nothing in it
is rendered.

## Versioning

Rich Speech Editor uses semantic versioning (`MAJOR.MINOR.PATCH`); the current version
is shown beside the name in the header and under Settings -> About. It is a single
constant, `APP_VERSION` in `web/js/version.js`, and it **versions itself**:

- Every push to `main` that changes the app, download server, tests, Dockerfile,
  release script, or workflow runs checks and is versioned by the deploy
  workflow (`.github/workflows/deploy-pages.yml`, using `scripts/bump-version.sh`).
  It raises the **patch** number, commits that as `chore(release): vX.Y.Z`, tags it
  `vX.Y.Z`, and then deploys that commit - so the deployed site always shows the
  version it was built from.
- **Minor and major** are yours to set: edit `APP_VERSION` yourself in your
  push (say to `1.1.0`). The workflow sees you changed it, keeps your number, and
  just tags it - it does not bump it again. Don't edit the patch number by hand.
- Re-running the workflow for a push that was already versioned does nothing
  extra, and a failed version step never blocks a deploy (the version job turns
  red; the site still ships).
- The release commit lands on `main` *after* your push, so run `git pull --rebase`
  before your next push. The workflow needs permission to push to `main` (it asks
  for `contents: write` itself; a branch-protection rule on `main` would stop it
  unless GitHub Actions is allowed to bypass it).

The **RSML version** is the version of the [`rsml`](https://www.npmjs.com/package/rsml)
library the app is running, and it follows npm's **latest release automatically**:
at startup the app asks the npm registry for `rsml`'s latest version and loads
that exact version from jsDelivr, so a new release reaches the app with no
change here. Every module gets the library from `web/js/rsmlLib.js`, which does
this. If the lookup or the load fails (offline, registry blocked or slow - it
waits at most 3 seconds - or the new version isn't on the CDN yet) it falls back
to the last version that loaded in this browser, then to a known-good version
(`FALLBACK_VERSION` in that file), so the app still starts and still works
offline once it has loaded before.

Following latest means a release can change behavior: `rsml` 3.3.4, for
example, changed the library's *default* tag set (no more `@silence` / `@pause`
defaults; `high-pitch` / `low-pitch` added). A project with a saved tag set keeps
it; one that has never customized its tags follows the library's defaults. If a
release breaks something, set `PINNED_VERSION` in `rsmlLib.js` to stop following
latest.

Every exported `.rsml` file records both in its `[versions]` section, so a
reader (a person, or a pipeline such as the aligner) can tell which version of
each produced it. Import does not act on it: the section is read past.

## Run locally

Run the included Node.js 22+ server to enable both local-file and URL imports:

```bash
npm start
```

Then open the URL it prints. (Opening `web/index.html` directly via `file://`
also mostly works, except IndexedDB persistence is unreliable under `file://`
in some browsers - a real local server is the reliable option.)

## Deploy to Netlify

Static hosting supports local files and direct URL imports when the host permits
browser downloads. CORS-blocked links need the Node.js server (also included in
the Docker image). GitHub Pages and this static Netlify configuration cannot run
that fallback endpoint.

Point Netlify at this repo with **publish directory `web`** and no build
command (a `netlify.toml` at the repo root already sets this, so "New site
from Git" picks it up automatically). That's it - static hosting, nothing to
configure server-side.

## Notes

- Internet is needed on first load for Bootstrap, `rsml`, CodeMirror, MathJax,
  and WaveSurfer (all from jsDelivr, cached by the browser afterward - and each
  load also asks the npm registry which `rsml` version is latest, falling back to
  the cached one if it can't), and again
  the first time you click "Continue manually" (the VAD model + ONNX runtime
  WASM, also cached afterward).
- No accounts, no server-side storage: a project lives entirely in the
  browser's IndexedDB for that origin. Clearing site data removes it.
- Looking for the version with a Python ML backend (Demucs music removal,
  server-side Whisper transcription, pyannote diarization)? See the
  `full-stack` branch of this repo.
