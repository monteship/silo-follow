"""The tests, one function per part. Each part gets its own throw-away Silo, so they can run side by side."""

import json
import os
import subprocess
import sys
import time
import urllib.request

from fakes import NEW, OLD, TOKEN, ani, feed, mag, maze, page5, tg, tgbot, toloka, torrent, version
from silo import (
    HELPER,
    KEY,
    PASSWORD,
    TMP,
    P,
    S,
    add,
    call,
    follow,
    health,
    helper,
    helper_env,
    lib,
    ok,
    remove,
    sites,
    state,
    stop_following,
    subs,
    tick,
    until,
    use_key,
)


def made_up_sites(web, real):
    """Sites for the part "extra": described here only, without any code for them."""
    pagesite = {
        "name": "PageSite",
        "hosts": "pages\\.test",
        "link": "/x/(\\d+)\\.html",
        "example": "pages.test/x/….html",
        "page": "https://pages.test/x/{id}.html",
        "read": "page",
        "url": web + "/x/{id}.html",
        "find": {"torrent": "href='(magnet:[^']+)'", "title": "<h2>([\\s\\S]*?)</h2>"},
    }
    feedsite = {
        "name": "FeedSite",
        "hosts": "feeds\\.test",
        "link": "/(\\d+)",
        "example": "feeds.test/…",
        "page": "https://feeds.test/{id}",
        "read": "feed",
        "url": web + "/any.atom",
        "entry": real["rutracker"]["entry"],
    }
    return {"pagesite": pagesite, "feedsite": feedsite}


def creds(user="", password=""):
    return call(S, {"toloka_user": user, "toloka_pass": password, "tg_chat": "-100"})[0]


def settings():
    c, r = call(S, {"toloka_user": "u", "toloka_pass": "x"})
    ok("no settings before the helper ran", c == 400, (c, r))
    use_key()
    for what, body in {
        "chat without token": {"tg_chat": "1"},
        "token without chat": {"tg_token": TOKEN},
        "topic not a number": {"tg_token": TOKEN, "tg_chat": "-100/x"},
        "empty topic": {"tg_token": TOKEN, "tg_chat": "-100/"},
        "topic without chat": {"tg_token": TOKEN, "tg_chat": "/7"},
        "bad token": {"tg_token": "x", "tg_chat": "1"},
        "user without password": {"toloka_user": "u"},
    }.items():
        c, r = call(S, body)
        ok("refused: " + what, c == 400, (c, r))
    c, r = call(S, auth=False)
    ok("settings need sign-in", c == 401, (c, r))
    c, r = call(S, {"tg_token": "999:" + "b" * 35, "tg_chat": "-100/7"})
    c, r = call(S + "/test", {})
    ok("wrong token is explained, not shown", c == 400 and "Unauthorized" in r["error"] and "bbb" not in str(r), (c, r))
    call(S, {"tg_token": TOKEN, "tg_chat": "-100/7"})
    c, r = call(S + "/test", {})
    ok(
        "test message",
        c == 200 and len(tg) == 1 and tg[0]["chat_id"] == "-100" and tg[0]["message_thread_id"] == 7,
        (c, r, tg),
    )
    c, r = call(S)
    ok("token is never sent back", r["tg_token"] is True and TOKEN not in str(r), r)
    ok("chat/topic comes back as entered", r["tg_chat"] == "-100/7", r)
    tg.clear()
    c, r = call(S, {"toloka_user": "u", "toloka_pass": "right", "tg_chat": "-100"})
    helper()
    raw = open(TMP + "/data/t.db", "rb").read()
    ok("secrets are encrypted in the database", TOKEN.encode() not in raw and b"toloka_pass" not in raw)
    c, r = call(S, {"toloka_user": "u", "tg_chat": "-100"})
    c, r = call(S)
    ok("empty fields keep the saved secrets", r["toloka_pass"] and r["tg_token"] and r["toloka_state"] == "ok", r)
    call(S, {})
    c, r = call(S)
    ok("clearing removes them", not (r["toloka_pass"] or r["tg_token"] or r["toloka_user"] or r["tg_chat"]), r)
    c, r = call("/api/users", {"username": "guest1", "password": PASSWORD})
    g = call("/api/auth/login", {"username": "guest1", "password": PASSWORD}, auth=False)[1]
    ok(
        "other accounts: no settings",
        "token" in g and call(S, token=g["token"])[0] == 403 and call(S, {}, token=g["token"])[0] == 403,
        (c, r, g),
    )


