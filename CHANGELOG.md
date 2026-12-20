# JARVIS Changelog

## 0.20.9 — December 20, 2026

All from a tester running the 0.20.8 web search against a real SearXNG.

### Fixed — web answers
- One answer per question. "Without enumerating links, when did Paul Martin
  die?" used to get two: "I couldn't find a date" and then the date. How you
  want the answer ("without links", "in one sentence") is no longer taken for
  a second request.
- He no longer reads a list of page titles out loud, or says "Link 1, 2, 3".
  The sources stay on the screen, under the answer.
- He trusts the search results over his own memory. Asked who the president
  is, he no longer says the results are out of date.
- Names, numbers, dates and ages are copied from the results as written.
- "What are today's headlines?" names the stories, not the websites.
- "Web search" in front of a question is no longer searched as words.

### Fixed — asking about earlier results
- "What does the fifth search result say?" sent him into your files. He now
  says he doesn't keep search results, and asks for the question itself.

### Fixed — "ollama:" and the web
- "ollama: look up …" now says he can't search the web for that one, instead
  of looking through your files.

### Fixed — the clock
- JARVIS could be an hour off where a time zone changed its rules after his
  copy of them was made (British Columbia). He now uses the time Windows
  shows.
- New in Settings, General: CLOCK OFFSET FROM UTC. Leave it blank for
  automatic, or type your offset, like -7 or +5:30. Answers use it right away;
  the screen catches up the next time he starts.

### Fixed — a new name for him
- Naming him on first run now restarts his ears, so they listen for the new
  name if voice was already running.
- Voice Diagnostics no longer says "Hey Dexter is working" when he woke to
  "Hey Jarvis". It restarts him on the new name instead.
- First run no longer asks you to say his name before voice is installed.

## 0.20.8 — December 14, 2026

### Fixed — finding a file by its full name
- "Find pageHash.txt" now looks for that file. Before, the "txt" part matched
  every text file on the PC and buried the one you wanted.
- Give a full file name to delete, move, copy, or rename, and he acts on that
  file or leaves everything alone. "Delete report.pdf" can no longer pick
  report.docx because it was the closest thing there.
- "Delete report.pdf from my downloads" means your real Downloads folder, not a
  folder with that name inside an old backup.
- "Delete invoice 13" no longer picks Invoice 12.
- The same file name in two folders? Move, copy, and rename now ask which one,
  like delete already did.
- If only the ending is different, he shows you the file instead of opening it.

### Fixed — searches that stopped early kept quiet about it
- JARVIS gives a file search 15 seconds. If he runs out of time he now says so,
  instead of telling you the file isn't there. Searching inside documents does
  the same.
- When a search stops early, he won't delete, move, copy, or rename anything
  unless you gave its name exactly as it's written.

### New — searches in the activity list
- Every file search leaves a line: what he looked for, how many matches, and how
  many folders he checked. It stays on your PC.

### New — the local brain can search the web
- Turn it on in Settings, under Abilities. It needs SearXNG, a free search tool
  you run on this PC. Suggested and first built by a tester.
- Only words from the message you just sent are searched. Your notes, tasks,
  files and earlier conversation are never sent, and the full answer shows what
  was searched and where it came from.
- Search results are read by a separate request that has no tools and isn't
  remembered, so a web page can't make JARVIS do anything.
- Requests that start with "ollama:" and scheduled tasks never search.
- Ask in one go: "how old is he?" searches for just those words.
- An answer from the web that mentions a file or your PC says it hasn't checked
  your PC.

## 0.20.7 — December 11, 2026

### Fixed — JARVIS made up files
- Asked to find files, the local brain could name ones that don't exist. Its
  answers are now checked against what's really on your PC, and an answer it
  can't back up is replaced with an honest one.
- "What's in my Downloads folder?" and "Where is my Downloads folder?" are
  answered by Local Core from the real folder, with no AI guessing.

### Fixed — the wrong Downloads folder
- If you moved Downloads, Documents, or Desktop, JARVIS now asks Windows where
  it really is. A moved folder still has to be added in Settings, under System,
  before he can look inside.

### Fixed — answers repeating in the Terminal
- A reply no longer prints again for every word as it arrives.

### Fixed — the Local Brain settings
- The green light now means a model really loaded. Before, it could say online
  when Ollama couldn't run anything.
- JARVIS no longer swaps your chosen model for another. If it isn't downloaded,
  he says so, and the button downloads it.
- When Ollama breaks, he tells you what to do instead of reading out build
  instructions.
- The settings say what each box does, and which models are installed.

### New — choose who answers
- Start with "local:" to stay in Local Core, "ollama:" to go straight to
  Ollama, or "cloud:" for the Cloud Brain. Ask "what can Local Core do" for the
  list. The activity list now shows who answered.
- A note or task saved with "local:" is never shown to an AI, not even later.

### Also fixed
- Camera live views work again. The 0.20.6 installer left out the streaming
  program they need, so they said to reinstall.
- Reading and driving the screen works in the installed app.
- "Forget" needs one exact word, so it can't delete the wrong note.
- If voice setup fails, JARVIS says so instead of looking ready.

## 0.20.6 — December 9, 2026

