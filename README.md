# Novafix

A personal streaming site with full BingeBang movie and TV-series browsing, daily trending movie discovery, a local HLS stream relay, AirPlay subtitle packaging, English/Chinese subtitle lookup and uploads, MP4 downloads, watchlists, and resume playback. Docker Compose runs the complete app on a Linux homelab. Node.js 22+; no npm install step or third-party Node dependencies. HLS.js is bundled for browser playback.

## Start

```sh
cd /Users/shorty/Documents/Projects/novafix-movie-streaming
npm start
```

Open http://localhost:4188. For an iPhone, iPad, or TV on your Wi-Fi:

```sh
npm run start:lan
```

Open the `TV / phone` address printed by the server in Safari on your phone. Keep this computer awake and connected. Allow Node through the macOS firewall if prompted. Stop with Control-C. Set `PORT=4180 npm run start:lan` to use another port.

The server stays on localhost by default. LAN mode exposes the library, upload and editing controls to devices on your network without a login: use it on a trusted home network and do not forward the port to the internet.

## Linux homelab with Docker Compose

Copy this project folder to your Linux server. The image is built for the server’s architecture (amd64 or arm64); a Mac FFmpeg executable is excluded from the Docker build. Install Docker Engine with its Compose plugin, then run from the project folder:

```sh
cp .env.example .env
# Edit .env: replace 192.168.1.50 with your server’s actual LAN IP or hostname.
docker compose up -d --build
docker compose logs -f novafix
```

Set `NOVAFIX_PUBLIC_URL` to the exact address your devices will use, e.g. `http://192.168.1.50:4188`. `NOVAFIX_PORT` changes the host port; update the URL to match. Optional `NOVAFIX_ALLOWED_HOSTS` adds comma-separated IPs/hostnames without ports. This explicit host configuration allows access through Docker’s bridge network while retaining host validation. Open that address on your iPhone/iPad/Mac. Health: `/api/health`.

The container runs as the unprivileged `node` user. The `novafix-data` named volume holds `data/library.json`, `data/catalogue-cache.json`, `media/`, and `downloads/`. `docker compose down` retains this volume; `docker compose down -v` deletes it. To update, copy updated code and run `docker compose up -d --build` again. Run only one instance against the same storage. Prepared download jobs survive a restart; an interrupted preparation is marked failed and can be retried.

To migrate your existing library and uploads, stop the Mac server while copying them, start then stop the container once, and use a stopped helper container to copy into its volume (from the Linux project folder):

```sh
docker compose stop novafix
docker compose run --rm --no-deps --user root -v "$PWD/data:/import/data:ro" -v "$PWD/media:/import/media:ro" --entrypoint sh novafix -c 'cp -a /import/data/. /var/lib/novafix/data/ && cp -a /import/media/. /var/lib/novafix/media/ && chown -R node:node /var/lib/novafix'
docker compose up -d
```

Browser watchlists and watch history remain device-local. Back up the named volume separately. For bind mounts instead of the named volume, give UID/GID 1000 write access to the mounted directory.

For an existing HTTPS reverse proxy, preserve the original `Host` header and set `NOVAFIX_PUBLIC_URL=https://your-hostname`; proxy **all** paths, including `/stream/`, `/media/`, and `/downloads/`, to port 4188. Allow long streamed responses and large uploads; turn off response buffering for media. The hostname and certificate must be trusted and reachable by the TV. The app is intended for a trusted LAN or private network; it has no built-in login. Avoid an authentication proxy that blocks the receiver’s tokenized `/stream/` or `/downloads/` URLs. No serverless hosting configuration or separate frontend deployment is required.

## Save movies and episodes to a device

1. Play a title, load any subtitles you want, and press **Download**.
2. Select an MP4 with available embedded subtitles, video/audio only, or a TV-safe copy with selected subtitles burned in.
3. Press **Prepare MP4**. Keep the server running. Standard copies remux the original video/audio without re-encoding; compatible codecs are required. A source that cannot be put in MP4 reports an error.
4. When ready, press **Save MP4 to device**. On iPad/iPhone, Safari saves to Files/Downloads; if it opens a preview, use **Share → Save to Files**. Embedded subtitle display depends on your offline player; TV-safe subtitles are always in the picture.