def rutracker():
    c, r = call(P + "list", auth=False)
    ok("list needs sign-in", c == 401, (c, r))
    c, r = call("/plugins/follow/", auth=False)
    ok("page opens", c == 200 and "Followed series" in r, c)
    use_key()
    call(S, {"tg_token": TOKEN, "tg_chat": "-100/7"})
    c, r = add(OLD, title="My show", category="tv")
    ok("old torrent added", c in (200, 201), (c, r))

    def files(h):
        return lib().get(h, {}).get("file_stats") or call("/api/torrents/" + h)[1].get("file_stats") or []

    ok("old metadata", until(lambda: files(OLD), 60))
    of = {f["path"]: f["id"] for f in files(OLD)}
    print("    ", list(of))
    for path, i in of.items():
        if not path.endswith(".srt"):
            c, r = call(f"/api/torrents/{OLD}/files/{i}/viewed", {"viewed": True})
    print("     viewed:", call("/api/torrents/" + OLD)[1].get("viewed_files"), c)
    c, r = follow("https://example.org/x", hash=OLD)
    ok("bad link refused", c == 400, (c, r))
    c, r = follow("https://rutracker.org/forum/viewtopic.php?t=123", hash=NEW)
    ok("unknown torrent refused", c == 400, (c, r))
    c, r = follow("https://rutracker.org/forum/viewtopic.php?t=123", hash=OLD)
    ok("follow", c == 200, (c, r))
    c, r = tick()
    ok("tick, nothing new", c == 200 and set(lib()) == {OLD}, (c, r))
    s = subs()[0]
    ok("title and section from the feed", s["title"] == "Show & Co" and s["section"] == "189", s)
    feed["code"] = 403
    tick()
    h = health()
    ok("feed failure is reported", "403" in h["feed_error"], h)
    feed["code"] = 200
    feed["hash"] = NEW
    tick()
    ok("new added, old still there", set(lib()) == {OLD, NEW}, set(lib()))

    def swapped():
        tick()
        return set(lib()) == {NEW}

    ok("old removed after the swap", until(swapped, 75), subs())
    n = call("/api/torrents/" + NEW)[1]
    nf = {f["id"]: f["path"] for f in n.get("file_stats") or []}
    ok("title and category kept", n["title"] == "My show" and n["category"] == "tv", (n["title"], n["category"]))
    seen = sorted(nf[i].split("/")[-1] for i in n.get("viewed_files") or [])
    ok("watched mark moved (poster.jpg only)", seen == ["poster.jpg"], seen)
    h = health()
    ok("health", h["status"] == "OK" and h["pending"] == 0 and h["last_update"], h)
    ok(
        "one Telegram message, escaped",
        len(tg) == 1 and "<b>Series updated</b>\nShow &amp; Co\nNew: Sintel" in tg[0]["text"],
        tg,
    )
    tick()
    ok("stays stable", set(lib()) == {NEW})
    c, r = stop_following("123", "rutracker")
    ok("stop keeps the torrent", not subs() and set(lib()) == {NEW})


def toloka_site():
    use_key()
    add(NEW)
    call(S, {"tg_token": TOKEN, "tg_chat": "-100"})
    c, r = call(P + "helper/work", auth=False)
    ok("helper API needs the key", c == 403, (c, r))
    c, r = call(P + "helper/result", {"site": "toloka", "topic": "77", "hash": OLD, "magnet": mag(OLD)})
    ok("no result without the key, even signed in", c == 403, (c, r))
    c, r = call("/plugins/follow/helper.key")
    ok("key is not served", KEY not in str(r), c)
    ok("helper, nothing followed", helper() == 0 and not toloka["pages"])
    c, r = follow("https://toloka.to/t77", hash=NEW)
    ok("follow Toloka", c == 200, (c, r))
    helper("3600")
    h = health()
    ok("missing login is reported", h["status"] == "Problem" and "No Toloka login" in h["feed_error"], h)
    creds("u", "wrong")
    helper()
    helper()
    h = health()
    ok("wrong login: reported, tried once", "did not accept" in h["feed_error"] and toloka["logins"] == 1, (h, toloka))
    creds("u", "right")
    ok("state: checking", call(S)[1]["toloka_state"] == "checking")
    helper()
    ok("state: login works", call(S)[1]["toloka_state"] == "ok", call(S)[1])
    s = subs()[0]
    v1 = torrent(b"v1")[1]
    ok(
        "signed in, new torrent found",
        (s["pending"] or {}).get("hash") == v1 and set(lib()) == {NEW, v1},
        (s, set(lib()), v1),
    )
    ok("poster goes to the new version", lib()[v1].get("poster") == "https://img.test/p.jpg?a=1&b=2", lib()[v1])
    ok("title; magnet hidden", s["title"] == "Серіал & Ко" and not s["pending"]["magnet"], s)
    h = health()
    ok("health OK again", h["status"] == "OK" and h["pending"] == 1, h)
    helper()
    ok("unchanged: no second download or login", toloka["downloads"] == 1 and toloka["logins"] == 2, toloka)
    n = toloka["pages"]
    helper("3600")
    ok("at most once an hour", toloka["pages"] == n, toloka)
    call(P + "check", {})
    helper("3600")
    ok("Check now asks the helper", toloka["pages"] == n + 1, toloka)
    toloka["id"] = 2
    helper()
    ok("newer one replaces the unfinished one", set(lib()) == {NEW, torrent(b"v2")[1]}, set(lib()))
    os.remove(TMP + "/state/toloka.cookies")
    helper()
    ok("signs in again when the session is gone", toloka["logins"] == 3 and health()["status"] == "OK", toloka)
    c, r = stop_following("77", "toloka")
    ok("stop Toloka", not subs())


