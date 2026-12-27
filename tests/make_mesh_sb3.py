"""Generate Scratch 3 projects that exercise the jtMesh host and a participant."""
import hashlib
import json
import sys
import zipfile
from pathlib import Path


def svg_costume(label, color):
    body = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60">'
        f'<rect x="2" y="2" width="116" height="56" rx="12" fill="{color}" stroke="#333" stroke-width="3"/>'
        f'<text x="60" y="38" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#fff">{label}</text>'
        '</svg>'
    ).encode()
    md5 = hashlib.md5(body).hexdigest()
    meta = {"name": label, "dataFormat": "svg", "assetId": md5, "md5ext": f"{md5}.svg",
            "rotationCenterX": 60, "rotationCenterY": 30}
    return meta, body


class Blocks:
    """Build a target's blocks dictionary with readable ids."""

    def __init__(self, prefix):
        self.prefix = prefix
        self.count = 0
        self.blocks = {}

    def add(self, opcode, inputs=None, fields=None, parent=None, top=None):
        self.count += 1
        block_id = f"{self.prefix}{self.count}"
        block = {"opcode": opcode, "next": None, "parent": parent, "inputs": inputs or {},
                 "fields": fields or {}, "shadow": False, "topLevel": top is not None}
        if top is not None:
            block["x"], block["y"] = top
        self.blocks[block_id] = block
        return block_id

    def script(self, top, hat, steps):
        """Chain a hat and step blocks; each step is (opcode, inputs, fields) or a callable(parent)."""
        hat_id = self.add(*hat, top=top)
        previous = hat_id
        for step in steps:
            block_id = step(previous) if callable(step) else self.add(*step, parent=previous)
            self.blocks[block_id]["parent"] = previous
            self.blocks[previous]["next"] = block_id
            previous = block_id
        return hat_id

    def reporter(self, opcode, inputs=None, fields=None):
        return self.add(opcode, inputs, fields)

    def adopt(self, parent, *children):
        for child in children:
            self.blocks[child]["parent"] = parent


def text(value):
    return [1, [10, str(value)]]


def number(value):
    return [1, [4, str(value)]]


def slot(block_id, default=""):
    return [3, block_id, [10, default]]


