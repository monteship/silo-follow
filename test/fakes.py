"""Stand-ins for the sites Follow talks to, all on one local port. Change the dictionaries to change what they answer."""

import hashlib
import http.server
import json
import threading
import time
import urllib.parse

OLD = "dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c"  # Big Buck Bunny (CC), has poster.jpg
NEW = "08ada5a7a6183aae1e09d831df6748d566095a10"  # Sintel (CC), has poster.jpg
TRACKERS = "&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337&tr=udp%3A%2F%2Fexplodie.org%3A6969"
TOKEN = "123456:" + "t" * 35

# RuTracker's feeds: topic 123. only = the one section that has it, down = sections that fail
feed = {"hash": OLD, "code": 200, "only": "", "down": [], "asked": [], "title": "Show &amp; Co"}
# Toloka: topic 77, user "u", password "right"
toloka = {"id": 1, "logins": 0, "downloads": 0, "pages": 0}
# AniLiberty: release 55 = "some-show"
ani = {"code": 200, "torrents": [], "asked": 0, "total": None}
# TVmaze: shows = (name, first day, poster)
maze = {"code": 200, "asked": [], "shows": []}
# Telegram: tg = messages sent by the plugin or the bot
tg = []
tgbot = {"updates": [], "seen": 0, "polls": 0, "code": 200, "like": 200, "likes": [], "answers": []}
# a made-up site with a magnet on the page: page 5
page5 = {"hash": OLD}


def mag(h):
    return f"magnet:?xt=urn:btih:{h}{TRACKERS}"


def torrent(name):
    """-> (.torrent file, hash)"""
    info = b"d6:lengthi5e4:name%d:%s12:piece lengthi16384e6:pieces20:%se" % (len(name), name, hashlib.sha1(name).digest())
    return b"d8:announce23:http://127.0.0.1:1/a?k=4:info" + info + b"e", hashlib.sha1(info).hexdigest()


def version(n, name, codec, episodes, made, gb=1, quality="1080p"):
    """One torrent of an AniLiberty release. name: a hash, or a word to make one from."""
    h = name if len(name) == 40 else torrent(name.encode())[1]
    return {
        "id": n,
        "hash": h,
        "magnet": mag(h),
        "size": gb * 10**9,
        "description": episodes,
        "quality": {"value": quality},
        "codec": {"label": codec},
        "created_at": made,
    }


class Sites(http.server.BaseHTTPRequestHandler):
    def reply(self, code, body=b"", **headers):
        self.send_response(code)
        for name, value in headers.items():
            self.send_header(name.replace("_", "-"), value)
        self.end_headers()
        self.wfile.write(
            body if isinstance(body, bytes) else body.encode() if isinstance(body, str) else json.dumps(body).encode()
        )

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"])).decode()
        if self.path.startswith("/bot" + TOKEN):
            self.telegram(self.path.rsplit("/", 1)[1], json.loads(body))
        elif self.path.startswith("/bot"):
            self.reply(401, {"ok": False, "description": "Unauthorized"})
        else:
            self.toloka_login(urllib.parse.parse_qs(body))

    def do_GET(self):
        path = self.path.split("?")[0]
        if path.startswith("/api/v1/anime/releases/"):
            self.aniliberty(path.rsplit("/", 1)[1])
        elif path == "/search/shows":
            self.tvmaze(urllib.parse.unquote(self.path.split("q=")[1]))
        elif path.startswith("/x/"):
            link = mag(page5["hash"].upper()).replace("&", "&amp;")
            page = f"<h2>Page <b>Show</b></h2><a href='{link}'>x</a>"
            self.reply(*(200, page) if path == "/x/5.html" else (404,))
        elif path.endswith(".atom"):
            self.rutracker(path[1:-5])
        else:
            self.toloka(path)

    def telegram(self, method, q):
        code, result = 200, True
        if method == "sendMessage":
            tg.append(q)
            result = {"message_id": 1000 + len(tg)}
        elif method in ("answerCallbackQuery", "editMessageReplyMarkup"):
            tgbot["answers"].append((method, q))
        elif method == "getMe":
            result = {"username": "follow_bot", "can_read_all_group_messages": True}
        elif method == "getUpdates":
            tgbot["polls"] += 1
            tgbot["seen"] = q["offset"]
            code = tgbot["code"]
            result = [u for u in tgbot["updates"] if u["update_id"] >= q["offset"]]
            if not result:
                time.sleep(min(q["timeout"], 0.5))
        elif method == "setMessageReaction":
            code = tgbot["like"]
            if code == 200:
                tgbot["likes"].append(q["message_id"])
        self.reply(code, {"ok": code == 200, "result": result, "description": "Conflict" if code == 409 else "no"})

    def toloka_login(self, form):
        toloka["logins"] += 1
        if form["username"] == ["u"] and form["password"] == ["right"]:
            self.reply(302, Location="/index.php", Set_Cookie="toloka_sid=yes; path=/")
        else:
            self.reply(200)

    def toloka(self, path):
        inside = "toloka_sid=yes" in self.headers.get("Cookie", "")
        if path == "/privmsg.php" and not inside:
            self.reply(302, Location="/login.php")
        elif path == "/t77":
            toloka["pages"] += 1
            page = '<meta property="og:image" content="https://img.test/p.jpg?a=1&amp;b=2"><h1>Серіал &amp; Ко</h1>'
            if inside:
                page += f'<a class="piwik_download" href="download.php?id={toloka["id"]}">x</a>'
            self.reply(200, page)
        elif path == "/download.php" and inside:
            toloka["downloads"] += 1
            self.reply(200, torrent(b"v%d" % toloka["id"])[0])
        else:
            self.reply(200)

    def aniliberty(self, release):
        if release == "latest":
            return self.reply(200, [])
        ani["asked"] += 1
        names = {"main": "Шоу & Ко", "english": "Some Show"}
        answer = {"id": 55, "name": names, "poster": {"src": "/p/1.jpg"}, "episodes_total": ani["total"], "torrents": ani["torrents"]}
        self.reply(ani["code"] if release in ("55", "some-show") else 404, answer)

    def tvmaze(self, name):
        maze["asked"].append(name)
        shows = [{"name": n, "premiered": day, "image": image and {"original": image}} for n, day, image in maze["shows"]]
        self.reply(maze["code"], [{"show": s} for s in shows])

    def rutracker(self, section):
        feed["asked"].append(section)
        if section in feed["down"]:
            return self.reply(503)
        if feed["only"] and section != feed["only"]:
            return self.reply(200, "<feed></feed>")
        link = mag(feed["hash"].upper()).replace("&", "&amp;")
        entry = (
            f"<entry><title>[Обновлено] {feed['title']}</title>"
            '<link href="https://rutracker.org/forum/viewtopic.php?t=123"/>'
            f'<link rel="enclosure" href="{link}" type="x"/><category term="f-189" label="x"/></entry>'
        )
        self.reply(feed["code"], f"<feed>{entry}</feed>")

    def log_message(self, *args):
        pass

    def handle(self):
        try:
            super().handle()
        except ConnectionError:
            pass  # the listener was stopped mid-question


def serve(port):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Sites)
    threading.Thread(target=server.serve_forever, daemon=True).start()