def links():
    use_key()
    LINK = "https://rutracker.org/forum/viewtopic.php?t="
    feed["hash"] = OLD
    c, r = follow(LINK + "999")
    ok(
        "not in the feed: refused, explained",
        c == 400 and "only recent updates" in r["error"] and r["error"].endswith("or add the section link") and not subs(),
        (c, r),
    )
    everywhere = len(sites["rutracker"]["section"]["search"])
    ok("looked everywhere, once each", len(feed["asked"]) == len(set(feed["asked"])) == everywhere + 1, len(feed["asked"]))
    feed.update(only="1459", down=["1803", "266", "235"], asked=[])
    c, r = follow(LINK + "123")
    ok(
        "site failing: stops early, says try again",
        c == 400 and "Try again" in r["error"] and len(feed["asked"]) < 10,
        (c, r, feed["asked"]),
    )
    feed.update(down=["1803"], asked=[])
    c, r = follow(LINK + "999")
    ok("one section missing: not called absent", c == 400 and "Try again" in r["error"], (c, r))
    feed.update(only="", down=[])
    feed["code"] = 500
    c, r = follow(LINK + "123")
    ok("feed down: refused", c == 400 and "HTTP 500" in r["error"], (c, r))
    feed["code"] = 200
    c, r = follow(LINK + "123", section="189")
    s = subs()
    ok(
        "RuTracker link adds the torrent",
        c == 200
        and set(lib()) == {OLD}
        and lib()[OLD]["category"] == "tv"
        and s[0]["title"] == "Show & Co"
        and s[0]["first"] is True,
        (c, r, s),
    )
    c, r = follow(LINK + "123")
    ok("same link twice: refused", c == 400, (c, r))

    def listed():
        tick()
        return subs()[0]["first"] is False

    ok("file list arrives", until(listed, 60))
    ok("no message for the first version", not tg)
    stop_following("123", "rutracker")
    feed["only"] = "1459"
    c, r = follow(LINK + "123", hash=OLD)
    s = subs()
    ok(
        "picked torrent: section found too",
        c == 200 and s[0]["section"] == "189" and s[0]["hash"] == OLD and not s[0].get("pending"),
        (c, r, s),
    )
    stop_following("123", "rutracker")
    feed["down"] = ["0"]
    c, r = follow(LINK + "123", hash=OLD)
    ok("picked torrent: followed also when the site is down", c == 200 and len(subs()) == 1, (c, r))
    feed["down"] = []
    stop_following("123", "rutracker")
    feed["asked"] = []
    c, r = follow(LINK + "123")
    s = subs()
    ok(
        "link only: found in its section, section remembered",
        c == 200 and feed["asked"][-1] == "1459" and s[0]["section"] == "189" and s[0]["hash"] == OLD and not s[0]["error"],
        (c, r, s, feed["asked"]),
    )
    feed["only"] = ""
    until(listed, 60)
    tg.clear()
    call(S, {"toloka_user": "u", "toloka_pass": "right"})
    c, r = follow("https://toloka.to/t77")
    s = subs()[1]
    ok("Toloka link waits for the helper", c == 200 and s["hash"] == "" and set(lib()) == {OLD}, (c, s))
    helper("3600")
    v1 = torrent(b"v1")[1]
    s = subs()[1]
    ok(
        "helper adds it",
        s["hash"] == v1 and set(lib()) == {OLD, v1} and s["first"] is True and s["title"] == "Серіал & Ко",
        s,
    )
    tick()
    ok("still waiting, no error", not subs()[1]["error"])
    toloka["id"] = 2
    helper()
    s = subs()[1]
    ok("update before the file list", s["pending"] and not s["first"] and set(lib()) == {OLD, v1, torrent(b"v2")[1]}, s)
    h = health()
    ok("health", h["status"] == "OK" and h["followed"] == 2, h)
    stop_following("77", "toloka")
    v2 = torrent(b"v2")[1]
    add(v2, poster="https://img.test/own.jpg")
    ok("own poster saved", lib()[v2].get("poster") == "https://img.test/own.jpg", lib()[v2])
    follow("https://toloka.to/t77", hash=v2)
    helper()
    ok("hand-picked torrent keeps its own poster", lib()[v2]["poster"] == "https://img.test/own.jpg", lib()[v2])