The header’s **Downloads** button lists recent jobs and ready copies. Saving uses a normal streamed file attachment with byte ranges; it does not load the entire movie into browser memory. Copies are kept on the server for 24 hours after completion, then removed during periodic cleanup. Device files you already saved remain yours. Two preparations may run at once, each capped at 12 GiB by default (`NOVAFIX_DOWNLOAD_LIMIT_GB`). Cancel from the Downloads panel. Downloads still depend on the source remaining available while preparation runs.

Docker installs FFmpeg automatically. This Mac checkout includes a private FFmpeg executable in `.runtime/`. On another native Node installation, use a system FFmpeg, set `NOVAFIX_FFMPEG_PATH`, or run:

```sh
npm run setup:ffmpeg
```

This optional helper downloads `ffmpeg-static@5.3.0` through npm into `.runtime/`, retaining its license notices. Restart Novafix afterward. Playback and HLS subtitle packaging do not require FFmpeg. Linux burn-in needs a font with Chinese glyphs (included in Docker as `fonts-noto-cjk`).

## Watch on TV

1. Connect your Apple TV / AirPlay-compatible television and your phone or Mac to the same Wi-Fi.
2. Open the server’s LAN address in Safari. Play a film, use **Find EN / 中文** or upload subtitles if needed, and select English, Chinese, or both. Wait for **TV subtitles ready**.
3. Press **AirPlay** in the player and choose the TV. Safari's native video controls also expose AirPlay.

AirPlay requires compatible hardware and Safari; other browsers show connection instructions. MP4 containing H.264 video and AAC audio is the most broadly compatible choice. Safari uses native HLS. Other browsers with MediaSource support use the bundled HLS.js 1.7.3 player. The local relay rewrites playlists and serves media segments from the same origin, so third-party CORS rules do not prevent playback in Novafix. A file extension alone does not guarantee that its codecs are supported. MKV, DRM streams, iframe players, and ordinary movie webpages are not supported as direct videos.

The app uses Apple's `webkitShowPlaybackTargetPicker()` with `x-webkit-airplay="allow"` and native HLS in Safari. The earlier player attached subtitles only to the browser, so they were absent when the TV fetched the video. Novafix now adds English, Chinese, and a combined bilingual rendition to an HLS multivariant playlist. WebVTT segments contain `X-TIMESTAMP-MAP` values read from the actual video clock, cover the full movie, and retain cues across seeks. Subtitle selection reloads the master with that track selected by default and preserves playback position. Choose a language before connecting AirPlay; if already connected, reconnect after changing language if the receiver does not update.

This packaging supports on-demand HLS sources with readable MPEG-TS or fragmented MP4 timing. It uses the source’s ordinary AES-128 key when present; protected DRM formats remain unsupported. If packaging fails, the player displays the reason and retains browser captions. Physical TV subtitle rendering still needs checking on your receiver.

For direct MP4 files, or receivers that still omit HLS caption tracks, choose **TV-safe copy** below the player. Pick English, Chinese, or both, then **Prepare MP4**. This re-encodes the movie with subtitles permanently in the picture. When ready, choose **Play this copy** and AirPlay it. Burned subtitles work as video pixels and cannot be turned off. Preparation can take substantial CPU time. Docker includes FFmpeg plus Chinese fonts. Screen Mirroring remains an immediate alternative.

Your TV fetches the stream directly from Novafix. Open a LAN URL reachable by the TV, not `localhost`, and keep the server awake. On networks that isolate wireless clients or with a VPN hostname unreachable by the TV, fix network reachability first. Third-party receivers can vary in codec support.

## Your movies and episodes

**Add to library** accepts a direct HTTP(S) media URL or a local upload. Add English and Chinese WebVTT URLs in the form, or upload `.srt` / `.vtt` tracks from the player. Uploaded SRT files are converted to WebVTT by the server, preserving UTF-8 Chinese. Choose the file's language when prompted. This adds an existing translation; the app does not translate dialogue. Website streams also support subtitle lookup through **Find EN / 中文**.

Choose **TV episode** and supply the show, season, and episode numbers. The player groups episodes from the same show. A subtitle preference can be saved in **Library & sources**. Watch history, subtitle preference and My list live in browser localStorage, separately on each browser/device.

Uploaded media is stored in `media/`, using unique names. The catalogue is stored in `data/library.json`, with atomic file replacement. Run one server process per project directory. Back up both folders together. Removing a library entry keeps its uploaded video and subtitle files; delete unused files from `media/` yourself when you no longer need them. Maximum video upload is 8 GB; maximum subtitle upload is 5 MB. Uploaded subtitles must be UTF-8.

