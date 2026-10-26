# Novafix

A personal streaming site with full BingeBang movie and TV-series browsing, daily trending movie discovery, a local HLS stream relay, native Safari AirPlay, subtitle lookup and uploads, watchlists, and resume playback. Node.js 22+; no npm install step or third-party Node dependencies. HLS.js is bundled for browser playback.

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

## Watch on TV

1. Connect your Apple TV / AirPlay-compatible television and your phone or Mac to the same Wi-Fi.
2. Open Novafix in Safari. Play a film and select a subtitle language.
3. Press **AirPlay** in the player and choose the TV. Safari's native video controls also expose AirPlay.

AirPlay requires compatible hardware and Safari; other browsers show connection instructions. MP4 containing H.264 video and AAC audio is the most broadly compatible choice. Safari uses native HLS. Other browsers with MediaSource support use the bundled HLS.js 1.7.3 player. The local relay rewrites playlists and serves media segments from the same origin, so third-party CORS rules do not prevent playback in Novafix. A file extension alone does not guarantee that its codecs are supported. MKV, DRM streams, iframe players, and ordinary movie webpages are not supported as direct videos.

The app uses Apple's `webkitShowPlaybackTargetPicker()` with `x-webkit-airplay="allow"`. Actual TV discovery and subtitle delivery must be checked on your hardware. External WebVTT subtitle delivery differs by receiver and source. If a selected subtitle does not appear on your TV, use Safari Screen Mirroring or a source with subtitles packaged into its HLS stream. Dual subtitles are an HTML overlay: use Screen Mirroring to show both languages on the TV. Native video fullscreen / native AirPlay may omit that overlay.

## Your movies and episodes

**Add to library** accepts a direct HTTP(S) media URL or a local upload. Add English and Chinese WebVTT URLs in the form, or upload `.srt` / `.vtt` tracks from the player. Uploaded SRT files are converted to WebVTT by the server, preserving UTF-8 Chinese. Choose the file's language when prompted. This adds an existing translation; the app does not translate or automatically download subtitles for your movies.

Choose **TV episode** and supply the show, season, and episode numbers. The player groups episodes from the same show. A subtitle preference can be saved in **Library & sources**. Watch history, subtitle preference and My list live in browser localStorage, separately on each browser/device.

Uploaded media is stored in `media/`, using unique names. The catalogue is stored in `data/library.json`, with atomic file replacement. Run one server process per project directory. Back up both folders together. Removing a library entry keeps its uploaded video and subtitle files; delete unused files from `media/` yourself when you no longer need them. Maximum video upload is 8 GB; maximum subtitle upload is 5 MB. Uploaded subtitles must be UTF-8.

You can also place a compatible video in `media/` and add its URL, e.g. `http://localhost:4188/media/my-film.mp4`. When watching across devices, prefer uploading via the form so the app stores a relative media URL that works on your LAN address too.

## Catalogue preferences & TV series

The catalogue shows movies and TV series from **2001 onward**. The cutoff applies to title searches too. Existing older entries stay in the local database but are hidden from browsing. Anime is excluded using genre plus original-language/country metadata. Japanese live-action titles and Western animation are handled separately; ambiguous animated titles are checked against their detail metadata, and hidden if classification cannot be confirmed.

**Discover** defaults to **Hot now**: the source's daily trending movie order, filtered by these preferences, followed by other popular movies. Trending badges show rank within that filtered daily list. Release date is not used as the default heat ranking. The hero uses the same order. Data refreshes every 15 minutes while the server runs.

**Movies** and **TV shows** browse the source catalogue on demand, 24 source entries at a time. They are not restricted to the small set cached for Discover. Choose a year range, browse pages, or use title search. The browser handles the source's silent 500-page cap by splitting large movie selections into smaller year ranges. Listing counts reflect source matches before anime filtering, so some pages can contain fewer than 24 visible titles. Broad searches that hit the source's limit ask for a more specific title.

The search bar has a **Movies / TV shows** selector. Search respects the 2001 cutoff and anime preference; optional genre/year controls are disabled while a title search is active because the source's search endpoint does not combine those filters. `Brooklyn 99` and `B99` are recognized as `Brooklyn Nine-Nine` in TV searches.

Selecting a TV show opens a season picker with available episode counts. Choose an episode to watch it in the existing AirPlay/subtitle player. The episode menu can switch to another episode from the current season. Verified source entries include **Victorious (2010, four seasons)**, **iCarly (2007, six seasons)**, **iCarly (2021, three seasons)**, and **Brooklyn Nine-Nine (2013, eight seasons)**. Only episodes actually returned by the source are shown.

Movies and shows selected from the full catalogue are saved locally when watched or added to My list. Merely browsing a page does not copy the entire source catalogue into `data/library.json`. Your uploads, custom feeds, watchlist, subtitle preferences and watch history remain intact.

## Live website scraping

BingeBang is enabled by default, including for an existing library created by the earlier version. On startup and every 15 minutes, Novafix reads the site's daily/weekly trending movie lists and TV catalogue. Discover shows hot movies first and a TV shelf featuring the requested shows. Its trending movie feed excludes future-dated titles. Full Movies and TV shows browsing is paginated separately and can also contain upcoming listings, whose streams may not yet be available. Counts and update errors appear in **Library & sources → Website sources**. Its checkbox pauses or resumes automatic refreshes; the refresh button requests an immediate update.

When you press Watch, the server reads that title's public player page, uses the playback ticket supplied by the page, and tries its listed streaming servers. It decodes the normal player API response as data without evaluating remote scripts. Streams are relayed through this computer, including nested playlists and segment/key URLs. This keeps the player and AirPlay stream on a reachable local origin. Video is streamed through memory and is not saved to disk. Playback URLs are temporary, exist in server memory, and are refreshed by reopening a title. Leave the server and this computer running throughout playback.

The adapter was verified against `https://bingebang.st` on 2026-10-26. Source domains, response formats, stream availability, and media quality can change. A listed title can still have an unavailable server. Errors remain visible and each source title links to its original page. The adapter respects rate limits, stops at verification requirements, and does not solve CAPTCHAs, log into accounts, or bypass DRM. Zoechip and Flystream adapters are not included; BingeBang is the source verified for this version.

Press **Find EN / 中文** in a source title's player to search OpenSubtitles through the source's normal subtitle interface. The source must have an IMDb reference. Subtitle coverage is title-specific: English or Chinese can be absent, and new releases may have neither. Returned subtitle tracks are served as local WebVTT tracks. You can still upload your own English or Chinese SRT/VTT files. Subtitle files from lookup remain in the current playback session; uploads persist with the title. Dual captions work on the current screen; use Screen Mirroring if your AirPlay receiver does not carry the external tracks.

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

Nineteen tests cover the year boundary, anime classification, daily trending order, full series/episode mapping, complete catalogue pagination across provider caps, and source catalogue mapping, future-date exclusion, public player parsing and stream resolution, HLS playlist rewriting, relay destination validation, SRT conversion, Chinese text, source validation and stable catalogue IDs, HTTP byte ranges / seeking, uploads, track attachment, catalogue updates and disconnection, local persistence, and cross-origin / invalid-host protection. Integration tests create an isolated temporary library and never edit your real collection. No build step is needed.

HLS.js 1.7.3 is distributed under the Apache License 2.0; see `public/vendor/hls.LICENSE`. Movie descriptions and artwork are supplied by the connected source and its metadata providers.