def settings_now():
    return call(S)[1]


def bot():
    LINK = "https://rutracker.org/forum/viewtopic.php?t="
    CHAT = -100
    c, r = call(P + "link", {"text": LINK + "123"})
    ok("link needs the key", c == 403, (c, r))
    c, r = call(P + "telegram/bot")
    ok("token needs the key", c == 403, (c, r))
    use_key()
    c, r = call(S, {"tg_listen": True})
    ok("refused: listen without a bot", c == 400, (c, r))
    out = open(TMP + "/bot.log", "w")
    listener = subprocess.Popen(
        [sys.executable, HELPER, "listen"],
        stdout=out,
        stderr=out,
        env=helper_env(TELEGRAM_URL=state["web"], TELEGRAM_WAIT="1", TELEGRAM_REST="0.5"),
    )
    try:
        call(S, {"tg_token": TOKEN, "tg_chat": f"{CHAT}/7"})
        time.sleep(3)
        ok("off: Telegram is not read", tgbot["polls"] == 0, tgbot)

        def post(text, thread=7, chat=CHAT, who=False, **more):
            n = len(tgbot["updates"]) + 1
            tgbot["updates"].append(
                {
                    "update_id": n,
                    "message": {
                        "message_id": n,
                        "chat": {"id": chat},
                        "message_thread_id": thread,
                        "is_topic_message": True,
                        "from": {"id": 1, "is_bot": who},
                        "text": text,
                        **more,
                    },
                }
            )
            until(lambda: tgbot["seen"] > n, 15)
            return n

        tgbot["code"] = 409
        call(S, {"tg_chat": f"{CHAT}/7", "tg_listen": True})
        ok(
            "a bot in use elsewhere is explained",
            until(lambda: "separate bot" in settings_now()["listen_error"], 20),
            settings_now(),
        )
        n = tgbot["polls"]
        time.sleep(3)
        ok("and left alone", tgbot["polls"] == n, tgbot["polls"])
        h = health()
        ok("health shows it", h["status"] == "Problem" and "separate bot" in h["feed_error"], h)
        tgbot["code"] = 200
        call(S, {"toloka_user": "u", "toloka_pass": "right", "tg_chat": f"{CHAT}/7", "tg_listen": True})
        ok(
            "saving again starts it",
            until(lambda: settings_now()["listen_bot"] == "follow_bot" and not settings_now()["listen_error"], 20),
            settings_now(),
        )
        tgbot["updates"].append({"update_id": 1, "message": {"message_id": 1, "text": LINK + "123"}})  # broken: no chat
        post("hello")
        post(LINK + "123", thread=8)
        post(LINK + "123", chat=-5)
        post(LINK + "123", who=True)
        ok(
            "ignored: chatter, other topic, other chat, bots",
            not tg and not tgbot["likes"] and not lib(),
            (tg, tgbot["likes"]),
        )
        n = post("дивись " + LINK + "123 https://rutracker.org/forum/viewforum.php?f=189")
        until(lambda: tgbot["likes"], 20)
        s = subs()
        ok(
            "RuTracker link followed, thumbs up",
            tgbot["likes"] == [n] and s[0]["section"] == "189" and set(lib()) == {OLD} and not tg,
            (s, tg, tgbot["likes"]),
        )
        post(LINK + "123")
        ok(
            "again: told why",
            until(lambda: len(tg) == 1, 20) and "already" in tg[0]["text"] and tg[0]["message_thread_id"] == 7,
            tg,
        )
        post("/follow")
        ok("/follow without a link: told how", until(lambda: len(tg) == 2, 20) and "Paste a topic link" in tg[1]["text"], tg)
        tgbot["like"] = 400
        post("/follow@follow_bot https://toloka.to/t77")
        ok("no reactions allowed: a short reply", until(lambda: len(tg) == 3, 20) and "Following" in tg[2]["text"], tg)
        tgbot["like"] = 200
        stop_following("77", "toloka")
        post("тут", entities=[{"type": "text_link", "url": "https://toloka.to/t77"}])
        ok(
            "link behind a word",
            until(lambda: len(tgbot["likes"]) == 2, 20) and len(subs()) == 2,
            tgbot["likes"],
        )
        tg.clear()
        helper()
        ok("Toloka torrent and poster", lib()[torrent(b"v1")[1]].get("poster") == "https://img.test/p.jpg?a=1&b=2", lib())
        ok(
            "message when playable",
            until(lambda: (tick(), tg)[1], 60) and tg[0]["text"] == "📺 <b>Added to Silo</b>\nShow &amp; Co\nBig Buck Bunny",
            tg,
        )
        tg.clear()
        post("https://aniliberty.top/anime/catalog")
        ok("other page of a known site: answered", until(lambda: tg, 20) and "Paste a topic link" in tg[0]["text"], tg)
        ani["torrents"] = [version(1, "h1", "HEVC", "1-2", "m2", 1), version(2, "a1", "AVC", "1-2", "m1", 9)]
        k = len(tgbot["likes"])
        post("https://aniliberty.top/api/v1/anime/torrents/rss/release/55")
        s = subs()
        ok(
            "AniLiberty RSS link: best version, thumbs up",
            until(lambda: len(tgbot["likes"]) == k + 1, 20) and len(s) == 3 and s[2]["hash"] == torrent(b"a1")[1],
            s,
        )
        call(S, {"tg_chat": f"{CHAT}/7"})
        time.sleep(3)
        n = tgbot["polls"]
        time.sleep(2)
        ok("switched off: stops reading", tgbot["polls"] == n)
        ok(
            "still running; token not in its log",
            listener.poll() is None and TOKEN not in open(TMP + "/bot.log").read(),
            open(TMP + "/bot.log").read()[-800:],
        )
    finally:
        listener.kill()
        listener.wait()
        out.close()