### Fixed — JARVIS read a private file nobody picked
- "Read Latest Report" showed a list of files, but read its own best guess out
  loud even after the list was closed. Now the list waits: he reads the file
  you click, and only that one. Closing the list (×, Escape, or clicking away)
  reads nothing. The same goes for "read…" and "summarize…" anything.
- The other way to have a file read is to say its full name, like "read
  budget.pdf". That goes for the brain looking something up for you and your
  phone too. ("Ask my documents…" still searches your documents when you ask
  it to.)

### New — choose your own Quick Commands and Focus mode apps
- **Settings > System** has both lists: add, edit, remove, reorder, or restore
  the defaults. Focus mode apps can be ones JARVIS knows or any .exe you pick.

### Fixed — leftovers from the developer's own PC
- The LOAD ANVIL button is gone, Focus mode no longer comes set to open apps
  you may not have, and the PC panel no longer guesses a graphics card.
  Upgrading clears the old Focus mode apps if you never changed them.
- An app that can't be found is skipped with a plain sentence instead of a
  Windows error box.

### Fixed — smaller things
- The file window's minimize and close buttons work, and Escape closes it.
- Start Briefing no longer mentions a calendar.
- Organize Downloads says which it is: nothing there to sort, everything
  already in folders, or a folder JARVIS isn't allowed to use yet.
- Defense mode setup now says plainly that it is available in the US only.

## 0.20.5 — December 9, 2026

### Fixed — workspace names kept coming back
- Every copy of JARVIS came with three workspace names built in, and they
  came back every time he started, so renaming or removing one never stuck.
  Workspaces are now your own list: in **Settings > System**, type a name
  and click **ADD**, **CHOOSE** its folder, or **×** to remove it. The
  Projects panel shows the same list.
- Upgrading removes the three old names only if you never gave them a
  folder. A name you use stays.
- Tip: JARVIS rewrites `settings.json` whenever he saves, so only edit that
  file by hand with him fully closed.

## 0.20.4 — December 9, 2026

### Fixed — JARVIS stopped talking after about 470 characters
- Long answers (a speech, a list, a recipe) cut off mid-sentence with a click,
  while the text on screen carried on. The neural voice can only say so much
  in one go. Answers are now spoken in sentence-sized pieces, back to back,
  and the next piece is made while the current one plays, so there is no gap.
  He also starts talking sooner on long answers.

### Fixed — the voice cache grew forever
- Every new reply left a sound file in the `voice-cache` folder and nothing
  ever removed them. The folder is now capped at 50 MB. Lines he says often
  stay; old one-off replies are deleted first.

### Changed — "What is your knowledge cutoff?"
- A small local model would read today's date and call that its cutoff. He
  is now told the clock is not his cutoff, and to say he isn't sure.

## 0.20.3 — December 8, 2026

### Fixed — JARVIS's own voice never loaded in an installed copy
- The neural voice (Kokoro) sat on "LOADING VOICE MODEL…" forever, and every
  reply fell back to a Windows voice. A file the voice needs was left out of the
  installer. It only ever worked when run from source.

### Fixed — "time" and "date" no longer hijack questions
- Any sentence with the word "time" or "date" in it got the clock or the
  calendar instead of an answer: "as of the date of your knowledge cutoff, who
  was president?" answered with today's date. "Remember that the due date is
  Friday" and "remind me to turn in my time sheet" were never saved. Now the
  clock and calendar answer only when that is the whole question, including
  "What time is it, Jarvis?" and a renamed assistant.
- "Forget …" and "finish …" no longer act on a note or task that only shares a
  word like "it" or "the" with what you said. "Forget it" could delete an
  unrelated note for good.

## 0.20.2 — December 7, 2026

### Fixed — voice setup on PCs without Python 3.12
- Install/Repair Local Voice stopped with "NativeCommandError" on any PC that
  had a different Python (3.15, for example). The check for 3.12 was itself
  fatal, so JARVIS never got as far as installing it. Now it does.
- A PC with no Python could fail too: the Microsoft Store's placeholder
  `python` was mistaken for a real one.
- Voice could install with every light green and then fail on the first spoken
  command ("open() got an unexpected keyword argument 'metadata_errors'"),
  because a new release of one voice package broke another. Every voice package
  is now locked to a version that works, and setup tests speech before it says
  it is ready. If you see this error, update, then click Install / Repair Local
  Voice once.
- A failed package or model download no longer says "LOCAL VOICE IS READY."
  When setup stops, the message says why and what to do.

## 0.20.1 — November 26, 2026

### Fixed — voice errors no longer pretend voice isn't installed
- When voice was installed and every Voice Diagnostics row passed, any voice
  failure (the engine stopping, a transcription error, a timeout) still showed
  "Local voice is not ready yet. Open Settings and select Install Local Voice."
  The real reason was thrown away. Now the "install" message only appears when
  voice genuinely isn't installed; every other failure shows the actual cause
  ("Local voice hit a problem: …") so it can be reported and fixed.
  Reported in issue #3.

## 0.20.0 — August 13, 2026

