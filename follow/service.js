// Follow: when a tracker topic gets a new torrent (new episodes), swap it into the library.
//
// The sites are described in sites.json (see SITES.md); this file only knows three ways of reading one:
//   feed  an Atom/RSS feed with magnet links                                  read here
//   api   JSON listing the versions of a release; the best one is followed    read here
//   page  a web page with a .torrent link, perhaps behind a login             read by the helper
//
// Plugins have no timers and damage binary data, so silo-follow.timer on the same machine runs the helper
// (/usr/local/bin/silo-follow) every 5 min. It calls POST api/tick, then asks api/helper/work which pages to read
// and reports each topic's current torrent to api/helper/result.
//
// A swap takes several ticks: add the new torrent -> wait for its file list -> wait until the old one
// is idle (nobody is watching) -> copy the watched marks -> remove the old one. The old torrent is
// never removed before the new one has its file list.

var TELEGRAM = "https://api.telegram.org";
var FEED_EVERY = 30 * 60;      // seconds between checks of feeds and APIs
var MANUAL_EVERY = 60;         // the same for the "Check now" button
var IDLE_LIMIT = 12 * 3600;    // remove the old torrent after this even if it is still loaded
var GONE_AFTER = 10 * 60;      // stop following when the torrent has been missing from the library this long
var COMPLETE_AFTER = 14 * 86400; // a complete season is followed this long after its last change, for late fixes
var STALE_AFTER = 2 * 3600;    // health is "not OK" without a good check for this long
var SEARCH_LIMIT = 40;         // seconds to look for a topic in the section feeds (usually 10 at most)
var HELPER_STALE = 3 * 3600;   // the helper reads each page every hour

function now() { return Math.floor(Date.now() / 1000); }
function load(key, def) {
    var raw = ts.storage.get(key);
    if (!raw) return def;
    return JSON.parse(raw);    // damaged data must fail loudly, not turn into an empty list
}
function save(key, v) { ts.storage.set(key, JSON.stringify(v)); }
function msg(e) { return String((e && e.message) || e).substring(0, 200); }

// "run": what happened last (times, errors), shown on the page and by health
function setRun(values) {
    var run = load("run", {});
    for (var k in values) run[k] = values[k];
    save("run", run);
    return run;
}