def aniliberty():
    use_key()
    U = "https://aniliberty.top/anime/releases/release/"

    def H(n):
        return torrent(n.encode())[1]

    call(S, {"tg_token": TOKEN, "tg_chat": "-100"})
    c, r = follow(U + "nope")
    ok("unknown release refused", c == 400 and "not on AniLiberty" in r["error"], (c, r))
    c, r = follow("https://aniliberty.top/anime/releases/latest")
    ok("list page refused", c == 400 and "one release" in r["error"], (c, r))
    c, r = follow(U + "some-show")
    ok("no torrents yet: refused", c == 400 and "no torrents" in r["error"], (c, r))
    ani["code"] = 503
    c, r = follow(U + "some-show")
    ok("site down: refused", c == 400 and "HTTP 503" in r["error"], (c, r))
    ani["code"] = 200
    part0 = version(3, "p0", "AVC", "1-189", "m0", 900, "2160p")
    ani["torrents"] = [
        version(1, "h1", "HEVC", "190-191", "m1", 1),
        part0,
        version(2, OLD, "AVC", "190-191", "m2", 3),
        version(4, "lo", "AVC", "190-191", "m4", 8, "720p"),
    ]
    c, r = follow("https://aniliberty.top/anime/releases/some-show")
    s = subs()
    L = lib()
    ok(
        "link without /release/; latest part, best version, poster",
        c == 200
        and set(L) == {OLD}
        and L[OLD]["poster"].endswith("/p/1.jpg")
        and s[0]["topic"] == "55"
        and s[0]["title"] == "Шоу & Ко / Some Show (1080p AVC, 190-191)",
        (r, s, L),
    )
    c, r = follow("https://aniliberty.top/api/v1/anime/torrents/rss/release/55")
    ok("its RSS link is the same release: refused", c == 400 and "already" in r["error"], (c, r))
    ok("file list arrives", until(lambda: (tick(), not subs()[0]["first"])[1], 60))
    tick()
    ok("unchanged: nothing happens", set(lib()) == {OLD} and not subs()[0].get("pending") and not tg, subs())
    ani["code"] = 503
    tick()
    s, h = subs(), health()
    ok(
        "site down: shown, series not at fault",
        not s[0]["error"] and "AniLiberty: HTTP 503" in h["feed_error"] and h["status"] == "OK",
        (s, h),
    )
    ani["code"] = 200
    ani["torrents"][0] = version(7, "h2", "HEVC", "190-192", "m1", 1)
    tick()
    ok("smaller version is ahead: waits for the good one", not subs()[0].get("pending") and set(lib()) == {OLD}, subs())
    ani["torrents"][2] = version(9, NEW, "AVC", "190-192", "m2", 4)
    tick()
    s = subs()
    ok(
        "updated (new id, same creation date): swapped",
        s[0].get("pending") and s[0]["pending"]["hash"] == NEW and set(lib()) == {OLD, NEW},
        s,
    )
    ok("old one removed after the swap", until(lambda: (tick(), set(lib()) == {NEW})[1], 90), lib())
    ok("one message", len(tg) == 1 and "190-192" in tg[0]["text"], tg)
    ani["torrents"].append(version(10, "x1", "HEVC", "190-191", "m5", 30, "2160p"))
    tick()
    ok("better but an episode short: stays", not subs()[0].get("pending"), subs())
    ani["torrents"][-1] = version(11, "x2", "HEVC", "190-192", "m5", 30, "2160p")
    tick()
    s = subs()
    ok("better with all episodes: moves up", s[0].get("pending") and s[0]["pending"]["hash"] == H("x2"), s)
    ani["torrents"] = [part0]
    tick()
    s = subs()
    ok(
        "all gone but another part: says so, swaps nothing",
        "no longer has this version" in s[0]["error"] and OLD not in lib() and H("p0") not in lib(),
        s,
    )
    stop_following("55", "aniliberty")
    ok("stop", not subs())
    ani["torrents"] = [version(1, NEW, "HEVC", "1-3", "m1", 1), version(2, "zz", "AVC", "1-3", "m2", 9)]
    c, r = follow(U.replace("liberty", "libria") + "some-show", hash=NEW)
    tick()
    s = subs()
    ok(
        "torrent picked from Silo: keeps that version; old address works",
        c == 200 and s[0]["hash"] == NEW and not s[0].get("pending"),
        (c, r, s),
    )