You can also place a compatible video in `media/` and add its URL, e.g. `http://localhost:4188/media/my-film.mp4`. When watching across devices, prefer uploading via the form so the app stores a relative media URL that works on your LAN address too.

## Catalogue preferences & TV series

The catalogue shows movies and TV series from **2001 onward**. The cutoff applies to title searches too. Existing older entries stay in the local database but are hidden from browsing. Anime is excluded using genre plus original-language/country metadata. Japanese live-action titles and Western animation are handled separately; ambiguous animated titles are checked against their detail metadata, and hidden if classification cannot be confirmed.

**Discover** defaults to **Hot now**: the source's daily trending movie order, filtered by these preferences, followed by other popular movies. Trending badges show rank within that filtered daily list. Release date is not used as the default heat ranking. The hero uses the same order. Data refreshes every 15 minutes while the server runs.

**Movies** and **TV shows** browse the source catalogue on demand, 24 source entries at a time. They are not restricted to the small set cached for Discover. Choose a year range, browse pages, or use title search. Early pages load directly from the source without counting every year first. For jumps beyond the source's silent 500-page cap, the browser splits large movie selections into smaller year ranges. Listing counts reflect source matches before anime filtering, so some pages can contain fewer than 24 visible titles. Broad searches that hit the source's limit ask for a more specific title.

Completed catalogue pages are cached in `data/catalogue-cache.json` across restarts. Pages are fresh for 15 minutes; cached pages up to 24 hours old appear immediately while the source refreshes in the background. Failed refreshes retain the cached page and show a warning. Switching filters cancels abandoned requests, and request starts are paced with at most two source responses in flight. The browser also reuses recently viewed pages, so returning to a page avoids a blank loading screen. **Refresh catalogues** clears these caches and fetches new data.

The search bar has a **Movies / TV shows** selector. Search respects the 2001 cutoff and anime preference; optional genre/year controls are disabled while a title search is active because the source's search endpoint does not combine those filters. `Brooklyn 99` and `B99` are recognized as `Brooklyn Nine-Nine` in TV searches.

Selecting a TV show opens a season picker with available episode counts. Choose an episode to watch it in the existing AirPlay/subtitle player. The episode menu can switch to another episode from the current season. Verified source entries include **Victorious (2010, four seasons)**, **iCarly (2007, six seasons)**, **iCarly (2021, three seasons)**, and **Brooklyn Nine-Nine (2013, eight seasons)**. Only episodes actually returned by the source are shown.

Movies and shows selected from the full catalogue are saved locally when watched or added to My list. Merely browsing a page does not copy the entire source catalogue into `data/library.json`. Your uploads, custom feeds, watchlist, subtitle preferences and watch history remain intact.

## Live website scraping

BingeBang is enabled by default, including for an existing library created by the earlier version. On startup and every 15 minutes, Novafix reads the site's daily/weekly trending movie lists and TV catalogue. Discover shows hot movies first and a TV shelf featuring the requested shows. Its trending movie feed excludes future-dated titles. Full Movies and TV shows browsing is paginated separately and can also contain upcoming listings, whose streams may not yet be available. Counts and update errors appear in **Library & sources → Website sources**. Its checkbox pauses or resumes automatic refreshes; the refresh button requests an immediate update.

When you press Watch, the server reads that title's public player page, uses the playback ticket supplied by the page, and tries its listed streaming servers. It decodes the normal player API response as data without evaluating remote scripts. Streams are relayed through this computer, including nested playlists and segment/key URLs. This keeps the player and AirPlay stream on a reachable local origin. Normal playback streams through memory. Choosing Download or TV-safe copy explicitly saves a temporary prepared file on the server. Playback URLs are temporary, exist in server memory, and are refreshed by reopening a title. Leave the server and this computer running throughout playback.

The adapter was verified against `https://bingebang.st` on 2026-10-26. Source domains, response formats, stream availability, and media quality can change. A listed title can still have an unavailable server. Errors remain visible and each source title links to its original page. The adapter respects rate limits, stops at verification requirements, and does not solve CAPTCHAs, log into accounts, or bypass DRM. Zoechip and Flystream adapters are not included; BingeBang is the source verified for this version.

Press **Find EN / 中文** in a source title's player to search OpenSubtitles through the source's normal subtitle interface. The source must have an IMDb reference. Subtitle coverage is title-specific: English or Chinese can be absent, and new releases may have neither. Returned subtitle tracks are served as local WebVTT tracks. You can still upload your own English or Chinese SRT/VTT files. Subtitle files from lookup remain in the current playback session; uploads persist with the title. For HLS, found tracks are packaged for AirPlay automatically. Dual captions use one combined HLS rendition. Use a TV-safe copy if the receiver still omits captions.

