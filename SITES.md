# Adding a site to Follow

Everything about a site is one entry in `follow/sites.json`. The plugin, the helper, the Telegram bot and the Follow
page all work from it. To add a site: add an entry, raise `version` in `info.yaml`, run the tests, upload the zip.
The helper needs no change.

Patterns are regular expressions; the part in `( )` is what gets taken. Backslashes are doubled (JSON). They must work
in both JavaScript and Python: use `[\s\S]` for "anything, also line breaks", and no named groups.
Upper and lower case are the same, and the first match wins.

Everything not marked optional is required. When a required key is missing, the plugin does not start and the error in
Silo's log names it ("sites.json, mysite: find.torrent is missing").

| Key | Meaning |
|---|---|
| entry name | short id, `a-z0-9`. Saved with every followed series, so never rename it |
| `name` | shown to people |
| `hosts` | pattern of the site's addresses; the bot answers any link to them |
| `link` | what follows the host in a topic link; `( )` = the topic's id |
| `example` | link shown when someone pastes a wrong one |
| `page` | the topic's page, `{id}` is filled in |
| `note` | optional line in the (i) text of "Topic link" |
| `posters` | optional, for sites without pictures: TVmaze's search address, with `{name}` where the series name goes. A series gets its poster from there when name and year match |
| `read` | how the site is read: `feed`, `page` or `api` |
| `url` | what is read, with `{id}` (and `{section}` for a feed with sections) |

**Magnet links** must contain the 40-character hash (`btih:` + 0-9, a-f); the 32-character kind can't be read.

**Number of episodes**: Follow stops when a season is complete, so let the `title` pattern keep the part that says how many
there will be, like "1-9 из 10", "5 of 8" or "Серії 1-4 (10)". An `api` site can give it as `total` instead. Without either,
Follow asks in Telegram or on its page.

**`feed`**: an Atom/RSS feed with magnet links, read by the plugin every 30 min. Only topics that are in the feed can be added.
- `entry`: `split` (text that starts an entry) and the patterns `id`, `magnet`, optional `title`, `section`.
- `section`, optional: `link` (pattern of a section link), `example`, `all` (the feed with all sections), `search` (section
  numbers to look through, most likely first, when a topic is not in the `all` feed; about 0.15 s each, 40 s at most).

**`page`**: one web page per topic, read by the helper every hour.
- `find`: patterns `torrent` (a .torrent link or a magnet), optional `title`, `poster`.
- `login`, optional: `url`, `user` and `password` (names of the form fields), `fields` (the other ones), `check` (a page
  for members only), `guest` (text in the address where guests end up), `note` ((i) text). The name and password fields
  then appear in the settings by themselves.

**`api`**: JSON with one or more versions of a release, read by the plugin every 30 min. The best version is followed.
- `fields`: where to find `id`, `title` (a list, joined with " / "), `poster`, `versions` (the list), optional
  `total` (how many episodes there will be). `poster` is optional too.
- `version`: where in each of them `hash`, `magnet`, `quality`, `codec`, `made` (creation date, stays the same when a
  torrent is updated), `episodes` ("1-12"), `size` are. `a.b` = b inside a.
  Only `hash` and `magnet` are checked at the start, but the best version can't be chosen well without the others.