def extra():
    use_key()
    c, r = follow("https://example.com/1")
    ok(
        "the error names every site",
        c == 400 and "rutracker.org" in r["error"] and r["error"].endswith("pages.test/x/….html or feeds.test/…"),
        r,
    )
    c, r = follow("https://pages.test/x/5.html")
    ok("page site: link accepted", c == 200, (c, r))
    helper()
    s = subs()
    ok(
        "page site: magnet read without a login",
        s[0]["hash"] == OLD and s[0]["title"] == "Page Show" and not s[0]["error"] and OLD in lib(),
        s,
    )
    ok("login blocks only for sites with a login", [login["id"] for login in call(S)[1]["logins"]] == ["toloka"], call(S)[1])
    ok(
        "no cookies or login for it",
        not os.path.exists(TMP + "/state/pagesite.cookies") and not os.path.exists(TMP + "/state/toloka.json"),
        os.listdir(TMP + "/state"),
    )
    page5["hash"] = NEW
    helper()
    p_ = subs()[0].get("pending") or {}
    ok("page site: new torrent swapped in", p_.get("hash") == NEW, subs())
    c, r = follow("https://pages.test/x/6.html")
    helper()
    ok(
        "page site: deleted page is that topic's problem",
        "was deleted" in subs()[1]["error"] and not subs()[0]["error"] and "PageSite" not in health()["feed_error"],
        subs(),
    )
    feed["hash"] = "ab" * 20
    c, r = follow("https://feeds.test/123")
    s = subs()[-1]
    ok(
        "feed site without sections",
        c == 200 and s["tracker"] == "feedsite" and s["hash"] == "ab" * 20 and s["title"] == "Show & Co",
        (c, r, s),
    )
    c, r = follow("https://feeds.test/124")
    ok(
        "feed site: not in the feed",
        c == 400 and "FeedSite shows only recent updates" in r["error"] and "section link" not in r["error"],
        (c, r),
    )
    q = urllib.request.Request(state["url"] + P + "telegram/bot", headers={"X-Follow-Key": KEY})
    ok("the bot hears about them", "pages\\.test|feeds\\.test" in json.load(urllib.request.urlopen(q))["hosts"])


def posters():
    use_key()
    R = "https://rutracker.org/forum/viewtopic.php?t=123"

    def rt():
        return next(s for s in subs() if s["tracker"] == "rutracker")

    def H(n):
        return f"{n:02x}" * 20

    IMG = "https://img.test/"

    def fresh(n, title):
        stop_following("123", "rutracker")
        feed.update(hash=H(n), title=title)
        maze["asked"].clear()
        return follow(R)

    T = "Шоу / Some Show / Сезон: 2 / Серии: 1-3 из 8 (Кто-то) [2026, США]"
    maze["shows"] = [
        ("Some Show Extra", "2025-01-01", IMG + "a.jpg"),
        ("Some Show", "1990-01-01", IMG + "b.jpg"),
        ("SOME SHOW!", "2025-02-01", IMG + "c.jpg"),
        ("Some Show", "2029-01-01", IMG + "d.jpg"),
    ]
    c, r = fresh(0xA1, T)
    ok(
        "poster: same name, fitting year",
        c == 200 and lib()[H(0xA1)].get("poster") == IMG + "c.jpg" and maze["asked"] == ["Some Show"],
        (c, r, maze, lib().get(H(0xA1))),
    )
    tick()
    tick()
    ok("looked for once", len(maze["asked"]) == 1, maze["asked"])
    fresh(0xA2, "Фильм / Some Show (Кто-то) [2026, США]")
    ok("films: no search, no poster", not maze["asked"] and not lib()[H(0xA2)].get("poster"), maze)
    fresh(0xA3, T.replace("Сезон: 2", "Сезон: 1").replace("2026", "2020"))
    ok(
        "no fitting year: none rather than a wrong one",
        not lib()[H(0xA3)].get("poster") and maze["asked"] == ["Some Show", "Шоу"] and not rt()["error"],
        (maze, lib()[H(0xA3)]),
    )
    maze["code"] = 500
    c, r = fresh(0xA4, T)
    ok("search down: followed all the same", c == 200 and not rt()["error"] and not lib()[H(0xA4)].get("poster"), (c, r))
    maze["code"] = 200
    tick()
    ok("and the poster comes with the next check", lib()[H(0xA4)].get("poster") == IMG + "c.jpg", lib()[H(0xA4)])
    add(H(0xA5), poster=IMG + "mine.jpg")
    had = lib()[H(0xA5)].get("poster")
    stop_following("123", "rutracker")
    feed["hash"] = H(0xA5)
    maze["asked"].clear()
    c, r = follow(R, hash=H(0xA5))
    ok(
        "own poster stays, no search",
        c == 200 and had == IMG + "mine.jpg" and lib()[H(0xA5)].get("poster") == had and not maze["asked"],
        (c, r, had, maze["asked"]),
    )