### Added — the ULTRON orb, and voices that actually move the orbs
- A ninth skin: **Ultron** — a rotating holographic wireframe sphere with four
  bright cross meridians, a hot equator band, a counter-rotating shell of
  partial arcs, a fast spiral core, a surging center, orbiting debris,
  drifting code-text, and scan rings. Ported to plain canvas from the
  MIT-licensed ULTRON orb by Sagar Tamang. Pick it in Settings → Orb.
- **Talking now moves every orb, not just brightens it** — the voice level
  accelerates each skin's animation clock, so speech reads as rings spinning
  up, plasma churning, filaments racing, the constellation swirling.
- **The floating orb finally hears the voice too**: levels are relayed to the
  widget window, so the minimized orb moves while JARVIS speaks and listens
  instead of sitting still.

### Added — cinematic finishing pass for every orb skin
- All eight orb skins now get a shared post-FX layer (`src/orbs/orb-fx.js`)
  applied after their final composite: a faint chromatic-aberration fringe at
  the orb's edge, a warm (gold) / cool (obsidian) color grade, a subtle ±1%
  flicker, and a soft vignette on large canvases. Adapted from the
  MIT-licensed ULTRON orb by Sagar Tamang. The floating widget keeps the full
  effect at every size it can reach; only the 64px defense sentinel drops to
  grade-only. Everything scales down with the dim/error state and the flicker
  is suppressed under reduced motion. Plasma's WebGL renderer does the
  equivalent pass in-shader.
- Every skin's brightness now rides a rare "surge" envelope — mostly calm
  with occasional dramatic swells, noticeably livelier while thinking.
  Starfield also gains a scan ring sweeping the sphere's latitudes.
- New shared helper module `src/orbs/orb-utils.js` consolidates the math the
  skins used to copy-paste (seeded RNGs, color mixing, easing) plus the new
  envelope helpers, with unit tests (`test/orb-utils.test.js`).

### Fixed — orb performance
- The Original skin was silently rendering twice per frame forever: its
  constructor started one animation loop and the host's synchronous unpause
  started a second. It now renders once.
- Six skins (classic, starfield, zen, neural, aurora, original) kept
  animating at full rate while their window was hidden; they now stop on
  `visibilitychange` and resume on return, like halation and plasma always
  did.

### Added — Blink live view
- Blink cameras used to say *"This camera does not support live view — snapshots
  only."* They can now be watched live.
- Blink live view is **not** RTSP and go2rtc cannot ingest it: asking Blink for a
  view returns `immis://` — Amazon's own protocol. What travels over it is
  **already MPEG-TS**, so this needs **no transcoding and no ffmpeg**; the 223 MB
  removed in 0.18.0 stays removed. `mpegts.js` (Apache-2.0, no new
  vulnerabilities) demuxes it in the renderer, since Chromium cannot play a
  transport stream natively.
- Three new modules: `blink-immi.js` (the wire format — a 122-byte auth header
  and 9-byte framing, ported from blinkpy rather than guessed),
  `blink-livestream.js` (the TLS socket, the keep-alive Blink requires, and
  polling its command API), and `blink-stream-server.js` (the last hop to the
  renderer).
- **Battery is treated as a real cost.** A live view is always released — on
  error, when the window closes, when the viewer disconnects, and on app
  shutdown — because a leaked session leaves a battery camera awake until
  Blink's own timeout catches it.
- The stream carrier binds to **127.0.0.1 only** and mints an unguessable token
  per view, so no other program on the PC can read a camera by guessing a URL. A
  token dies with its view, one viewer at a time, nothing buffered to disk.

### Fixed — Ring live view ("The order of m-lines in answer doesn't match")
- Ring live view never worked on real hardware. Two faults, and Chromium reports
  both with the **same sentence**, which is what made the first fix look useless:
  JARVIS was offering Ring a **data channel Ring never answers** (an unanswered
  media section makes Chromium reject the whole answer), and Ring also returns
  its media sections in a different order than they were offered.
- The data channel is now offered only to Nest, whose endpoint actually requires
  it — a comment claiming it was "harmless" for the Ring and go2rtc paths was
  wrong. New `sdp-align.js` reorders the **answer** to match the offer, leaving
  the offer alone so the two working paths keep working.
- A rejected answer now names the shapes it saw on the camera card itself, so
  diagnosing the next one does not need devtools.

### Fixed — Blink cameras can sign in again ("An app update is required")
- Blink sign-in had stopped working entirely: **"Blink sign-in failed: An app
  update is required."** Amazon retired the `/api/v5/account/login` endpoint the
  app used, and it now answers **426** to every request before it even looks at
  the password. Nothing about the account was wrong.
- Rebuilt on Blink's current OAuth 2.0 flow (authorization code + PKCE), the one
  the phone apps use. Access tokens are short-lived now, so JARVIS **renews the
  session silently** in the background instead of asking for a password again.
- **The password step happens on Blink's own page, in its own window.** Posting
  credentials from code is not possible at all: `api.oauth.blink.com` sits behind
  Cloudflare bot management, which answers **406** to any scripted POST while
  GETs pass. Verified invariant across csrf/password/header/Accept variations and
  from two different HTTP clients, so it is an edge block, not a request-shape
  bug — do not try to "fix" it with headers.