def build(kind):
    host = kind == "host"
    mine, theirs = ("hostCount", "peerCount") if host else ("peerCount", "hostCount")
    send_msg, recv_msg = ("fromHost", "fromPeer") if host else ("fromPeer", "fromHost")
    var_id = f"var-{mine}"
    broadcasts = {"msg-fromHost": "fromHost", "msg-fromPeer": "fromPeer"}
    msg_id = {name: key for key, name in broadcasts.items()}
    assets = {}

    def costume(label, color):
        meta, body = svg_costume(label, color)
        assets[meta["md5ext"]] = body
        return meta

    stage_svg = (b'<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360">'
                 b'<rect width="480" height="360" fill="#ffffff"/></svg>')
    stage_md5 = hashlib.md5(stage_svg).hexdigest()
    assets[f"{stage_md5}.svg"] = stage_svg

    # --- status sprite: host or join, then show the IP and the last response ---
    s = Blocks("status-")

    def status_loop(parent):
        loop = s.add("control_forever", parent=parent)
        ip = s.reporter("jtmesh_showIPAddress")
        response = s.reporter("jtmesh_lastResponse")
        left = s.reporter("operator_join", {"STRING1": text("IP: "), "STRING2": slot(ip)})
        right = s.reporter("operator_join", {"STRING1": text(" / 返答: "), "STRING2": slot(response)})
        whole = s.reporter("operator_join", {"STRING1": slot(left), "STRING2": slot(right)})
        say = s.add("looks_say", {"MESSAGE": slot(whole)}, parent=loop)
        s.adopt(left, ip)
        s.adopt(right, response)
        s.adopt(whole, left, right)
        s.adopt(say, whole)
        s.blocks[loop]["inputs"]["SUBSTACK"] = [2, say]
        return loop

    if host:
        s.script((20, 20), ("event_whenflagclicked",), [("jtmesh_startMeshServer",), status_loop])
        s.script((20, 260), ("event_whenkeypressed", None, {"KEY_OPTION": ["h", None]}),
                 [("jtmesh_startMeshServer",)])
    else:
        def join_with_answer(parent):
            answer = s.reporter("sensing_answer")
            join = s.add("jtmesh_connectMesh", {"HOST": slot(answer, "127.0.0.1")}, parent=parent)
            s.adopt(join, answer)
            return join

        ask = ("sensing_askandwait", {"QUESTION": text("ホストのIPアドレスを入力してください")})
        s.script((20, 20), ("event_whenflagclicked",), [ask, join_with_answer, status_loop])
        s.script((20, 300), ("event_whenkeypressed", None, {"KEY_OPTION": ["j", None]}), [join_with_answer])
    s.script((20, 380), ("event_whenkeypressed", None, {"KEY_OPTION": ["s", None]}), [("jtmesh_stopMesh",)])

    # --- sender sprite: space sends a variable update and a broadcast; shows what arrives ---
    d = Blocks("sender-")

    def say_sent(parent):
        value = d.reporter("data_variable", None, {"VARIABLE": [mine, var_id]})
        message = d.reporter("operator_join", {"STRING1": text(f"{send_msg} を送信 / {mine} = "),
                                               "STRING2": slot(value)})
        say = d.add("looks_sayforsecs", {"MESSAGE": slot(message), "SECS": number(1)}, parent=parent)
        d.adopt(message, value)
        d.adopt(say, message)
        return say

    d.script((20, 20), ("event_whenkeypressed", None, {"KEY_OPTION": ["space", None]}), [
        ("data_changevariableby", {"VALUE": number(1)}, {"VARIABLE": [mine, var_id]}),
        ("event_broadcast", {"BROADCAST_INPUT": [1, [11, send_msg, msg_id[send_msg]]]}),
        say_sent,
    ])
    d.script((20, 220), ("event_whenflagclicked",), [
        ("data_setvariableto", {"VALUE": text("0")}, {"VARIABLE": [mine, var_id]}),
    ])
    d.script((20, 320), ("event_whenbroadcastreceived", None,
                         {"BROADCAST_OPTION": [recv_msg, msg_id[recv_msg]]}), [
        ("looks_sayforsecs", {"MESSAGE": text(f"{recv_msg} を受信"), "SECS": number(2)}),
        ("looks_changeeffectby", {"CHANGE": number(25)}, {"EFFECT": ["COLOR", None]}),
    ])

    # --- receiver sprite: shows the other side's variable through the sensor reporter ---
    r = Blocks("receiver-")

    def sensor_loop(parent):
        loop = r.add("control_forever", parent=parent)
        sensor = r.reporter("jtmesh_getSensorUpdate", {"TARGET": text(theirs)})
        message = r.reporter("operator_join", {"STRING1": text(f"{theirs} = "), "STRING2": slot(sensor)})
        say = r.add("looks_say", {"MESSAGE": slot(message)}, parent=loop)
        r.adopt(message, sensor)
        r.adopt(say, message)
        r.blocks[loop]["inputs"]["SUBSTACK"] = [2, say]
        return loop

    r.script((20, 20), ("event_whenflagclicked",), [sensor_loop])

    def sprite(name, blocks, color, layer, x, y):
        return {"isStage": False, "name": name, "variables": {}, "lists": {}, "broadcasts": {},
                "blocks": blocks.blocks, "comments": {}, "currentCostume": 0,
                "costumes": [costume(name, color)], "sounds": [], "volume": 100, "layerOrder": layer,
                "visible": True, "x": x, "y": y, "size": 100, "direction": 90, "draggable": False,
                "rotationStyle": "all around"}

    title = "Host" if host else "Peer"
    project = {
        "targets": [
            {"isStage": True, "name": "Stage", "variables": {var_id: [mine, 0]}, "lists": {},
             "broadcasts": broadcasts, "blocks": {}, "comments": {}, "currentCostume": 0,
             "costumes": [{"name": "backdrop", "dataFormat": "svg", "assetId": stage_md5,
                           "md5ext": f"{stage_md5}.svg", "rotationCenterX": 240, "rotationCenterY": 180}],
             "sounds": [], "volume": 100, "layerOrder": 0, "tempo": 60, "videoTransparency": 50,
             "videoState": "on", "textToSpeechLanguage": None},
            sprite(f"{title}Status", s, "#4c97ff", 1, -150, 110),
            sprite(f"{title}Sender", d, "#ff8c1a", 2, -150, -60),
            sprite(f"{title}Receiver", r, "#59c059", 3, 120, -60),
        ],
        "monitors": [{"id": var_id, "mode": "default", "opcode": "data_variable",
                      "params": {"VARIABLE": mine}, "spriteName": None, "value": 0, "width": 0,
                      "height": 0, "x": 5, "y": 5, "visible": True, "sliderMin": 0, "sliderMax": 100,
                      "isDiscrete": True}],
        "extensions": ["jtmesh"],
        "meta": {"semver": "3.0.0", "vm": "0.2.0", "agent": "jtBrickTiles mesh test generator"},
    }
    return project, assets


def main(out_dir):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    for kind, name in (("host", "jtMesh-host-test.sb3"), ("peer", "jtMesh-peer-test.sb3")):
        project, assets = build(kind)
        with zipfile.ZipFile(out / name, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("project.json", json.dumps(project, ensure_ascii=False))
            for filename, body in assets.items():
                archive.writestr(filename, body)
        print(out / name)


if __name__ == "__main__":
    main(sys.argv[1])