Removing a scraped title hides it from subsequent Discover refreshes. It can still be found in the full source catalogue and explicitly added back. Your existing manual entries, uploaded media, feeds, preferences, and watch history are preserved when upgrading. Old cached source entries remain available after they leave the latest-results page.

## Custom JSON catalogues

In **Library & sources**, connect an HTTP(S) JSON catalogue from a provider or media server you are authorized to use. Use `catalogue.example.json` as the schema. The server syncs immediately, at startup, every 15 minutes while running, and when you click refresh. The browser reloads the catalogue every minute. Choose **Latest releases** to sort by `releaseDate`.

A feed can be an array or `{ "items": [...] }`. Each item needs `title` and a direct `url`. Optional fields include `externalId`, `type` (`movie` or `episode`), `series`, `season`, `episode`, `releaseDate` (`YYYY-MM-DD`), `year`, `genre`, `duration` (display text), `description`, `poster`, `credit`, `creditUrl`, and `subtitles` (`lang`, `label`, `url`). Supported subtitle languages: `en`, `zh`, `zh-Hans`, `zh-Hant`. Remote subtitle URLs should point to WebVTT with suitable CORS headers; use uploads for SRT files.

Keep `externalId` stable to update metadata or expiring playback URLs without creating duplicates. Each feed may contain at most 2,000 entries and 2 MB of JSON. Up to 20 feeds can be connected. Items omitted by a later feed remain in your library; disconnecting a feed removes its imported entries. A failed refresh keeps the previous library and shows the error with that source.

Custom JSON feeds still need actual playable links and subtitle tracks. Do not use a movie webpage URL as a direct video URL; built-in website source entries are resolved by their adapter when played. Direct streams can expire or become unavailable.

## Included starter films & attribution

Four fallback Creative Commons open films stream from Blender's official `video.blender.org` service. They require internet access; artwork, fonts, and Sintel subtitles are included locally. Third-party streams can change or become unavailable.

- **Sintel** (2010): © Blender Foundation, https://durian.blender.org/ — CC BY 3.0. Official English and Traditional Chinese subtitles. https://durian.blender.org/sharing/
- **Big Buck Bunny** (2008): © Blender Foundation, https://peach.blender.org/ — CC BY 3.0. https://peach.blender.org/about/
- **Tears of Steel** (2012): © Blender Foundation, https://mango.blender.org/ — CC BY 3.0.
- **Elephants Dream** (2006): © Blender Foundation / Netherlands Media Art Institute, https://orange.blender.org/ — CC BY 2.5.

Sintel hero still and artwork: © Blender Foundation | durian.blender.org, CC BY 3.0. Film credits are preserved in the full streams. English subtitles: `https://durian.blender.org/wp-content/content/subtitles/sintel_en.srt`. Chinese subtitles: `https://download.blender.org/durian/subs/sintel_zh.srt`.

DM Sans and Manrope are bundled under the SIL Open Font License; see `public/assets/DM-Sans-OFL.txt` and `public/assets/Manrope-OFL.txt`.

## Verify

```sh
npm test
```

Tests cover the year boundary, anime classification, daily trending order, full series/episode mapping, complete catalogue pagination across provider caps, early-page request counts, cancellation and shared requests, persistent/stale caches, bounded metadata lookups, and source catalogue mapping, future-date exclusion, public player parsing and stream resolution, HLS playlist rewriting, relay destination validation, SRT conversion, Chinese text, source validation and stable catalogue IDs, HTTP byte ranges / seeking, uploads, track attachment, catalogue updates and disconnection, local persistence, and cross-origin / invalid-host protection. Integration tests create an isolated temporary library and never edit your real collection. Additional tests exercise AirPlay playlist links, actual stream timestamps, bilingual cues and seeks, FFmpeg MP4 subtitle streams, burned caption pixels, and download persistence. Run real media tests with `NOVAFIX_TEST_FFMPEG="$PWD/.runtime/ffmpeg" npm test` (or set the path to your system FFmpeg). No frontend build step is needed.

HLS.js 1.7.3 is distributed under the Apache License 2.0; see `public/vendor/hls.LICENSE`. Movie descriptions and artwork are supplied by the connected source and its metadata providers.