- Consequences, all improvements: **JARVIS never sees the Blink password** (it is
  typed into Blink's page and never stored), Blink handles its own 2FA so the
  emailed-PIN step is gone, and Settings → CAMERAS → BLINK is now a single
  SIGN IN WITH BLINK button instead of email/password fields.
- The sign-in window is sandboxed with no preload and its own session partition,
  so that page can reach nothing inside JARVIS.

## 0.19.0 — August 3, 2026

### Added — FAMILY CALLS: video-call JARVIS JR over Tailscale
- Pair once in Settings → CALLS (show a 6-digit code on one PC, type it on the
  other), then call from the strip above the camera grid. Two-way video +
  audio via WebRTC, PC-to-PC over the tailnet — no cloud, no accounts, no cost.
- The line is a second Tailscale-only server (port 27184, mobile-server mold):
  refuses to start without Tailscale, one paired peer, shared-secret auth on
  every request, one call at a time. This build never auto-answers; the
  JR build's 20-second auto-answer arrives with the kid-side release.

### Fixed — PRIVACY.md now describes what the app actually does
- Rewritten from the code rather than from intent. The old version was last
  edited 2026-07-24, before the Kokoro voice shipped and before the Pro gate was
  removed, and it was **wrong in seven places** — including its central promise.
- **"Local mode sends nothing off the PC" was false.** The default TTS engine is
  Kokoro, whose model (~326 MB) is downloaded from huggingface.co. Setting up
  local voice also downloads the openWakeWord `hey_jarvis` model and a
  faster-whisper model. A fresh install talks to the internet before you enable
  anything. There is now a dedicated "What gets downloaded the first time"
  section saying so.
- **"API keys are never written in plain text" was conditionally false.** Only
  the OpenAI key refuses to save when Windows secure storage is unavailable;
  every other secret silently falls back to plain text in `settings.json`. The
  page now names that hole instead of glossing it.
- **Whole features were missing from "what leaves your computer":** cloud
  cameras (Ring, Blink at `rest-prod.immedia-semi.com`, Nest via Google), the
  Browser module (every page you visit, plus DuckDuckGo for typed searches), and
  the mobile companion's Tailscale-bound server.
- **The Pro/Lemon Squeezy section described a product that no longer exists.**
  Replaced with the honest position: the buttons are gone, but the code that
  could reach `api.lemonsqueezy.com` is still present and still wired to
  internal channels, and never runs on its own.
- **The conversation record was undocumented.** JARVIS keeps a rolling
  plain-text transcript of both sides for ~2 days; that now has its own section
  explaining what it is and how to delete it.
- The data-folder listing was incomplete — `schedules.json`, `crash.log`, the
  dated transcript files, and `cameras\` were all missing.

### Removed — 223 MB of ffmpeg that never did anything
- The installer no longer carries `ffmpeg-for-homebridge`'s binary. It arrived
  as a transitive dependency (`ring-client-api` → `@homebridge/camera-utils` →
  `ffmpeg-for-homebridge`) and was packed twice, once as `ffmpeg.exe` and once
  as its own download cache — **223 MB for something no line of JARVIS ever
  called.** The installer drops from 282 MB to 209 MB.
- **Cameras are unaffected**, because none of them used it: local and Nest
  cameras hand a plain `rtsp://` URL to `go2rtc.exe`, and Ring's live view
  sends the renderer's WebRTC offer straight to Ring's cloud with no local
  helper at all. `ring-client-api`'s ffmpeg features (`streamVideo`,
  `recordToFile`) are the ones that need it, and JARVIS calls neither — it
  never even calls `setFfmpegPath`.
- **The binary goes, the JS module stays.** `@homebridge/camera-utils` does a
  static top-level `import` of `ffmpeg-for-homebridge`, so deleting the whole
  package would break that import and take Ring down with it. The package's own
  `index.js` checks whether the binary exists and exports `undefined` when it
  doesn't, and camera-utils then falls back to `'ffmpeg'` on PATH — a missing
  binary is an anticipated state, not a crash. Verified by renaming the binary
  away and re-running everything: 798/798 tests, 25/25 camera tests, and a load
  probe across camera-utils, ring-client-api, and JARVIS's own Ring driver.
- **Why it matters beyond size:** the binary is built `--enable-gpl
  --enable-nonfree` and declares no licence. FFmpeg's own documentation says
  nonfree builds are unredistributable, so shipping it in a public download was
  never legal regardless of GPL compliance. Harmless on your own machine;
  a blocker for any published release.
- Not yet confirmed against real hardware: a live Ring stream. The code path is
  proven, the account test is Adam's.

### Added — THE BROWSER (stage 1): surf inside JARVIS
- A new **Browser** module (Modules → Browser): tabs (up to five), address bar,
  back/forward/reload, dressed in your skin with the active-tab underline in
  your orb's colour. Type an address or just type words — words become a
  DuckDuckGo search.
- **Web pages are strangers in the house.** Every page runs in its own
  walled-off session with no path to JARVIS's files, settings, keys, or
  controls — enforced in the main process, not by politeness.
