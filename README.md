<h1><img src="follow/img/ico-follow.svg" width="40" height="40" align="top" alt=""> Follow</h1>

A plugin for [Silo](https://github.com/YouROK/TorrServer/tree/silo) (the successor of TorrServer) that keeps a series up to date.
Uploaders add new episodes by replacing the torrent of the same topic; Follow notices and swaps the torrent in your library.
Title, poster, category and watched marks stay, even when the uploader renames the files.

![The Follow page: followed series with their episode counts, and a field to add one by its link](docs/series.png)

- **Add a series by its link**: on the Follow page, or by posting it in a Telegram chat.
- **Safe swap**: the old torrent goes only when the new one has its file list and nobody is watching (12 h at most).
- **Telegram message** when new episodes can be played.
- **Stops by itself** two weeks after a season is complete, or at once if it was complete when you added it.
- **Removed from Silo = no longer followed**: delete a torrent in Silo and Follow forgets its series about 10 minutes later.
- **Posters**: a torrent without one gets it from the site, or from TVmaze for RuTracker series.
- Every Silo account follows its own series; only the owner sees the settings.

To know when a season is complete, Follow reads the number of episodes from the site ("1-9 из 10"). When it isn't there,
Follow asks once in Telegram at the first update (tap a number or reply with one), or you enter it on the Follow page.
Without a number the series is followed until you stop it.

## Sites

| Site | Checked | Good to know |
|---|---|---|
| RuTracker | every 30 min | No login. A link alone works when the topic was updated in the last weeks; otherwise add its torrent to Silo first and pick it on the Follow page |
| Toloka | every hour | Needs your Toloka login |
| AniLiberty | every 30 min | No login. Takes the best version: highest resolution, then bitrate |

Each site is one entry in [`follow/sites.json`](follow/sites.json); see [SITES.md](SITES.md) to add one.

## Telegram

Optional. Post a link, get a 👍, then a message when it can be played, after every update and when the season is complete (an example):

<img src="docs/telegram.png" width="600" alt="A link posted in Telegram, answered with a thumbs up, then the messages Added to Silo, Series updated with the question how many episodes there will be, and Season complete; a second link to a finished series is answered with Added to Silo, season complete">

1. Send `/newbot` to `@BotFather` and copy the token. Use this bot only for Follow: two programs can't read the same bot's messages.
2. Send `/setprivacy` to `@BotFather`, pick the bot and choose Disable. Otherwise it sees only `/follow <link>`.
3. Add the bot to your group, then enter the token and the chat ID in Follow's settings. For one topic of a group use
   `chat/topic`, like `-1001234567890/15`.
4. Tick "Add series from links sent there" to add series this way. They go to the owner's library.

## Parts

| | |
|---|---|
| `follow/` | the plugin: `service.js` (the work), `sites.json` (the sites), `index.html` + `js/app.js` (the page) |
| `helper/silo-follow` | a Python script without dependencies. Silo plugins have no timers and can't read binary files, so it wakes the plugin every 5 minutes, reads the sites with `.torrent` downloads, and listens to the Telegram bot |
| `helper/*.service`, `*.timer` | run the helper with systemd |
| `test/` | end-to-end tests on throw-away Silos with stand-ins for all sites |
| `build.py` | packs the plugin into `dist/follow-<version>.zip` |

## Install

Silo is expected in `/opt/silo`, running as user `silo` on port 8090 of the same machine. Otherwise change the paths in
`helper/silo-follow.service` and set `SILO_URL` (default `http://127.0.0.1:8090`) in both services.

1. In Silo open admin → Plugins → Manual install and use one of:
   - **Install from URL**: `https://github.com/monteship/silo-follow/releases/latest/download/follow.zip`
   - **Upload plugin**: the same file, downloaded from the [latest release](https://github.com/monteship/silo-follow/releases/latest)
2. Install the helper: on the machine with Silo, as root, in a copy of this repository:

   ```sh
   install -m 755 helper/silo-follow /usr/local/bin/
   install -m 644 helper/*.service helper/*.timer /etc/systemd/system/
   install -d -m 700 /etc/silo-follow
   (umask 077; openssl rand -hex 32 > /etc/silo-follow/key)
   systemctl daemon-reload
   systemctl enable --now silo-follow.timer silo-follow-bot.service
   ```
3. Open Follow in Silo and fill in the Toloka login and the [Telegram bot](#telegram), if you want them.

   ![Settings: Toloka login and Telegram bot](docs/settings.png)

The key lets the plugin recognise its helper, and encrypts the saved login and token in Silo's database. Without the key
they have to be entered again.

## Update

Install the new zip the same way; Silo asks whether to update. An update removes the plugin's copy of the key; the timer
puts it back within 5 minutes.

The helper is updated separately. It last changed in **1.4.0**: if yours is older, update the plugin first, then run in a
fresh copy of this repository, as root:

```sh
install -m 755 helper/silo-follow /usr/local/bin/
systemctl restart silo-follow-bot.service
```

## Release

Raise `version` in `follow/info.yaml` (and the version under [Update](#update) if the helper changed), run the tests, commit and push. Then push a tag with the same version:

```sh
git tag v1.4.1 && git push origin v1.4.1
```

GitHub builds `follow.zip` and publishes the release; the link above then gives the new version.

## Tests

```sh
sh test/run.sh                  # on the machine with Silo
sh test/run.sh ssh myserver     # from elsewhere
node test/names.js              # only how episode numbers are read from names
```

About a minute. They start their own Silos on ports 8101–8120 and leave the real one alone. They need internet access: two
small Creative Commons films are fetched as real torrents.

## Status

`GET /plugins/follow/api/health` (no sign-in, only counts and error texts) answers `{"status": "OK", …}` or `"Problem"`.

Tested with Silo.3. Silo and its plugin interface are young, so a Silo update can break Follow.

## License

[MIT](LICENSE)
