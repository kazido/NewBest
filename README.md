# New Best

**Track your Geometry Dash progress, with the clips to prove it.** A free Windows app that keeps your
levels, your runs and the videos of them in one place, and files the clips from your other games too.
No account, no cloud, no tracking.

### [Download for Windows](../../releases/latest)

Windows 10 or 11. [How to install](#install) · [Privacy](PRIVACY.md) · New Best is not made or endorsed by
RobTop Games.

![The Geometry Dash tracker](docs/screenshots/tracker.png)

![A level's page: progress, runs and clips](docs/screenshots/level.png)

![The clip library](docs/screenshots/clips.png)

## What it does

- **Levels:** In progress, Other and Completed, with best %, attempts and difficulty.
- **Runs:** every attempt, a history chart and a death map, and an activity calendar of your sessions.
- **Clips:** automatic tags (Completion, New best, Fluke, Choke and more), autoclip when you beat a level,
  trimming, a Discord-sized copy on your clipboard, and level videos made from your runs.
- **Library:** clips sorted into folders by game, search and filters, cleanup and storage pages.

## Install

1. Download **NewBest-1.1.0-setup.exe** from the [latest release](../../releases/latest) and run it.
2. The installer isn't signed, so Windows may say "Windows protected your PC". Click **More info**, then
   **Run anyway**.

There are no automatic updates. To update, run the newer installer over the old one. If the mod changed,
the Guide offers **Update the mod**.

## Setup

The first time it opens, New Best walks you through these steps. You can skip it and come back: **Guide >
Get set up** shows what is done and what is left.

1. **Choose where clips go.**
2. **Recording.** New Best records through [OBS Studio](https://obsproject.com), which is free. It can set up
   its own copy (Settings > Recording), or set up the OBS you already have.
3. **Geometry Dash (optional).** Install [Geode](https://geode-sdk.org), then press **Install the mod** on the
   same page with the game closed. The mod isn't in Geode's mod list. It adds a **Capture** button to the
   pause menu and tells New Best about your runs. Without it you can still add levels and clips by hand.

## Clipping

- **Alt+S** saves the last stretch of play (in your own OBS, set this key under Hotkeys > Save Replay).
- **Capture** in the pause menu keeps the attempt you just played (needs the mod).
- With the mod, beating a level from 0 saves a clip on its own. Long runs and new bests can too (Settings > Games).
- **Alt+Z** shows or hides New Best.

## Start position keys

These need the mod and don't work in platformer levels. Change them in the mod's Geode
settings.

| Key | What it does |
| --- | --- |
| **V** (hold half a second) | Saves your favorite start position, or in practice mode your last checkpoint |
| **C** | Jumps to the favorite; press again to go back |
| The game's previous / next start position keys | Switch between the start positions of your linked copies |

The game gives the last pair no keys to begin with: set them in Geometry Dash's own key settings. Nothing
you do from a start position counts as progress.

## Common problems

- **"Not recording", or no clip is saved:** OBS has to be running with its replay buffer on. Open the Guide
  to see which part is missing.
- **The clip is black:** use a Game Capture or Display Capture source in OBS, then restart the game.
- **No popup over the game:** popups can't draw over exclusive fullscreen. You still hear the sound, or use
  borderless fullscreen.
- **The Guide says Geometry Dash wasn't found:** it looks in your Steam libraries. For another copy, put
  `bry400.newbest.geode` from the release into the game's `geode\mods` folder yourself.
- **Runs don't show up:** check that the mod is enabled in Geode, and restart the game after installing it.

## Uninstall

Windows Settings > Apps > New Best > Uninstall. Your library is kept unless you tick the box to delete the
app's data. Remove the mod from Geometry Dash on Geode's mods page. Your clips are never deleted.

## Where your data is

| What | Where |
| --- | --- |
| Clips | The folder you chose |
| Library, thumbnails, sounds, New Best's own OBS | `%APPDATA%\com.bry400.newbest` |
| Files shared with the Geometry Dash mod | `%LOCALAPPDATA%\NewBest` |

## Privacy

Your clips are never uploaded, and there is no account or telemetry. New Best goes online only to fetch
level pictures, level names and the extreme demon list, and to download OBS when you ask it to. The
[privacy note](PRIVACY.md) says exactly what is sent and to whom.

## Building from source

Needs Rust, Node.js, FFmpeg and the Visual Studio C++ build tools.

```powershell
npm install
npx tauri-plugin-libmpv-api setup-lib   # the mpv player libraries
npm run tauri dev                       # run the app
npm run setup-ffmpeg                    # before building an installer
npm run tauri build                     # the installer
```

The mod in [`gd-mod/`](gd-mod) builds with the Geode SDK. Put the `.geode` file in `src-tauri/mod/` to
include it in the installer. Core tests: `cd crates/newbest-core; cargo test`.

## Made with AI

The code in New Best was written by AI (Claude), directed and tested by bry400.

## Credits

- Level pictures: [Level Thumbnails](https://levelthumbs.prevter.me)
- Extreme demon ranks: [AREDL](https://aredl.net)
- Level search backup: [GDHistory](https://history.geometrydash.eu)
- The installer includes [FFmpeg](https://ffmpeg.org) and [mpv](https://mpv.io), which have their own
  licenses (Settings > Licenses). [OBS Studio](https://obsproject.com) is not included.

New Best is not made, endorsed by or affiliated with RobTop Games. Geometry Dash belongs to RobTop Games.

Bugs and ideas: [open an issue](../../issues).