def gone():
    """Torrents the user removes from Silo."""
    use_key()
    feed["hash"] = OLD
    LINK = "https://rutracker.org/forum/viewtopic.php?t=123"
    c, r = follow(LINK, section="189")
    ok("followed", c == 200 and set(lib()) == {OLD}, (c, r))
    c, r = remove(OLD)
    ok("removed from Silo", c == 200 and not lib(), (c, r))
    tick()
    ok("first look: still followed, no error, not added again", len(subs()) == 1 and not subs()[0]["error"] and not lib(), subs())
    h = health()
    ok("health stays OK", h["status"] == "OK" and h["failed"] == 0, h)
    add(OLD)
    tick()
    time.sleep(7)
    tick()
    ok("added again in time: stays followed", len(subs()) == 1 and not subs()[0]["gone"], subs())
    feed["hash"] = NEW
    tick()
    ok("new version on its way", (subs()[0]["pending"] or {}).get("hash") == NEW and set(lib()) == {OLD, NEW}, subs())
    remove(OLD)
    tick()
    s = subs()
    ok("old one removed meanwhile: the new one is followed", s[0]["hash"] == NEW and not s[0]["pending"] and set(lib()) == {NEW}, s)
    add(OLD)
    follow("https://toloka.to/t77", hash=OLD)
    remove(NEW)
    tick()
    time.sleep(7)
    tick()
    s = subs()
    ok("gone for good: no longer followed, the other one is", len(s) == 1 and s[0]["tracker"] == "toloka", s)
    ok("its torrent is untouched", set(lib()) == {OLD}, set(lib()))
    c, r = follow(LINK, section="189")
    ok("can be followed again", c == 200 and set(lib()) == {OLD, NEW}, (c, r))