function isHash(s) { return /^[0-9a-f]{40}$/.test(s); }
function isMagnetOf(link, hash) { return isHash(hash) && link.toLowerCase().indexOf("magnet:?xt=urn:btih:" + hash) === 0; }
function isImage(url) { return /^https?:\/\/[^\s"'<>]+$/.test(url); }

// ---- sites ----

var SITES = loadSites();                                                            // by id
var SITE_LIST = Object.keys(SITES).map(function(id) { return SITES[id]; });          // in the order of sites.json

function at(o, path) {         // at(o, "a.b") -> o.a.b, undefined if there is no a
    return path.split(".").reduce(function(v, k) { return v === undefined || v === null ? undefined : v[k]; }, o);
}
function text(o, path) {       // the same as text, "" if there is nothing
    var v = path && at(o, path);
    return v === undefined || v === null ? "" : String(v);
}
function fill(template, values) { return template.replace(/\{(\w+)\}/g, function(_, k) { return values[k]; }); }
function find(pattern, text) {
    var m = pattern && new RegExp(pattern, "i").exec(text);
    return m ? m[1] : "";
}

// A mistake in sites.json must stop the plugin at the start, with a clear message
function loadSites() {
    var all = JSON.parse(ts.vfs.read("sites.json"));
    var need = {
        feed: ["entry.split", "entry.id", "entry.magnet"], page: ["find.torrent"],
        api: ["fields.id", "fields.title", "fields.versions", "version.hash", "version.magnet"]
    };
    for (var id in all) {
        var site = all[id], keys = need[site.read];
        if (!/^[a-z0-9]+$/.test(id)) throw new Error("sites.json: bad id " + id);
        if (!keys) throw new Error("sites.json, " + id + ": read must be feed, page or api");
        keys = ["name", "hosts", "link", "example", "page", "url"].concat(keys,
            site.login ? ["login.url", "login.user", "login.password", "login.check", "login.guest"] : []);
        for (var i = 0; i < keys.length; i++) if (!at(site, keys[i])) throw new Error("sites.json, " + id + ": " + keys[i] + " is missing");
        new RegExp(site.hosts + site.link);
        site.id = id;
    }
    return all;
}

function siteOf(sub) {
    var site = SITES[sub.tracker];
    if (!site) throw new Error("This site is no longer supported");
    return site;
}
function reads(sub, how) { var s = SITES[sub.tracker]; return !!s && s.read === how; }
function loginSites() { return SITE_LIST.filter(function(s) { return s.login; }); }

// ---- library ----

function files(st) {
    var out = [], l = st.FileStats || [];
    for (var i = 0; i < l.length; i++) out.push({ id: Number(l[i].Id), path: String(l[i].Path) });
    return out;
}

function inLibrary(userID, hash) {
    var l = ts.torrent.list(userID) || [];
    for (var i = 0; i < l.length; i++) if (String(l[i].Hash).toLowerCase() === hash) return true;
    return false;
}

// Torrents renamed by the user keep their title; an automatic title follows the new torrent's name.
function customTitle(st) {
    var t = String(st.Title || ""), n = String(st.Name || "");
    return (t === n || t.toLowerCase() === String(st.Hash).toLowerCase()) ? "" : t;
}

// Path without the top folder: uploaders rename it ("S01E01-05" -> "S01E01-06")
function inner(path) {
    var i = path.indexOf("/");
    return (i < 0 ? path : path.substring(i + 1)).toLowerCase();
}

function isVideo(path) { return /\.(mkv|mp4|avi|ts|m2ts|m4v|mov|webm)$/i.test(path); }

// "Show.S02E05.mkv", "2x05", "Show - 05 [1080p].mkv", "05. Name.mkv" -> { season, first, last }; season 0: not in the name.
// null when the name does not say
function episodeOf(path) {
    var name = path.substring(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
    var m = /(?:^|[^a-z0-9])s(\d{1,2})[ ._-]*e(\d{1,4})(?:-?e(\d{1,4})|-(\d{1,3})(?![\dpi]))?/i.exec(name) || /(?:^|[^a-z0-9])(\d{1,2})x(\d{2,3})(?!\d)/i.exec(name);
    if (!m) {
        m = /(?:^|[^a-z])(?:episode|ep|e)[ ._-]*(\d{1,4})(?!\d)/i.exec(name) || /(?:серия|серія)[ ._-]*(\d{1,4})/i.exec(name)
            || / - (\d{1,4})(?:v\d)?(?=$|[ ._]*[\[(]|[ ._]+-|\.)/.exec(name) || /^\[?(\d{1,3})(?=$|[\]. _-])/.exec(name) || /\[(\d{1,3})(?:v\d)?\]/.exec(name);
        if (m) m = [m[0], 0, m[1]];
    }
    if (!m) return null;
    var first = Number(m[2]), last = Number(m[3] || m[4] || first);
    return { season: Number(m[1]), first: first, last: last > first && last - first < 10 ? last : first };
}

// Which file of the new torrent is the same as one of the old: { "#old id": new id }.
// Same path, or for videos the same episode when the uploader renamed them; anything ambiguous is left out.
function sameFiles(oldFiles, newFiles) {
    var byPath = {}, taken = {}, out = {};
    newFiles.forEach(function(f) { byPath["#" + inner(f.path)] = f.id; });
    oldFiles.forEach(function(f) {
        var id = byPath["#" + inner(f.path)];
        if (id !== undefined) { out["#" + f.id] = id; taken["#" + id] = true; }
    });
    var videos = function(l, free) {
        return l.filter(function(f) { return isVideo(f.path) && free(f); }).map(function(f) { return { id: f.id, e: episodeOf(f.path) }; })
            .filter(function(v) { return v.e; });
    };
    var olds = videos(oldFiles, function(f) { return !("#" + f.id in out); });
    var news = videos(newFiles, function(f) { return !taken["#" + f.id]; });
    var like = function(v, l) {
        return l.filter(function(w) {
            return w.e.first === v.e.first && w.e.last === v.e.last && (w.e.season === v.e.season || !w.e.season || !v.e.season);
        });
    };
    olds.forEach(function(v) {
        var l = like(v, news);
        if (l.length === 1 && like(l[0], olds).length === 1) out["#" + v.id] = l[0].id;
    });
    return out;
}

// Ids in the new torrent of the files that were watched in the old one
function mapViewed(oldFiles, viewed, newFiles) {
    var same = sameFiles(oldFiles, newFiles);
    return viewed.map(function(id) { return same["#" + Number(id)]; }).filter(function(id) { return id !== undefined; });
}

// ---- how many episodes ----

// Different episodes in the torrent; of several seasons only the last one counts. 0 when the names don't say
function countEpisodes(l) {
    var seen = {}, n = 0, all = l.filter(function(f) { return isVideo(f.path); }).map(function(f) { return episodeOf(f.path); }).filter(Boolean);
    var season = Math.max.apply(null, [0].concat(all.map(function(e) { return e.season; })));
    all.forEach(function(e) {
        if (e.season !== season) return;
        for (var i = e.first; i <= e.last; i++) if (i && !seen["#" + i]) { seen["#" + i] = true; n++; }
    });
    return n;
}

// "Серии: 1-9 из 10", "[9 из 12]", "Серии: 1-4 (10)" -> { have: 9, total: 10 }; null for "1-8 из ?" and the like
function episodesInTitle(title) {
    var m = /(?:^|\D)(\d{1,4})\s+(?:из|із|з|of)\s+(\d{1,4})(?![\d+?])/i.exec(title)
        || /Сер[иі][яиії][^\d(]{0,3}(?:\d+\s*[-–]\s*)?(\d{1,4})\s*\((\d{1,4})\)/i.exec(title);
    return m && Number(m[2]) >= Number(m[1]) && Number(m[1]) ? { have: Number(m[1]), total: Number(m[2]) } : null;
}

// -> { have, total, known }; 0 = not known. known: the site says it, so the user isn't asked and can't change it
function progress(sub) {
    var s = sub.site_total ? { have: sub.site_have, total: sub.site_total } : episodesInTitle(sub.title || "");
    return s ? { have: s.have, total: s.total, known: true } : { have: sub.have || 0, total: sub.total || 0, known: false };
}

function setTotal(sub, total) {
    if (!/^\d{1,4}$/.test(String(total))) throw new Error("Enter the number of episodes");
    var p = progress(sub), n = Number(total);
    if (p.known) throw new Error("The site says " + p.total + " episodes");
    if (n && n < p.have) throw new Error("There are already " + p.have + " episodes");
    sub.total = n;             // 0 = not known
}

// ---- settings (owner only) and Telegram ----
//
// Saved encrypted with the helper's key, so a copy of Silo's database alone does not reveal them.
// { <site>_user, <site>_pass, tg_token, tg_chat, tg_topic, tg_listen }

function helperKey() {
    var key = ts.vfs.exists("helper.key") ? String(ts.vfs.read("helper.key")).trim() : "";
    return key.length < 32 ? "" : key;
}

function loadSettings() {
    var raw = ts.storage.get("settings");
    return raw ? JSON.parse(ts.crypto.aesGcmDecrypt(helperKey(), raw)) : {};
}

function saveSettings(s) {
    if (!helperKey()) throw new Error("The helper (silo-follow.timer) has not run yet");
    ts.storage.set("settings", ts.crypto.aesGcmEncrypt(helperKey(), JSON.stringify(s)));
}

function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// -> { error: "" or what went wrong, id: of the message }. Never pass on the raw error of ts.http: it contains the
// address with the token. buttons (optional): [[{ text, callback_data }]]
function telegram(s, text, buttons) {
    var body = { chat_id: s.tg_chat, text: text, parse_mode: "HTML", link_preview_options: { is_disabled: true } };
    if (s.tg_topic) body.message_thread_id = Number(s.tg_topic);
    if (buttons) body.reply_markup = { inline_keyboard: buttons };
    var r;
    try { r = ts.http.post(TELEGRAM + "/bot" + s.tg_token + "/sendMessage", body, { headers: { "Content-Type": "application/json" } }); }
    catch (e) { return { error: "Telegram: no answer" }; }
    if (r.ok) return { error: "", id: Number(at(r.json(), "result.message_id")) || 0 };
    var why = "";
    try { why = String(r.json().description || ""); } catch (e) {}
    return { error: "Telegram: " + (why || "HTTP " + r.status).substring(0, 150) };
}

// Messages wait here until Telegram takes them (10 tries, one per tick)
function queue(text, buttons, ask) {
    var box = load("outbox", []);
    box.push({ text: text, buttons: buttons, ask: ask, tries: 0 });
    save("outbox", box.slice(-20));
}

function sendQueue() {
    var box = load("outbox", []);
    if (!box.length) return;
    var s = loadSettings(), left = [], error = "";
    if (s.tg_token && s.tg_chat) {
        for (var i = 0; i < box.length; i++) {
            if (!error) {                                // after one failure leave the rest for the next tick
                var r = telegram(s, box[i].text, box[i].buttons);
                if (!r.error) { if (box[i].ask) asked(box[i].ask, r.id); continue; }
                error = r.error;
            }
            if (++box[i].tries < 10) left.push(box[i]);
        }
    }
    save("outbox", left);
    setRun({ telegram_error: error });
}

// Remember which message asks, so a reply to it finds the series
function asked(ask, message) {
    var subs = load("subs", []);
    subs.forEach(function(s) { if (s.ask === ask) s.ask_message = message; });
    save("subs", subs);
}

// The question of how many episodes there will be: once per series, only when nobody knows and someone hears the answer
function askTotal(sub) {
    var run = load("run", {}), p = progress(sub);
    if (sub.ask || p.total || !run.listen_asks || run.listen_error || !loadSettings().tg_listen) return null;
    sub.ask = (run.asks || 0) + 1;
    setRun({ asks: sub.ask });
    var numbers = [8, 10, 12, 24, 16, 20, 26, 50, 100].filter(function(n) { return n >= p.have; }).slice(0, 4);
    var button = function(label, n) { return { text: label, callback_data: "total:" + sub.ask + ":" + n }; };
    return [numbers.sort(function(a, b) { return a - b; }).map(function(n) { return button(String(n), n); }), [button("Don't know", 0)]];
}

function shortTitle(sub) { return escapeHtml(sub.title.length > 150 ? sub.title.substring(0, 150) + "…" : sub.title); }

// "📺 Series updated / title / new files"
function announce(sub, oldFiles, newFiles, headline) {
    var same = sameFiles(oldFiles, newFiles), had = {}, fresh = [];
    for (var k in same) had["#" + same[k]] = true;
    newFiles.forEach(function(f) {
        if (isVideo(f.path) && !had["#" + f.id]) fresh.push(f.path.substring(f.path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""));
    });
    var text = "📺 <b>" + (headline || "Series updated") + "</b>\n" + shortTitle(sub);
    if (fresh.length) {
        fresh.sort();
        text += "\n" + (fresh.length > 3 ? fresh.length + (headline ? " files, last: " : " new files, last: ") + escapeHtml(fresh[fresh.length - 1])
            : (headline ? "" : "New: ") + escapeHtml(fresh.join(", ")));
    }
    var buttons = headline ? null : askTotal(sub);      // at the first update, not when it is added
    if (buttons) text += "\n\nHow many episodes will there be? Tap, or reply with the number.";
    queue(text, buttons, buttons ? sub.ask : 0);
}

// ---- feed ----

function unescapeXml(s) {
    return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
        .replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, "&");
}

// -> { topicID: { hash, magnet, title, section } }
function parseFeed(site, xml) {
    if (!/<(feed|rss)[\s>]/.test(xml)) throw new Error(site.name + " feed: unexpected answer");
    var out = {}, parts = xml.split(site.entry.split);
    for (var i = 1; i < parts.length; i++) {
        var topic = find(site.entry.id, parts[i]), link = unescapeXml(find(site.entry.magnet, parts[i]));
        var hash = find("btih:([0-9a-f]{40})", link).toLowerCase();
        if (!topic || !hash || out[topic]) continue;
        out[topic] = { hash: hash, magnet: link, title: unescapeXml(find(site.entry.title, parts[i])), section: find(site.entry.section, parts[i]) };
    }
    return out;
}

function fetchFeed(site, section) {
    var r = ts.http.get(fill(site.url, { section: section }));
    if (!r.ok) throw new Error(site.name + " feed" + (section ? " " + section : "") + ": HTTP " + r.status);
    return parseFeed(site, r.body);
}

// The feeds a topic can be in, the most complete one first
function sectionsOf(site, section) {
    if (!site.section) return [""];
    return section && section !== site.section.all ? [section, site.section.all] : [site.section.all];
}

// The feed with all sections covers hours, a section's own feed weeks. -> the feed that has the topic, or null
function searchFeeds(site, topic, searched) {
    var list = ((site.section || {}).search || []).map(String), until = now() + SEARCH_LIMIT, failed = 0;
    for (var i = 0; i < list.length && failed < 3 && now() < until; i++) {
        if (searched.indexOf(list[i]) >= 0) continue;
        try {
            var feed = fetchFeed(site, list[i]);
            if (!feed[topic]) continue;
            feed[topic].section = feed[topic].section || list[i];      // remembered with the series
            return feed;
        } catch (e) { failed++; }
    }
    if (failed || i < list.length) throw new Error(site.name + " is slow to answer. Try again in a few minutes");
    return null;
}

// ---- API with versions ----

// -> { id, title, poster, versions: [{ hash, magnet, quality, codec, made, first, last, bitrate, name }] }
function fetchRelease(site, id) {
    var r = ts.http.get(fill(site.url, { id: id }));
    if (r.status === 404) throw new Error("This release is not on " + site.name);
    if (!r.ok) throw { offline: true, message: site.name + ": HTTP " + r.status };
    var d = r.json(), f = site.fields;
    if (!text(d, f.id)) throw new Error("This is not the page of one release");     // .../releases/latest and the like
    var poster = text(d, f.poster), l = at(d, f.versions) || [], out = [];
    for (var i = 0; i < l.length; i++) {
        var get = function(k) { return text(l[i], site.version[k]); };
        var hash = get("hash").toLowerCase(), link = get("magnet"), episodes = get("episodes"), quality = get("quality"), codec = get("codec");
        if (!isMagnetOf(link, hash)) continue;
        var range = /^(\d+)(?:\s*-\s*(\d+))?/.exec(episodes) || [], first = Number(range[1] || 0), last = Number(range[2] || first);
        out.push({
            hash: hash, magnet: link, quality: quality, codec: codec, made: get("made"), first: first, last: last,
            bitrate: (Number(get("size")) || 0) / Math.max(1, last - first + 1),      // size per episode
            name: [quality, codec].filter(Boolean).join(" ") + (episodes ? ", " + episodes : "")
        });
    }
    if (/^\/[^\/\s"'<>][^\s"'<>]*$/.test(poster)) poster = /^https?:\/\/[^\/]+/.exec(site.url)[0] + poster;
    return {
        id: text(d, f.id), title: f.title.map(function(p) { return text(d, p); }).filter(Boolean).join(" / "),
        poster: isImage(poster) ? poster : "", total: Number(f.total && text(d, f.total)) || 0, versions: out
    };
}

function lines(t) { return (/^4k$/i.test(t.quality) ? 2160 : 0) || parseInt(t.quality, 10) || 0; }

// Highest resolution, then highest bitrate
function best(l) {
    return l.slice().sort(function(a, b) { return lines(b) - lines(a) || b.bitrate - a.bitrate; })[0];
}

// A long series comes in parts (1-189, 190-229 ...): new episodes go into the last one
function firstChoice(release) {
    var l = release.versions, part = Math.max.apply(null, l.map(function(t) { return t.first; }));
    return best(l.filter(function(t) { return t.first === part; }));
}

// What to have now. Stays with the version it has (an update changes a torrent's id and hash, not its creation date) and
// leaves it only for a clearly better one, or when it is gone. Never for one with fewer episodes or another part.
function nextChoice(site, release, v) {
    var l = release.versions.filter(function(t) { return t.first === v.first && t.last >= v.last; });
    var mine = l.filter(function(t) { return t.quality === v.quality && t.codec === v.codec && t.made === v.made; })[0]
        || l.filter(function(t) { return t.quality === v.quality && t.codec === v.codec; })[0];
    var top = v.keep ? null : best(l);
    if (mine && !(top && (lines(top) > lines(mine) || lines(top) === lines(mine) && top.bitrate > 1.5 * mine.bitrate))) return mine;
    if (!top) throw new Error(site.name + " no longer has this version (" + v.quality + " " + v.codec + ")");
    return top;
}

function remember(t, keep) {
    return { quality: t.quality, codec: t.codec, made: t.made, first: t.first, last: t.last, keep: !!keep };
}

function releaseEntry(release, t) {
    return { hash: t.hash, magnet: t.magnet, title: release.title + " (" + t.name + ")", poster: release.poster, total: t.last ? release.total : 0, have: t.last };
}

function stepRelease(sub) {
    var site = siteOf(sub), release = fetchRelease(site, sub.topic), t = nextChoice(site, release, sub.version);
    step(sub, releaseEntry(release, t));
    sub.version = remember(t, sub.version.keep);
}

// ---- posters for sites without any (TVmaze: open, no account; series only) ----

// "Имя / Name / Сезон: 2 / Серии: 1-9 из 10 (...) [2026, ...]" -> { names, season, year }, null if it is not a series
function parseTitle(title) {
    if (!/Сезон|Сери[ия]|Season|\[TV|\d+ из /i.test(title)) return null;
    var head = title.replace(/\((?:ТВ|TV)[^)]*\)/gi, "").split(/[(\[]|Сезоны?\s*:?\s*\d/)[0];
    var names = head.split(/\s\/\s/).map(function(n) {
        return n.replace(/\s+(?:Season \d+|\d+(?:st|nd|rd|th) Season|ТВ-?\d+)\s*$/i, "").replace(/[\s\/]+$/, "").trim();
    }).filter(Boolean);
    var cyrillic = function(n) { return /[а-яё]/i.test(n) ? 1 : 0; };
    names.sort(function(a, b) { return cyrillic(a) - cyrillic(b); });      // the original name is found more often
    return {
        names: names,
        season: Number(find("(?:Сезоны?|Season)[:\\s]*(\\d+)", title)),
        year: Number(find("[\\[(,]\\s*((?:19|20)\\d\\d)(?!\\d)", title))
    };
}

function plain(s) { return String(s).toLowerCase().replace(/ё/g, "е").replace(/&/g, "and").replace(/[^a-zа-я0-9]+/g, ""); }

// Same name, and a first year that fits: a wrong poster is worse than none
function pickShow(shows, t) {
    var names = t.names.map(plain), start = t.year - Math.max(t.season, 1) + 1;
    var first = function(s) { return Number(text(s, "premiered").substring(0, 4)); };
    var off = function(s) { return Math.abs(first(s) - start); };
    return shows.filter(function(s) {
        if (!s || !plain(s.name) || names.indexOf(plain(s.name)) < 0 || !isImage(text(s, "image.original"))) return false;
        if (!t.year || !first(s)) return !t.year;
        return t.season === 1 ? off(s) <= 1 : first(s) <= t.year;
    }).sort(function(a, b) { return off(a) - off(b); })[0];
}

// -> address of a poster, or "" when nothing fits. Throws when the search does not answer.
function searchPoster(site, title) {
    var t = parseTitle(title);
    for (var i = 0; t && i < t.names.length && i < 3; i++) {
        var r = ts.http.get(fill(site.posters, { name: encodeURIComponent(t.names[i]) }));
        if (!r.ok) throw new Error("posters: HTTP " + r.status);
        var show = pickShow((r.json() || []).map(function(x) { return x.show; }), t);
        if (show) return show.image.original;
    }
    return "";
}

// Looked for once per version, so a new series gets another chance with its next episode
function findPoster(sub, entry) {
    var site = SITES[sub.tracker];
    if (!site.posters || entry.poster || sub.poster || sub.poster_for === entry.hash) return;
    if (sub.hash && String(ts.torrent.get(sub.hash, sub.user_id).Poster || "")) { sub.poster = true; return; }
    try {
        entry.poster = searchPoster(site, entry.title);
        sub.poster_for = entry.hash;
    } catch (e) { console.log("[Follow] " + msg(e)); }      // next check
}

// ---- the work ----

function startSwap(sub, entry) {
    var old = ts.torrent.get(sub.hash, sub.user_id);
    if (sub.pending) dropPending(sub);
    var had = inLibrary(sub.user_id, entry.hash);
    // Saved by the caller right after, so a restart in between only repeats the (harmless) add
    ts.torrent.add(entry.magnet, {
        user_id: sub.user_id, title: customTitle(old),
        poster: String(old.Poster || "") || entry.poster || "", category: String(old.Category || "")
    });
    sub.first = "";
    sub.pending = { hash: entry.hash, magnet: entry.magnet, had: had, state: "files" };
    console.log("[Follow] topic " + sub.topic + ": new torrent " + entry.hash);
}

// Some sites have a poster: give it to a torrent without one, once (so a removed poster stays removed)
function addPoster(sub, entry) {
    if (!entry.poster || sub.poster) return;
    if (!String(ts.torrent.get(sub.hash, sub.user_id).Poster || ""))
        ts.torrent.add(sub.hash, { user_id: sub.user_id, poster: entry.poster });
    sub.poster = true;
}

// Followed by link only: put the topic's torrent into the library
function addFirst(sub, entry) {
    ts.torrent.add(entry.magnet, { user_id: sub.user_id, category: "tv", poster: entry.poster || "" });
    sub.poster = !!entry.poster;
    sub.hash = entry.hash;
    sub.first = entry.magnet;   // until it has its file list
    console.log("[Follow] topic " + sub.topic + ": added " + entry.hash);
}

function continueFirst(sub) {
    var l = files(ts.torrent.get(sub.hash, sub.user_id));
    if (l.length) {
        sub.first = "";
        sub.have = countEpisodes(l);
        var p = progress(sub);
        sub.told = !!sub.tell && p.total > 0 && p.have >= p.total;      // one message is enough
        if (sub.tell) announce(sub, [], l, sub.told ? "Added to Silo, season complete" : "Added to Silo");
        sub.tell = false;
    } else ts.torrent.add(sub.first, { user_id: sub.user_id });   // makes Silo ask for the file list again
}

// A newer update arrived before the previous one was finished
function dropPending(sub) {
    if (!sub.pending.had && sub.pending.hash !== sub.hash) ts.torrent.remove(sub.pending.hash, sub.user_id);
    sub.pending = null;
}

function continueSwap(sub) {
    var p = sub.pending;
    var fresh = ts.torrent.get(p.hash, sub.user_id);
    var newFiles = files(fresh);
    if (!newFiles.length) {
        // Silo gives up on the file list after 60 s; adding again makes it retry
        ts.torrent.add(p.magnet, { user_id: sub.user_id });
        return;
    }
    var old = ts.torrent.get(sub.hash, sub.user_id);
    if (!p.ready) {            // from now on it can be watched
        p.ready = now();
        sub.have = countEpisodes(newFiles);
        announce(sub, files(old), newFiles);
    }
    if (String(old.StatString) !== "Torrent in db" && now() - p.ready < IDLE_LIMIT) {
        p.state = "idle";
        return;
    }
    var ids = mapViewed(files(old), old.ViewedFiles || [], newFiles);
    for (var i = 0; i < ids.length; i++) ts.torrent.setViewed(p.hash, ids[i], true, sub.user_id);

    var prev = sub.hash;
    sub.hash = p.hash;
    sub.pending = null;
    sub.updated = now();
    sub.cleanup = prev;
    console.log("[Follow] topic " + sub.topic + ": now " + sub.hash + ", " + ids.length + " watched marks kept");
}

// Removed from Silo by the user: no longer followed. Not at the first look, so adding it again keeps it followed.
// Removed while its new version is already there: that one is followed instead. Torrents are never touched here.
function dropGone() {
    var subs = load("subs", []), changed = false;
    var kept = subs.filter(function(sub) {
        if (!sub.hash) return true;
        if (inLibrary(sub.user_id, sub.hash)) {
            if (sub.gone) { sub.gone = 0; changed = true; }
            return true;
        }
        changed = true;
        var p = sub.pending;
        if (p && inLibrary(sub.user_id, p.hash)) {
            sub.hash = p.hash;
            sub.first = p.ready ? "" : p.magnet;
            sub.pending = null;
            sub.updated = now();
            sub.gone = 0;
            delete sub.have;
            return true;
        }
        sub.error = "";
        if (!sub.gone) sub.gone = now();
        if (now() - sub.gone < GONE_AFTER) return true;
        console.log("[Follow] topic " + sub.topic + ": torrent removed from Silo, no longer followed");
        return false;
    });
    if (changed) save("subs", kept);
}

// A season with all its episodes: after an update follow it a while longer (uploaders fix things), then stop and say so.
// One that was complete from the start is not followed any further.
function dropComplete() {
    var subs = load("subs", []), changed = false;
    var kept = subs.filter(function(sub) {
        if (!sub.hash || sub.pending || sub.first || sub.gone) return true;
        var p = progress(sub);
        if (!p.known && sub.have === undefined) {       // followed before 1.4.0, or picked from the library
            try { sub.have = countEpisodes(files(ts.torrent.get(sub.hash, sub.user_id))); } catch (e) { return true; }
            changed = true;
            p = progress(sub);
        }
        if (!p.total || p.have < p.total) {
            if (sub.complete) { sub.complete = 0; changed = true; }
            return true;
        }
        if (!sub.complete) { sub.complete = now(); changed = true; }
        if (sub.updated && now() - Math.max(sub.complete, sub.updated) < COMPLETE_AFTER) return true;
        console.log("[Follow] topic " + sub.topic + ": complete, no longer followed");
        if (!sub.told) queue("✅ <b>Season complete</b>\n" + shortTitle(sub) + "\nAll " + p.total + " episodes are in Silo, no longer followed");
        changed = true;
        return false;
    });
    if (changed) save("subs", kept);
}

// entry: what the site has now, { hash, magnet, title, section, poster, total, have }, or nothing if the topic was not seen
function step(sub, entry) {
    if (!entry || (sub.hash && !inLibrary(sub.user_id, sub.hash))) return;      // gone: see dropGone
    if (entry.title) sub.title = entry.title;
    if (entry.section) sub.section = entry.section;
    sub.site_total = entry.total || 0;
    sub.site_have = entry.have || 0;
    findPoster(sub, entry);
    if (!sub.hash) addFirst(sub, entry);
    else if (entry.hash !== sub.hash && !(sub.pending && sub.pending.hash === entry.hash)) startSwap(sub, entry);
    else addPoster(sub, entry);
}

// each: run fn for every followed topic, keep its error on the topic, save after each one.
// fn returns false when it did nothing, then an earlier error stays visible
function each(fn) {
    var subs = load("subs", []);
    for (var i = 0; i < subs.length; i++) {
        try { if (fn(subs[i]) !== false) subs[i].error = ""; } catch (e) { subs[i].error = msg(e); }
        save("subs", subs);
        if (subs[i].cleanup) { // only after the new state is saved
            try {
                if (inLibrary(subs[i].user_id, subs[i].cleanup)) ts.torrent.remove(subs[i].cleanup, subs[i].user_id);
                subs[i].cleanup = ""; save("subs", subs);
            } catch (e) { subs[i].error = msg(e); save("subs", subs); }
        }
    }
}

function checkSites() {
    var cache = {}, errors = [];
    setRun({ tried: now() });  // before the requests, so failures are not retried in a tight loop
    load("subs", []).filter(function(s) { return reads(s, "feed"); }).forEach(function(sub) {
        var site = siteOf(sub);
        sectionsOf(site, sub.section).forEach(function(s) {
            var key = site.id + "/" + s;
            if (key in cache) return;
            cache[key] = null;
            try { cache[key] = fetchFeed(site, s); } catch (e) { errors.push(msg(e)); }
        });
    });
    each(function(sub) {
        var site = siteOf(sub);
        if (site.read !== "feed") return false;
        step(sub, sectionsOf(site, sub.section).map(function(s) { return (cache[site.id + "/" + s] || {})[sub.topic]; }).filter(Boolean)[0]);
    });
    each(function(sub) {
        if (!reads(sub, "api")) return false;
        try { stepRelease(sub); } catch (e) {
            // the site being away is nobody's fault: shown at the top, a problem only when it lasts
            if (!e.offline && !/timeout|deadline|dial|connection|lookup|EOF/i.test(msg(e))) throw e;
            var away = e.offline ? msg(e) : siteOf(sub).name + ": no answer";
            if (errors.indexOf(away) < 0) errors.push(away);
            return false;
        }
    });
    setRun(errors.length ? { error: errors.join("; ") } : { error: "", ok: now() });
}

function tick(minAge) {
    var run = setRun({ tick: now() });
    dropGone();
    each(function(sub) {
        if ((!sub.pending && !sub.first) || !inLibrary(sub.user_id, sub.hash)) return false;
        if (sub.pending) continueSwap(sub); else continueFirst(sub);
    });
    try { sendQueue(); } catch (e) { console.log("[Follow] Telegram: " + msg(e)); }
    var due = now() - (run.tried || 0) >= minAge;
    if (due) checkSites();
    dropComplete();            // its message goes out with the next tick
    return due;
}

// ---- pages, read by the helper only ----

function fromHelper(fn) {
    return function(req, res) {
        var key = helperKey();
        if (!key || !ts.crypto.constantTimeCompare(String(req.headers["x-follow-key"] || ""), key))
            return res.status(403).json({ error: "helper only" });
        try { return fn(req.body || {}, res); } catch (e) { return res.status(400).json({ error: msg(e) }); }
    };
}

ts.web.get("/api/helper/work", fromHelper(function(b, res) {
    var subs = load("subs", []), run = load("run", {}), s = loadSettings();
    res.json({ sites: SITE_LIST.filter(function(site) { return site.read === "page"; }).map(function(site) {
        var topics = [];
        subs.forEach(function(sub) { if (sub.tracker === site.id && topics.indexOf(sub.topic) < 0) topics.push(sub.topic); });
        return {
            site: site, topics: topics, force: !!run[site.id + "_force"], verify: !!(site.login && run[site.id + "_verify"]),
            username: s[site.id + "_user"] || "", password: s[site.id + "_pass"] || ""
        };
    }) });
}));

// Which site the helper reports on
function reported(b) {
    var site = SITES[String(b.site)];
    if (!site || site.read !== "page") throw new Error("unknown site");
    return site.id;
}

ts.web.post("/api/helper/result", fromHelper(function(b, res) {
    var id = reported(b), poster = text(b, "poster");
    var entry = { hash: text(b, "hash").toLowerCase(), magnet: text(b, "magnet"), title: text(b, "title"), poster: isImage(poster) ? poster : "" };
    if (!b.error && !isMagnetOf(entry.magnet, entry.hash)) throw new Error("bad magnet");
    each(function(sub) {
        if (sub.tracker !== id || sub.topic !== String(b.topic)) return false;
        if (b.error) throw new Error(String(b.error));
        step(sub, entry);
    });
    res.json({ status: "ok" });
}));

ts.web.post("/api/helper/done", fromHelper(function(b, res) {
    var id = reported(b), run = {};
    run[id + "_error"] = b.error ? msg(b.error) : "";
    run[id + "_force"] = run[id + "_verify"] = false;
    if (!b.error) run[id + "_ok"] = now();
    setRun(run);
    res.json({ status: "ok" });
}));

// Ask the helper to read these sites on its next run (within 5 min) instead of waiting for the hour
function wantPages(sites) {
    var run = {};
    sites.forEach(function(site) { if (site.read === "page") run[site.id + "_force"] = true; });
    setRun(run);
}

// ---- web ----

function signedIn(fn) {
    return function(req, res) {
        if (!req.user || req.user.is_banned) return res.status(401).json({ error: "Sign in to Silo first" });
        try { return fn(req, res); } catch (e) { return res.status(400).json({ error: msg(e) }); }
    };
}

ts.web.get("/api/list", signedIn(function(req, res) {
    var subs = load("subs", []), mine = [], torrents = [], followed = {}, i;
    for (i = 0; i < subs.length; i++) {
        if (subs[i].user_id !== req.user.id) continue;
        followed[subs[i].hash] = true;
        if (subs[i].pending) subs[i].pending.magnet = "";   // may hold the personal tracker key
        subs[i].first = !!subs[i].first;
        subs[i].episodes = progress(subs[i]);
        subs[i].until = subs[i].complete ? Math.max(subs[i].complete, subs[i].updated || 0) + COMPLETE_AFTER : 0;
        mine.push(subs[i]);
    }
    var l = ts.torrent.list(req.user.id) || [];
    for (i = 0; i < l.length; i++) {
        var h = String(l[i].Hash).toLowerCase();
        torrents.push({ hash: h, title: String(l[i].Title || h), followed: !!followed[h] });
    }
    var sites = SITE_LIST.map(function(s) {
        return { id: s.id, name: s.name, hosts: s.hosts, page: s.page, note: s.note || "", read: s.read, section: s.section ? s.section.example : "" };
    });
    res.json({ owner: req.user.rank >= 100, sites: sites, subs: mine, torrents: torrents, run: load("run", {}), now: now() });
}));

function ownerOnly(fn) {
    return signedIn(function(req, res) {
        if (req.user.rank < 100) return res.status(403).json({ error: "Only the Silo owner can change the settings" });
        return fn(req, res);
    });
}

// Passwords and tokens are never sent back, only whether they are set
ts.web.get("/api/settings", ownerOnly(function(req, res) {
    var s = loadSettings(), run = load("run", {});
    var out = {
        tg_token: !!s.tg_token, tg_chat: (s.tg_chat || "") + (s.tg_topic ? "/" + s.tg_topic : ""), tg_listen: !!s.tg_listen,
        listen_bot: run.listen_bot || "", listen_all: !!run.listen_all, listen_error: run.listen_error || "",
        telegram_error: run.telegram_error || "", logins: []
    };
    loginSites().forEach(function(site) {
        var k = site.id, user = s[k + "_user"] || "", error = run[k + "_error"] || "";
        out.logins.push({ id: k, name: site.name, note: site.login.note || "" });
        out[k + "_user"] = user;
        out[k + "_pass"] = !!s[k + "_pass"];
        out[k + "_state"] = !user ? "" : run[k + "_verify"] ? "checking" : error ? "error" : run[k + "_ok"] ? "ok" : "";
        out[k + "_error"] = error;
    });
    res.json(out);
}));

// An empty password or token keeps the saved one; an empty user name or chat ID removes the whole pair
ts.web.post("/api/settings", ownerOnly(function(req, res) {
    var b = req.body || {}, s = loadSettings(), field = function(k) { return text(b, k).trim(); };
    var token = field("tg_token"), place = field("tg_chat").split("/"), chat = place[0].trim(), topic = (place[1] || "").trim();
    var saved = {}, changed = [];
    loginSites().forEach(function(site) {
        var u = site.id + "_user", p = site.id + "_pass", user = field(u), pass = text(b, p);
        if (user && !pass && (!s[p] || user !== s[u])) throw new Error("Enter the " + site.name + " password too");
        if (pass && !user) throw new Error("Enter the " + site.name + " user name too");
        saved[u] = user;
        saved[p] = user ? pass || s[p] : "";
        if (user !== (s[u] || "") || pass) changed.push(site);
    });
    if (token && !/^\d+:[\w-]{30,}$/.test(token)) throw new Error("This is not a Telegram bot token (123456:ABC…)");
    if (token && !chat) throw new Error("Enter the chat ID too");
    if (place.length > 2 || (chat && !/^(-?\d+|@\w+)$/.test(chat)) || (place.length > 1 && !(chat && /^\d+$/.test(topic))))
        throw new Error("The chat ID looks like -1001234567890, or -1001234567890/15 with a topic");
    if (chat && !token && !s.tg_token) throw new Error("Enter the bot token too");
    if (b.tg_listen && !chat) throw new Error("Enter the bot token and chat ID to listen for links");

    saved.tg_token = chat ? token || s.tg_token : "";
    saved.tg_chat = chat;
    saved.tg_topic = chat ? topic : "";
    saved.tg_listen = !!b.tg_listen;
    saveSettings(saved);
    var run = { telegram_error: "", listen_error: "", listen_bot: "", listen_asks: false, listen_seen: now() };
    run.saved = (load("run", {}).saved || 0) + 1;      // the listener starts afresh
    changed.forEach(function(site) {
        run[site.id + "_error"] = "";
        run[site.id + "_verify"] = !!saved[site.id + "_user"];   // the helper tries the login on its next run
        run[site.id + "_force"] = true;
    });
    setRun(run);
    res.json({ status: "ok" });
}));

ts.web.post("/api/settings/test", ownerOnly(function(req, res) {
    var s = loadSettings();
    if (!s.tg_token || !s.tg_chat) throw new Error("Save the bot token and chat ID first");
    var error = telegram(s, "📺 <b>Follow works</b>\nSilo will write here when a series is updated.").error;
    setRun({ telegram_error: error });
    if (error) throw new Error(error);
    res.json({ status: "ok" });
}));

// ---- start following ----

// A topic on a feed site: its entry now, or null. Picked from the library (optional): this only looks for the section.
function findInFeeds(site, topic, section, optional) {
    var places = sectionsOf(site, section);
    try {
        for (var i = 0; i < places.length; i++) {
            var feed = fetchFeed(site, places[i]);
            if (feed[topic]) return feed[topic];
        }
        feed = searchFeeds(site, topic, places);
        if (feed) return feed[topic];
    } catch (e) { if (!optional) throw e; }
    if (optional) return null;
    throw new Error(site.name + " shows only recent updates, and this topic is not among them. "
        + "Add its torrent to Silo and pick it on the Follow page" + (site.section && !section ? ", or add the section link" : ""));
}

function readSection(site, link) {
    if (!link || !site.section) return "";
    var section = find(site.section.link, link) || find("^\\s*(\\d+)\\s*$", link);
    if (!section) throw new Error("The section must be a link like " + site.section.example);
    return section;
}

// link: any text with a topic link in it; hash: a torrent from the library, or ""; tell: send a message when it can be played
function follow(userID, link, sectionLink, hash, tell) {
    var site = SITE_LIST.filter(function(s) { return find(s.hosts + s.link, link); })[0];
    if (!site) throw new Error("Paste a topic link: " + SITE_LIST.map(function(s) { return s.example; }).join(", ").replace(/, ([^,]*)$/, " or $1"));
    var topic = find(site.hosts + site.link, link), section = readSection(site, sectionLink), release = null;
    if (hash && !(isHash(hash) && inLibrary(userID, hash))) throw new Error("Pick a torrent from your library");
    if (site.read === "api") {
        release = fetchRelease(site, topic.toLowerCase());
        topic = release.id;            // the name in the link may change, the number does not
    }

    var subs = load("subs", []);
    subs.forEach(function(s) {
        if (s.user_id === userID && ((s.topic === topic && s.tracker === site.id) || (hash && s.hash === hash)))
            throw new Error("This topic or torrent is already followed");
    });
    var sub = {
        tracker: site.id, topic: topic, section: section, user_id: userID, hash: hash, tell: !!tell,
        title: hash ? String(ts.torrent.get(hash, userID).Title || "") : "", added: now(), error: ""
    };
    if (release) {
        if (!release.versions.length) throw new Error("This release has no torrents yet");
        // a torrent picked from the library: that version is wanted, not the best one
        var picked = hash && release.versions.filter(function(t) { return t.hash === hash; })[0];
        var chosen = picked || firstChoice(release);
        sub.version = remember(chosen, !!picked);
        step(sub, releaseEntry(release, chosen));
    }
    if (site.read === "feed" && !(hash && section)) step(sub, findInFeeds(site, topic, section, !!hash));
    subs.push(sub);
    save("subs", subs);
    wantPages([site]);
}

ts.web.post("/api/add", signedIn(function(req, res) {
    var b = req.body || {};
    follow(req.user.id, text(b, "topic"), text(b, "section"), text(b, "hash").toLowerCase(), false);
    res.json({ status: "ok" });
}));

// ---- links from Telegram, called by the helper's listener (silo-follow-bot.service) only ----

ts.web.get("/api/telegram/bot", fromHelper(function(b, res) {
    var s = loadSettings(), run = load("run", {});
    if (now() - (run.listen_seen || 0) > 300) setRun({ listen_seen: now() });      // sign of life, shown by health
    res.json({
        hosts: SITE_LIST.map(function(site) { return site.hosts; }).join("|"), listen: !!(s.tg_listen && s.tg_token && s.tg_chat),
        token: s.tg_token || "", chat: s.tg_chat || "", topic: s.tg_topic || "", saved: run.saved || 0
    });
}));

ts.web.post("/api/telegram/bot", fromHelper(function(b, res) {
    setRun({ listen_bot: text(b, "bot").substring(0, 64), listen_all: !!b.all, listen_asks: !!b.asks, listen_error: b.error ? msg(b.error) : "" });
    res.json({ status: "ok" });
}));

// The answer to askTotal. ask: from a button, message: the id of the message replied to
ts.web.post("/api/telegram/answer", fromHelper(function(b, res) {
    var subs = load("subs", []), sub = subs.filter(function(s) {
        return s.ask && (b.ask ? s.ask === Number(b.ask) : s.ask_message && s.ask_message === Number(b.message));
    })[0];
    if (!sub) return res.status(404).json({ error: "This series is no longer followed" });
    setTotal(sub, b.total);
    save("subs", subs);
    res.json({ text: sub.total ? "Follow stops two weeks after episode " + sub.total : "Followed until you stop it" });
}));

// Followed in the owner's library; a Telegram message follows when the episodes can be played
ts.web.post("/api/link", fromHelper(function(b, res) {
    var message = text(b, "text"), section = SITE_LIST.some(function(s) { return s.section && find(s.section.link, message); });
    follow("owner", message, section ? message : "", "", true);
    res.json({ status: "ok" });
}));

// How many episodes there will be, from the page; 0 = not known
ts.web.post("/api/total", signedIn(function(req, res) {
    var b = req.body || {}, subs = load("subs", []), sub = subs.filter(function(s) {
        return s.user_id === req.user.id && s.topic === String(b.topic) && s.tracker === b.tracker;
    })[0];
    if (!sub) throw new Error("This series is no longer followed");
    setTotal(sub, text(b, "total").trim() || 0);
    save("subs", subs);
    res.json({ status: "ok" });
}));

// Stops following; the torrent itself stays in the library
ts.web.post("/api/remove", signedIn(function(req, res) {
    var b = req.body || {};
    save("subs", load("subs", []).filter(function(s) {
        return !(s.user_id === req.user.id && s.topic === String(b.topic) && s.tracker === b.tracker);
    }));
    res.json({ status: "ok" });
}));

ts.web.post("/api/check", signedIn(function(req, res) {
    wantPages(SITE_LIST);
    res.json({ checked: tick(MANUAL_EVERY) });
}));

// No sign-in for these two: tick limits itself (one feed check per 30 min), health has only counts
ts.web.post("/api/tick", function(req, res) {
    try { res.json({ checked: tick(FEED_EVERY) }); }
    catch (e) { console.log("[Follow] tick failed: " + msg(e)); res.status(500).json({ error: "tick failed" }); }
});

ts.web.get("/api/health", function(req, res) {
    var subs = load("subs", []), run = load("run", {}), failed = 0, pending = 0, updated = 0, since = {};
    for (var i = 0; i < subs.length; i++) {
        if (subs[i].error) failed++;
        if (reads(subs[i], "page")) since[subs[i].tracker] = Math.min(since[subs[i].tracker] || Infinity, subs[i].added);
        if (subs[i].pending) pending++;
        updated = Math.max(updated, subs[i].updated || 0);
    }
    var fresh = now() - (run.ok || 0) < STALE_AFTER;
    var errors = [run.error || ""];
    for (var id in since) {
        errors.push(run[id + "_error"] || "");
        // a topic followed just now gets the same time for its first check
        if (run[id + "_error"] || now() - Math.max(run[id + "_ok"] || 0, since[id]) > HELPER_STALE) fresh = false;
    }
    if (loadSettings().tg_listen) {
        var silent = now() - (run.listen_seen || 0) > 1800 ? "The Telegram listener (silo-follow-bot.service) is not running" : run.listen_error;
        if (silent) { errors.push(silent); fresh = false; }
    }
    if (run.telegram_error) { errors.push(run.telegram_error); fresh = false; }
    res.json({
        status: fresh && !failed ? "OK" : "Problem",
        followed: subs.length, failed: failed, pending: pending,
        last_check: run.ok || 0, last_update: updated, feed_error: errors.filter(Boolean).join("; ")
    });
});

ts.web.staticFile("/", "index.html");
ts.web.staticFile("/index.html", "index.html");
ts.web.staticDir("/js", "js");
ts.web.staticDir("/img", "img");

console.log("[Follow] Started");