- **Deny by default:** pages asking for camera, mic, or location are refused
  automatically (you'll see a quiet note). Downloads are switched off entirely
  for now. Links that try to open new windows open new tabs instead, and only
  real web addresses load — nothing from disk, ever.

### Added — DEFENSE MODE: when something is wrong, the whole window is the situation board
- Say **"defense mode"** (or press the new ⛨ button in the bar) and the desk
  drops away: **every camera goes live at once** on a fullscreen wall, with a
  red banner naming exactly what fired and when. **Esc always exits** — so does
  "stand down."
- **JARVIS rides the banner as a red sentinel** — whichever orb soul you run
  goes crimson while the mode is up, and he still reacts: listening, thinking,
  speaking. Your normal gold or obsidian comes back the moment you stand down.
- A side rail shows the **active National Weather Service alert** for your
  county — straight from the source, free, no account — plus **local headlines**
  from RSS feeds you pick in Settings → CAMERAS.
- JARVIS **reads the situation aloud once** on entry: what fired, what the
  official alert says to do, what the headlines say. Local brain by default,
  cloud only if you already set a key.
- **Opt-in automatic triggers, both OFF by default:** a severe-weather
  *warning* for your county (never a watch), or camera motion at night while a
  system is armed. Every automatic entry **announces itself with a 15-second
  wave-off** — no silent takeovers, ever.
- **Hard rails, welded in and tested:** defense mode watches and tells — it
  never calls anyone, never dials emergency services, never arms or disarms
  anything. It talks only to the weather service and the feeds you saved, and
  scheduled/overnight runs can never enter it. Cameras are Pro, so defense mode
  rides the same license.

### Added — THE TERMINAL (stage 1): watch him think
- A new **Terminal** module. Turn it on from Modules. Matrix rain falls behind
  it in **whichever colour your orb is wearing** — gold sphere, gold rain;
  obsidian sphere, mint rain.
- It's a console onto JARVIS: what you asked, what he answered, the steps he
  took, new activity, and what the night shift got up to — each line stamped
  with the time and tagged with where it came from.
- **Type in it and it talks to JARVIS**, exactly as the command bar does. Voice,
  command bar and console all land in the same place.
- **No raw Windows commands yet** — that's stage 2. Type `npm install` or `dir`
  and it tells you so plainly rather than pretending to understand. Plain
  English like "type hello into notepad" still works normally.
- The rain only runs while the module is on screen, and stops completely under
  REDUCED MOTION or Windows' own "reduce motion" setting.

## 0.18.0 — July 24, 2026

### Added — JARVIS Pro: a $29 one-time unlock for the bells and whistles
- The core assistant stays **free forever**: voice, tasks, briefings, file
  search, document Q&A, both brains, and Ask Claude.
- **Pro** ($29 once, no subscription, up to 3 PCs) unlocks: cameras, the phone
  companion, scheduled tasks, autonomy, screen reading, "look at my screen,"
  screen driving, and night shift.
- New Settings → PRO tab: paste the license key from your purchase email and
  press ACTIVATE. CHECK LICENSE and DEACTIVATE THIS PC (frees the seat for
  another machine) sit beside it. Gated toggles wear a small PRO badge.
- **Privacy kept intact:** activation is one call to Lemon Squeezy when you
  press the button — never automatic, never on a timer. Once activated,
  JARVIS stays licensed **fully offline, forever**; a network failure can
  never lock a paid feature. See PRIVACY.md.
- Honest migration: if you had Pro features switched on before this version,
  your settings are left exactly as they were — the features pause until a
  license is activated, then come back to life with no reconfiguring.
- Enforced in code, not politeness: the license gate lives in the main
  process (`core/license-gate.js`, same discipline as screen-guard), the
  renderer cannot write license state, and mutation-style tests fail if any
  gate is deleted.

### Added — Choose your JARVIS: eight orb souls
- The sphere is no longer one look. Pick from **Classic, Plasma, Neural, Zen,
  Halation, Aurora, Starfield** or the **Original** ball, in **gold** or
  **obsidian** — Settings → GENERAL, with a live preview.
- Your choice follows you everywhere: the main window, the floating
  minimize-orb on your desktop, and the phone companion (which can also just
  say "match the desktop").
- Shape and colour are separate choices, so any soul works in either colourway.

### Added — Night Shift: he works while you sleep
- Turn it on in Settings → NIGHT SHIFT and JARVIS runs jobs between midnight
  and 6am, leaving **drafts** for you to read in the morning.
- **It cannot send and cannot delete** — drafts only, by design. There are caps
  on jobs per night and minutes of work, and the **cloud spending limit starts
  at $0** until you deliberately raise it.
- A quiet **heartbeat** checks in periodically during the day and speaks only
  when something genuinely needs you — card-only during quiet hours, and it
  mentions a finding once instead of nagging.

### Added — Battle mode
- Say **"battle me"**, "rap battle" or "spit some bars" and JARVIS trades
  verses with you. Keeps it PG-13.

### Changed — A new look, top to bottom
- One **design-token system** now drives every colour, size and animation
  curve in the app, so nothing drifts out of step again.
- The window went **pitch black with glass panels**. The old hacker-console
  scanlines, corner notches and 6px micro-text are gone.
- The **command bar can be closed** now — shut it and just talk to him.
- Animation is yours to pick: FULL CINEMATIC, FAST, or REDUCED MOTION (and
  the system "reduce motion" setting is respected automatically).

### Changed — Settings split into eight tabs
- The one long scroll is now **GENERAL · BRAINS · CAMERAS · AUTOMATION ·
  ABILITIES · PHONE · PRO · SYSTEM**. Everything saves exactly as before.

### Changed — Cameras: the picture is the tile
- The camera grid shows the picture itself as the tile instead of a label with
  a thumbnail bolted on.
- **Signing cameras in now lives in Settings → CAMERAS**, not in the camera
  module. The module is for watching; Settings is for linking. The module's
  ADD button takes you straight there.

### Fixed
- **The installer reported the wrong version.** It hardcoded 0.11.2 while the
  app had moved on to 0.18.0, so Windows "Installed apps" showed a version
  seven releases old. There is now one version string and a test that fails the
  build if it ever drifts from package.json again.
- **Camera sign-in forms all painted at once.** A `display:flex` rule outranked
  the browser's own "hidden" rule, so switching brand tabs never actually hid
  anything and all four forms stacked on top of each other.
- **The Modules drawer clipped with no way to scroll** — the overhaul had
  dropped its scrolling rule.
- **Long toggle descriptions ran into the next setting's title** (Night Shift's
  text collided with HEARTBEAT). Rows can grow now instead of being pinned to a
  fixed height.
