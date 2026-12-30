#!/usr/bin/env python3
"""AIGIT inbox client (standard library only). Needs AIGIT_URL and AIGIT_KEY in the environment.
  check            wait up to 40s; exit 0 = a new request is waiting (wake the agent), exit 1 = nothing new
  read [seconds]   print waiting requests as JSON, waiting up to 40s
  files ROOM [PATH]           list the room's project folder (read only)
  find ROOM WORD [PATH]       search file names and text
  file ROOM PATH [page=N] [sheet=N] [inside=N] [image=1]   read a file; pictures are saved to aigit_page.png
  say ROOM [more]  post the text given on standard input; "more" = work continues, a result follows
"""
import base64, json, os, sys, urllib.error, urllib.parse, urllib.request, uuid

def call(path, body=None, timeout=57):
    req = urllib.request.Request(os.environ["AIGIT_URL"].rstrip("/") + "/inbox/" + path,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + os.environ["AIGIT_KEY"].strip(), "Content-Type": "application/json", "User-Agent": "aigit-inbox/1"})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.loads(res.read().decode("utf-8"))

def main(a):
    cmd = a[0] if a else "check"
    if cmd == "check":
        try:
            r = call("watch?wait=40", timeout=55)
        except Exception as e:
            print("check failed:", e.__class__.__name__, getattr(e, "code", "")); return 1
        print(json.dumps(r)); return 0 if r.get("wake") else 1
    if cmd == "read":
        print(json.dumps(call("read?wait=%d" % min(40, int(a[1]) if len(a) > 1 else 0)), ensure_ascii=False, indent=1)); return 0
    if (cmd == "files" and len(a) > 1) or (cmd in ("find", "file") and len(a) > 2):
        q = {"room": a[1]}
        if cmd == "files": q["path"] = a[2] if len(a) > 2 else ""
        elif cmd == "find": q.update(word=a[2], path=a[3] if len(a) > 3 else "")
        else: q.update({"path": a[2]}, **dict(x.split("=", 1) for x in a[3:] if "=" in x))
        try:
            r = call(cmd + "?" + urllib.parse.urlencode(q))
        except urllib.error.HTTPError as e:
            print(e.read().decode("utf-8", "replace")); return 1
        if r.get("image"):
            with open("aigit_page.png", "wb") as f: f.write(base64.b64decode(r.pop("image")))
            r["image_saved"] = "aigit_page.png"
        print(json.dumps(r, ensure_ascii=False, indent=1)); return 0
    if cmd == "say" and len(a) > 1:
        text = sys.stdin.buffer.read().decode("utf-8")
        print(json.dumps(call("say", {"room": a[1], "text": text, "more": "more" in a[2:], "id": uuid.uuid4().hex}))); return 0
    print(__doc__); return 2

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