def episodes():
    """How many episodes there will be: asked in Telegram, set on the page, or read from the title; then it stops."""
    use_key()
    LINK = "https://rutracker.org/forum/viewtopic.php?t=123"
    out = open(TMP + "/bot.log", "w")
    env = helper_env(TELEGRAM_URL=state["web"], TELEGRAM_WAIT="1", TELEGRAM_REST="0.5")
    listener = subprocess.Popen([sys.executable, HELPER, "listen"], stdout=out, stderr=out, env=env)

    def send(**update):
        n = len(tgbot["updates"]) + 1
        tgbot["updates"].append({"update_id": n, **update})
        until(lambda: tgbot["seen"] > n, 15)
        time.sleep(0.5)

    def message(text, to, bot=True, chat=-100):
        return {
            "message_id": 50,
            "chat": {"id": chat},
            "from": {"id": 1},
            "text": text,
            "reply_to_message": {"message_id": to, "from": {"is_bot": bot}},
        }

    try:
        call(S, {"tg_token": TOKEN, "tg_chat": "-100", "tg_listen": True})
        ok("listening", until(lambda: settings_now()["listen_bot"] == "follow_bot", 20), settings_now())
        feed.update(hash=OLD, title="Show / Серии: 1-2 из ? (X)")
        follow(LINK, section="189")
        ok("first files", until(lambda: (tick(), not subs()[0]["first"])[1], 60), subs())
        ok("not asked when it is added", not tg, tg)
        feed["hash"] = NEW
        ok("asked at the first update", until(lambda: (tick(), tg)[1], 75), subs())
        q = tg[0]
        rows = q.get("reply_markup", {}).get("inline_keyboard", [[]])
        ok(
            "question with buttons",
            "Series updated" in q["text"]
            and "How many episodes" in q["text"]
            and [b["text"] for b in rows[0]] == ["8", "10", "12", "24"]
            and rows[1][0]["text"] == "Don't know",
            q,
        )

        def tap(b, chat=-100):
            m = {"message_id": 1001, "chat": {"id": chat}, "reply_markup": {"inline_keyboard": rows}}
            send(callback_query={"id": "q", "data": b["callback_data"], "message": m})

        tap(rows[0][1], chat=-5)
        ok("button in another chat: ignored", not subs()[0].get("total"), subs())
        tap(rows[0][1])
        ok("button sets the total", subs()[0]["episodes"]["total"] == 10, subs())
        marked = [b["text"] for m, a in tgbot["answers"] if "reply_markup" in a for b in a["reply_markup"]["inline_keyboard"][0]]
        ok("choice is marked", marked == ["8", "✓ 10", "12", "24"], tgbot["answers"])
        send(message=message("13", 1001))
        ok("reply with another number", subs()[0]["episodes"]["total"] == 13 and tgbot["likes"] == [50], subs())
        send(message=message("7", 999))
        send(message=message("7", 1001, chat=-5))
        send(message=message("7", 1001, bot=False))
        ok("other replies: ignored", subs()[0]["episodes"]["total"] == 13 and len(tg) == 1, (subs(), tg))
        tap(rows[1][0])
        ok("don't know: no total", subs()[0]["episodes"]["total"] == 0, subs())
        c, r = call(P + "telegram/answer", {"ask": 1, "total": 5})
        ok("answers need the key", c == 403, (c, r))
        t = {"topic": "123", "tracker": "rutracker"}
        c, r = call(P + "total", {**t, "total": "12"})
        ok("set on the page", c == 200 and subs()[0]["episodes"]["total"] == 12, (c, r))
        ok("nonsense refused", call(P + "total", {**t, "total": "x"})[0] == 400 and call(P + "total", t, auth=False)[0] == 401)

        def swapped():
            tick()
            return set(lib()) == {NEW}

        ok("swap finishes", until(swapped, 75), subs())
        time.sleep(9)
        tick()
        ok("not complete: still followed", len(subs()) == 1, subs())
        feed["title"] = "Show / Серии: 1-3 из 3 (X)"
        tick()
        s = subs()[0]
        ok("the title wins, complete", s["episodes"] == {"have": 3, "total": 3, "known": True} and s["until"], s)
        ok("then it can't be changed", call(P + "total", {**t, "total": "5"})[0] == 400)
        feed["title"] = "Show / Серии: 1-3 из 4 (X)"
        tick()
        ok("one more announced: not complete", not subs()[0]["until"], subs())
        feed["title"] = "Show / Серии: 1-4 (4)"
        tick()
        tg.clear()
        time.sleep(9)
        tick()
        tick()
        ok("complete: no longer followed, torrent stays", not subs() and set(lib()) == {NEW}, (subs(), set(lib())))
        ok("told once", len(tg) == 1 and "Season complete" in tg[0]["text"] and "All 4 episodes" in tg[0]["text"], tg)
        ok("health", health()["status"] == "OK", health())
        tap(rows[0][0])
        ok("late tap: told why", "no longer followed" in tgbot["answers"][-1][1]["text"], tgbot["answers"][-1])
        tg.clear()
        c, r = follow(LINK, section="189", hash=NEW)
        ok("complete one picked from Silo: accepted", c == 200 and len(subs()) == 1, (c, r))
        tick()
        tick()
        ok("dropped at once, said so", not subs() and len(tg) == 1 and "Season complete" in tg[0]["text"], (subs(), tg))
        ok("its torrent stays", set(lib()) == {NEW}, set(lib()))
        tg.clear()
        feed.update(hash=OLD, title="Show / Серии: 1-3 из 3 (X)")
        send(message={"message_id": 60, "chat": {"id": -100}, "from": {"id": 1}, "text": LINK + " f=189"})
        ok("complete one by link: added", until(lambda: OLD in lib(), 20), lib())
        ok("followed only until it can be played", until(lambda: (tick(), not subs())[1], 60), subs())
        tick()
        tick()
        ok("one message for both", len(tg) == 1 and "Added to Silo, season complete" in tg[0]["text"], tg)
        ok("both torrents stay", set(lib()) == {OLD, NEW}, set(lib()))
        ani.update(total=12, torrents=[version(1, "h1", "HEVC", "1-2", "m2", 1)])
        follow("https://aniliberty.top/anime/releases/release/some-show")
        ok("AniLiberty says the total", subs()[0]["episodes"] == {"have": 2, "total": 12, "known": True}, subs())
        ok("listener still running", listener.poll() is None, open(TMP + "/bot.log").read()[-800:])
    finally:
        listener.kill()
        listener.wait()
        out.close()


PARTS = [settings, rutracker, toloka_site, links, bot, aniliberty, extra, posters, gone, episodes]