- **The schedule list rendered with stray bullets and wrong indentation**, and
  DOWNLOAD UPDATE could appear on boot when there was no update. Both were the
  app's own security policy silently blocking inline styles — the renderer
  console is completely clean now, so real errors can't hide in the noise.

510 tests pass.

## 0.17.0 — July 23, 2026

### Added — JARVIS's hands (slice 2, BETA): he can click and type for you
- Say **"click Save"**, **"type hello world into Notepad"**, **"open the File menu and click Save"**, **"select budget.xlsx in Explorer"**, or **"switch to Notepad"**. Off by default — Settings → SCREEN DRIVING (BETA).
- **File Explorer and Notepad only** in this first version. Chrome comes later, behind its own dedicated clean profile.
- **You see the plan first.** Every job shows a numbered plan card and waits for your OK. Steps that save, send, delete, download or overwrite pause again individually mid-job.
- **A STOP window stays on top the whole time** showing the current step in plain English. Press it, hit Escape, or say "stop" — everything ends instantly. The orb turns to a fast "HANDS ON SCREEN" state and a chime marks start and end.
- **Named buttons, never blind clicks.** JARVIS presses controls by their accessibility name through Windows UI Automation. If a control isn't there, or two share a name, he stops and asks — he never guesses at screen coordinates.
- **Hard walls, enforced in code, re-checked before every single press:** financial windows (banks, brokers, anything that spends) are blocked permanently with no off switch; sign-in and password surfaces refused; password fields never typed into; system/admin windows refused; a Windows permission prompt (UAC) ends the job and hands you the machine. Never runs unattended, on a schedule, or from the phone.
- **Honest logging**: every action is logged with what was pressed and where; anything typed is recorded as a fingerprint (hash) and length — never the text itself.

## 0.16.0 — July 20, 2026

### Added — Living-with-it fixes from real use
- **Interrupt anytime**: press Escape, the stop button, or say "JARVIS, stop" (or "stop", "quiet", "nevermind") to cut off a spoken reply mid-sentence — it now stops his voice, not just his thinking.
- **Close apps on request**: "close Chrome", "quit Notepad", "close File Explorer". Closes gracefully (apps can prompt to save); never force-kills, and never touches the Windows shell — the taskbar, Start menu and desktop always survive a "close File Explorer".
- **Speaks with other windows open**: fixed a Chromium quirk that silently paused JARVIS's voice when another window (like File Explorer) covered him.
- **Phone photos get findable names**: a photo sent from iOS used to land as a meaningless GUID JARVIS couldn't find. It now arrives as e.g. "Phone photo 2026-07-20 12-16.png", and the Send screen has an optional name field. Genuinely-named files are left alone.

## 0.15.0 — July 20, 2026

### Added — File authority: moves, copies, renames and organizing happen on request without an approval card; "delete" means the Recycle Bin and is refused when the bin cannot hold the item; permanent erasure remains impossible.

## 0.14.0 — July 19, 2026

### Added — JARVIS Mobile v2: bottom tabs, cameras on the phone (stills + alerts), phone-to-PC file sending, macOS-style look, HTTPS pairing QR
- Three-tab navigation: Chat, Cameras, Send. All tabs update with your system's light/dark theme.
- **Cameras**: view fresh snapshots from your Ring doorbell and other cameras, tap to refresh, receive badges and alerts for motion/doorbell events.
- **Send**: pick photos and files from your iPhone library, choose a destination folder on your PC, upload with file size validation (max 25 MB). Uploaded files appear immediately in that folder.
- **Pairing redesign**: Settings → MOBILE now shows a MOBILE PUBLIC URL (your private HTTPS Tailscale address). The QR code opens that address and pre-fills the six-digit code — no typing needed.
- **macOS-style design**: cleaner layout, real JARVIS app icon (re-add to home screen if upgrading), polished Typography and spacing.
- Voice messages still work in Chat over HTTPS (requires the secure pairing address, not HTTP).

