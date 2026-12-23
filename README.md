# New Best

A Geometry Dash progress tracker for Windows, with your OBS replay clips behind it. It keeps your levels,
your runs and the videos of them in one place, and it also files the clips from your other games.
Everything is stored on your PC: no account, no cloud, no telemetry.

New Best used to be called ClipDeck. Some internal names, and this repository, still use the old one.

![The Geometry Dash tracker](docs/screenshots/tracker.webp)

![A level's page, with its runs](docs/screenshots/level.webp)

## Geometry Dash

- **Your levels** sorted into In progress, Other and Completed, with your best %, attempts and difficulty.
  Add any level by searching for it.
- **Level pages** show your runs from 0, start position and practice runs, and a history chart.
- **Automatic clip tags:** Completion, New best, Fluke, Choke and Start position, worked out from each run.
- **Wishlist and favorites**, your own enjoyment rating for beaten levels, and a link to your YouTube upload.
- **Level videos:** join your runs into one video, or bring in old recordings.
- **Player cards:** copy or save a picture of your hardest level or your demons.
- **Extreme demon ranks** from the [All Rated Extreme Demons List](https://aredl.net).

### The in-game mod (experimental)

Automatic run tracking and the **Capture** button in the pause menu come from a [Geode](https://geode-sdk.org)
mod in [`gd-mod/`](gd-mod). It is a local test, it is not in Geode's mod list, and there is no ready-made
download. Without it you can still add levels by hand and save clips with your save key.

## Clips

- **Library:** thumbnails, search, filters, sorting, folders, tags, favorites and notes.
- **Sorted by game:** new clips are filed into a folder for the game you were playing.
- **Player:** switch between audio tracks, step frame by frame and scrub quickly.
- **Trim and share:** lossless or precise trimming, and a Discord-sized copy placed on your clipboard.
- **Cleanup and Storage:** go through old clips one at a time, and see what takes up space.
- **Popups and sounds** when a clip is saved.

![The clip library](docs/screenshots/clips.webp)

OBS does the recording. New Best talks to it on your own computer, and its **Guide** sets OBS up for
clipping, including how to stream at the same time.

## Download

**There is no New Best installer yet.** The one on the [Releases page](../../releases) is version 1.0.0 under
the old name, ClipDeck. It is a clip manager only, without the Geometry Dash tracker. To use New Best, build
it from source.

## Building from source

You need Windows 10 or 11, [OBS Studio](https://obsproject.com), Rust, Node.js, FFmpeg and the Visual Studio
C++ build tools.

```powershell
npm install
npx tauri-plugin-libmpv-api setup-lib   # downloads the mpv player libraries
npm run tauri dev                       # run the app
npm run setup-ffmpeg                    # before building an installer: bundles FFmpeg
npm run tauri build                     # creates the installer
```

Tests for the core logic: `cd crates/clipdeck-core && cargo test` (needs FFmpeg on your PATH).

## Privacy

Your clips are never uploaded. A trim replaces the clip only when you ask for it, and the original goes to
the Recycle Bin. New Best goes online only for Geometry Dash:

- **Level search**, when you use it: the Geometry Dash servers, with [GDHistory](https://history.geometrydash.eu)
  as a backup. It sends your search text, or level IDs when it looks up names.
- **Extreme demon ranks:** downloads the public list from api.aredl.net.
- **Level pictures:** asks [Level Thumbnails](https://levelthumbs.prevter.me) for a level's picture by its ID.

## Credits

The installer includes [FFmpeg](https://ffmpeg.org) and [mpv](https://mpv.io) (libmpv), separate projects with
their own licenses. OBS Studio is not included. New Best is not affiliated with RobTop Games.

Bug reports and ideas are welcome: open an [issue](../../issues).