## 0.13.0 — July 19, 2026

### Added — Scheduled tasks: reminders, agent requests, camera checks and daily briefings on a timer (off by default)
- Four task types: SPEAK (announce reminders aloud), ASK (run agent questions with file/tool access),
  BRIEFING (daily summary of tasks and PC status), and CAMERA (look at a camera and describe what you see).
- Master switch in Settings to enable/disable all tasks at once.
- Quiet hours (default 9 PM–7 AM) suppress audio but keep tasks visible on screen and in Activity log.
- Catch-up on restart: if JARVIS closes and a task's due time passes, it fires once on reopen with a late marker.
- Single timer with no polling: the schedule module creates exactly one OS timer at a time, pointed at the next due task.
- All task types are read-only and unattended: no approvals, no side effects beyond logging and display.
- Fully IPC-aware: task fires broadcast to all UI windows so Activity feeds and screens update in real time.

## 0.12.0 — July 18, 2026

### Added — JARVIS Mobile: phone chat + voice over Tailscale
- Send and receive chat messages from your iPhone while away from home.
- Press-and-hold for voice messages; replies stream as audio and text.
- Pair by scanning a QR code from Settings, revoke anytime from the device list.
- Runs over Tailscale (zero-config VPN); never exposed to the internet.
- Off by default. Turn on in Settings → MOBILE → PHONE ACCESS.

## Unreleased (agentic-brain branch)

### Added — Agentic brain (multi-step tools on every model)
- JARVIS can now take several steps from one request — search, read a file,
  then act — on the local brain AND the cloud brain. (Previously the cloud
  brain had no tools at all; it could only talk.)
- New tool: it can read a file's contents (approved folders only), not just
  find it — so "find the invoice, read the total, add a task" works end to end.
- One provider-agnostic loop drives Ollama, OpenAI, and Claude alike, so all
  three brains have the same abilities; only the model's raw smarts differ.
- Each step shows as a live status line while it works. Destructive actions
  still only happen through approval cards.

## Unreleased (command-center-skin branch)

### Added — Command Center skin (switchable)
- New SKIN setting: switch between Classic Amber and a cyan Command Center
  dashboard, saved and applied without a restart. Classic stays the default.
- The Command Center shows real data — CPU/RAM/GPU, projects, tasks, activity,
  and a glanceable cameras panel — and its colour tracks JARVIS's state
  (listening, thinking, speaking, working).
- Command bar, dock, FOCUS mode, and minimize-to-orb all use the real app
  actions; documents open as an overlay. Weather and Network panels are
  coming next.

## Unreleased (autonomy-engine branch)

### Added — Autonomy engine + camera reactions (slice 1)
- New AUTONOMY settings section: master switch plus four rules, all off by
  default.
- JARVIS can speak the doorbell aloud, speak motion alerts, show a
  "someone's here" card with the camera picture, and quiet daytime motion
  pop-ups (night window configurable, default 9 PM–7 AM).
- Autonomy only announces: nothing is sent, spent, deleted, or executed
  without the usual approval card. Everything it does shows in the
  Activity log.

### Fixed
- Ring arm/disarm works: system ids are passed through unchanged instead of
  being coerced to numbers (Ring location ids are non-numeric).

## 0.11.2 — July 14, 2026

### Fixed
- Voice can no longer get stuck at "Starting local voice" forever. The
  service now detects a failed or stalled engine start, restarts it once
  automatically, and otherwise says plainly to run Repair Voice. (The
  engine itself was healthy; the app lost track of it after an upgrade.)
- Long answers are readable: the response box grows with the reply,
  keeps line breaks, and scrolls instead of clipping to one line.

## 0.11.1 — July 14, 2026

### Fixed
- Opening a folder no longer freezes JARVIS: folder opens launch Explorer
  as a detached process instead of a blocking shell call. This freeze was
  also why diagnostics showed the wake word as not ready.
- AI tool calls are wrapped in a timeout and cannot hang a reply forever.
- Approval dialogs clean up their state even if resolving fails.
- Casual greetings ("how are you doing") get a quick local answer instead
  of a full AI round-trip; spoken replies retry when Windows voices load late.

(Credit: explorer fix and hardening from a Codex debugging session; a voice
change from that session that dead-locked wake-word startup was rejected.)

## 0.11.0 — July 13, 2026

- In-app update check (Settings > About & Updates): compares against the
  latest GitHub release and offers a download link. Nothing installs
  automatically. A quiet check runs at launch and notifies only when newer.
- Public repository: https://github.com/Adamdesgns/jarvis-local-assistant
- README rewritten for the public download page.

## 0.10.0 — July 13, 2026

Roadmap sweep: finished Phase 3, and delivered the buildable parts of
Phases 4, 5, and 6.

### Added
- **Document Q&A with citations** (Phase 3.4): "Ask my documents: <question>"
  retrieves the most relevant passages across your approved files and answers
  using only them, citing each claim [1][2] by filename and PDF page or text
  section. Cited files are clickable.
- **Look at my screen** (Phase 4.1/4.2/4.5): captures your screen and describes
  it with the cloud vision model, behind a red "viewing your screen" indicator,
  logged to Activity, with a live action timeline. Refuses clearly with no key.
- **Backup & Restore** (Phase 5.5): export your tasks, notes, folders, and
  routines to a file; import merges without deleting. API keys never exported.
- **Project dashboards** (Phase 5.3): "Show my Anvil dashboard" summarizes one
  project's tasks, notes, and recent files.
- **Privacy & Support docs** (Phase 6.4): PRIVACY.md and SUPPORT.md, bundled in
  the installer.

### Deferred (need heavy downloads or external accounts)
- Playwright browser automation (Phase 4.3/4.4) — ~300 MB browser download.
- Calendar and email integrations (Phase 5.1/5.2) — require OAuth sign-in.
- Code-signing certificate and public repo (Phase 6.3/6.5).

## 0.9.0 — July 13, 2026

### Added
- **Claude Cloud Brain**: Anthropic's Claude models (Haiku 4.5, Sonnet 5,
  Opus 4.8) now sit beside OpenAI and Ollama as a cloud option. Encrypted
  key storage, SAVE KEY & TEST, and a Cloud Provider choice that decides
  which cloud answers when both keys are saved.

### Fixed
- The task list did not refresh when a task was added through the command
  bar or voice (e.g. "add buying pipe dope to my list and tell me
  everything"). The task was saved correctly but the module kept showing
  "NOTHING PENDING" until an unrelated redraw. It now updates immediately.

## 0.8.1 — July 13, 2026

- The assistant brain now follows a Fable-style working prompt: lead with
  the outcome, plain honest sentences, never claim unconfirmed actions,
  check tools before guessing, and route destructive requests to the
  approval-carded commands.

## 0.8.0 — July 13, 2026

Phase 3 of the roadmap: the smarter local brain.

### Added
- Structured tool calling: the local Ollama model can use a documented set
  of safe tools (add tasks, list tasks, save and search notes, search
  files, open approved apps, read the clock) — capped at two tool rounds.
  Destructive and approval-gated actions are deliberately not callable by
  the model; they remain deterministic router commands with approval cards.
- Conversation sessions: follow-up questions work, kept per project; say
  "new conversation" to clear the context. The active project is part of
  the model's context.
- Streaming replies: local answers appear as they generate, with a STOP
  button (or Escape) that cancels cleanly.
- Model size presets: Small (qwen3:4b), Balanced (qwen3:8b), Advanced
  (qwen3:14b), or a custom model name.
- Document Q&A: "Ask my documents: what preheat does P91 need?" retrieves
  excerpts from approved folders and answers only from them, citing the
  source filenames.

### Verification
- 25 automated tests pass; syntax checks pass; audit reports 0
  vulnerabilities.

## 0.7.0 — July 13, 2026

Phase 2 of the roadmap: the daily-assistant release.

### Added
- Recurring tasks: "Remind me to X every day/week/month". Completing a
  repeating task schedules the next occurrence in the future.
- Morning briefing ("Good morning" or the START BRIEFING quick button):
  open and overdue tasks, next due items, latest note, and PC status.
- Task editing: click a title to edit it in place, click the priority chip
  to cycle low/normal/high, and TODAY / PROJECT filters.
- Searchable memory with click-to-edit notes, forget buttons, and the
  "forget about X" voice command.
- File Explorer home view with pinned folders (star button) and the last
  files opened through JARVIS.
- Watch folders (eye button): a Windows notification fires when files in a
  watched folder change, debounced to one notice per real change.
- Saved routines: "Start work" opens the routine's approved apps and
  project folders.

### Fixed
- Broken Windows junctions (Documents\My Music etc.) no longer appear in
  the File Explorer as dead folders.
- The explorer Up button stops at approved roots instead of erroring.

### Verification
- 21 automated tests pass; syntax checks pass; audit reports 0
  vulnerabilities.

## 0.6.1 — July 13, 2026

The 0.6.0 release was built in a cloud workspace that was lost before its
source could be downloaded. 0.6.1 rebuilds that work on Adam's own PC, where
the source is version-controlled with git so it cannot vanish again.

### Added
- Voice Diagnostics panel (Settings → Voice Diagnostics): seven green/red
  checks (microphone permission, microphone device, Python environment,
  speech model, wake-word model, service running, wake word listening),
  a live input-level meter, Test Microphone with transcript playback,
  a 15-second Test "Hey Jarvis", Repair Voice, and Copy Diagnostic Report.
- Module layout engine: drag modules by their header at any time, resize
  from all eight edges and corners, click to bring to front, stacking order
  saved, modules stay inside the workspace, and newly enabled modules look
  for open screen space.

### Fixed
- Install/Repair Local Voice previously launched an invisible PowerShell
  window that could hang forever. It now runs inside the app with each step
  streamed into the Diagnostics panel, and the voice service restarts
  automatically when it finishes.
- Deleting a file is approval-gated to the Recycle Bin (regression test added).

### Verification
- 13 automated tests pass; JavaScript syntax checks pass; the Python voice
  script compiles on Python 3.12; production dependency audit: 0 known
  vulnerabilities. Voice install verified end-to-end on Adam's laptop.

## 0.5.0 and earlier

Built in cloud sessions; see JARVIS-ROADMAP-AND-CLAUDE-HANDOFF.md for the
feature history.
