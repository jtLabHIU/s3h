"""Generate a Scratch 3 project that checks every block of micro:bit (GATT) on a micro:bit V2.

The micro:bit runs the check program in microbit/jtbricktiles-gatt-check, which starts all the
standard Bluetooth services and sends its own readings as events (9000-9006, the readings on request 9007).
Values are shown in the monitors; hats, events, key actions and new responses are
appended to the list "記録" in the order they happen.
"""
import hashlib
import importlib.util
import json
import sys
import zipfile
from pathlib import Path

# reuse the costume of the Mesh test projects, without leaving __pycache__ in tests
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("make_mesh_sb3", Path(__file__).with_name("make_mesh_sb3.py"))
_mesh = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mesh)
svg_costume = _mesh.svg_costume

NAME = "jtV2microbit-gatt-check.sb3"
EXT = "jtv2microbit"

# gestures in the order of the extension menu; the check program sends their number (1-8) as event 9003
GESTURES = [
    ("shake", "ゆさぶられた"), ("logoUp", "ロゴが上になった"), ("logoDown", "ロゴが下になった"),
    ("screenUp", "画面が上になった"), ("screenDown", "画面が下になった"), ("tiltLeft", "左に傾けた"),
    ("tiltRight", "右に傾けた"), ("freeFall", "落とした"),
]

# values that a key steps through, one per press
CYCLES = {
    "数": ["-12.5", "7", "1234"],
    "アイコン": ["heart", "yes", "no", "happy", "sad", "surprised"],
    "矢印": ["N", "NE", "E", "SE", "S", "SW", "W", "NW"],
    "棒グラフ": ["0", "256", "512", "768", "1023"],
    "アナログ": ["1023", "256", "32", "0"],
    "角度": ["0", "90", "180"],
}

# monitored variables in two columns, top to bottom
COLUMNS = [
    ["接続", "種類", "校正済み", "方角", "磁力x", "磁力y", "磁力z", "温度", "温度(mb)",
     "ボタンA", "ボタンB", "(2,2)点灯", "P1デジタル"],
    ["加速度x", "加速度y", "加速度z", "加速度の大きさ", "ピッチ", "ピッチ(mb)", "ロール", "ロール(mb)",
     "ロゴ回数", "P2アナログ", "読み取り", "送った値"],
]
OTHER_VARIABLES = ["名前", "今の返答", "前の返答"]

HELP = """micro:bit (GATT) の確認（V2、microbit/jtbricktiles-gatt-check のプログラム）
緑の旗：名前を聞いて接続する（値の読み取りは m で始める）
表示：1 文字  2 数（-12.5→7→1234）  3 アイコン（順に）  4 矢印（順に）
  5 LEDの模様  6 表示を消す  7/8/9 (2,2)を点灯/消灯/反転
  0 棒グラフ（0→256→512→768→1023、最大1023）
  f 流す間隔50ミリ秒で文字  l 300ミリ秒で文字
コンパス：c 校正する
端子（P0に出力、P1・P2を読む）：q デジタル1  w デジタル0
  e アナログ（1023→256→32→0）  p 周期0.2秒  o 周期20ミリ秒  v サーボ（0→90→180）
イベント：n 9001を送る（9000で値+1が返る）
  t 9007を送る（9004/9005/9006 でmicro:bitのピッチ/ロール/温度が届き、記録に拡張の値と並べて出る）
  ロゴに触れると、9002 で回数が届く
  micro:bitのジェスチャーは 9003 で届き、記録に「micro:bit:」で出る
その他：m 読み取りのオン/オフ  d 切断  g 再接続  r 記録を消す
(mb) はmicro:bit自身の値（イベントの値から1000を引いたもの）"""


class Project:
    """Build one sprite's blocks with readable ids and the stage's variables and lists."""

    def __init__(self, ext=EXT):
        self.extension = ext
        self.blocks = {}
        self.count = 0
        self.variables = {}
        self.lists = {}

    def _id(self, kind):
        self.count += 1
        return f"{kind}-{self.count}"

    def var(self, name):
        if name not in self.variables:
            self.variables[name] = f"var-{len(self.variables) + 1}"
        return [name, self.variables[name]]

    def list(self, name, items=()):
        if name not in self.lists:
            self.lists[name] = (f"list-{len(self.lists) + 1}", list(items))
        return [name, self.lists[name][0]]

    def block(self, opcode, inputs=None, fields=None, shadow=False):
        """Add a block; each input is an encoder (see num, txt, menu, cond, sub) called with the block id."""
        block_id = self._id("b")
        self.blocks[block_id] = {"opcode": opcode, "next": None, "parent": None, "inputs": {},
                                 "fields": fields or {}, "shadow": shadow, "topLevel": False}
        for name, encode in (inputs or {}).items():
            self.blocks[block_id]["inputs"][name] = encode(block_id)
        return block_id

    def chain(self, parent, steps):
        """Link step blocks after parent (or as the first of a C block's substack); return the first."""
        previous = None
        for step in steps:
            if previous is None:
                self.blocks[step]["parent"] = parent
            else:
                self.blocks[step]["parent"] = previous
                self.blocks[previous]["next"] = step
            previous = step
        return steps[0] if steps else None

    def script(self, top, hat, steps):
        self.blocks[hat]["topLevel"] = True
        self.blocks[hat]["x"], self.blocks[hat]["y"] = top
        first = self.chain(hat, steps)
        self.blocks[hat]["next"] = first

    # --- input encoders: a literal or a reporter block id ---

    def _value(self, value, primitive):
        def encode(parent):
            if value in self.blocks:
                self.blocks[value]["parent"] = parent
                return [3, value, [primitive, ""]]
            return [1, [primitive, str(value)]]
        return encode

    def num(self, value):
        return self._value(value, 4)

    def txt(self, value):
        return self._value(value, 10)

    def menu(self, name, value):
        """An extension menu input: a shadow menu block, covered by a reporter if value is a block id."""
        def encode(parent):
            default = "0" if value in self.blocks else str(value)
            shadow = self.block(f"{self.extension}_menu_{name}", fields={name: [default, None]}, shadow=True)
            self.blocks[shadow]["parent"] = parent
            if value in self.blocks:
                self.blocks[value]["parent"] = parent
                return [3, value, shadow]
            return [1, shadow]
        return encode

    def shadow(self, opcode, field, value):
        """An input that is a shadow block with one field, such as the LED matrix."""
        def encode(parent):
            shadow = self.block(opcode, fields={field: [value, None]}, shadow=True)
            self.blocks[shadow]["parent"] = parent
            return [1, shadow]
        return encode

    def cond(self, block_id):
        def encode(parent):
            self.blocks[block_id]["parent"] = parent
            return [2, block_id]
        return encode

    def sub(self, steps):
        def encode(parent):
            return [2, self.chain(parent, steps)]
        return encode

    # --- common blocks ---

    def ext(self, opcode, inputs=None, fields=None):
        return self.block(f"{self.extension}_{opcode}", inputs, fields)

    def get(self, name):
        return self.block("data_variable", fields={"VARIABLE": self.var(name)})

    def set(self, name, value):
        return self.block("data_setvariableto", {"VALUE": self.txt(value)}, {"VARIABLE": self.var(name)})

    def join(self, left, right):
        return self.block("operator_join", {"STRING1": self.txt(left), "STRING2": self.txt(right)})

    def log(self, value):
        return self.block("data_addtolist", {"ITEM": self.txt(value)}, {"LIST": self.list("記録")})

    def key(self, key):
        return self.block("event_whenkeypressed", fields={"KEY_OPTION": [key, None]})

    def first_of(self, name):
        return self.block("data_itemoflist", {"INDEX": self.num(1)}, {"LIST": self.list(name, CYCLES[name])})

    def rotate(self, name):
        """Move the first item of a cycle list to its end, so that the next press uses the next value."""
        return [
            self.block("data_addtolist", {"ITEM": self.txt(self.first_of(name))}, {"LIST": self.list(name)}),
            self.block("data_deleteoflist", {"INDEX": self.num(1)}, {"LIST": self.list(name)}),
        ]


def build():
    p = Project()
    for column in COLUMNS:
        for name in column:
            p.var(name)
    for name in OTHER_VARIABLES:
        p.var(name)
    p.list("記録")
    p.list("ジェスチャー名", [text for _, text in GESTURES])
    for name, items in CYCLES.items():
        p.list(name, items)

    # green flag: ask for the name and connect; reading starts with the m key
    connect = p.ext("connect", {"NAME": p.txt(p.get("名前"))})
    p.script((20, 20), p.block("event_whenflagclicked"), [
        p.block("data_deletealloflist", fields={"LIST": p.list("記録")}),
        p.set("送った値", "0"),
        p.set("ロゴ回数", "0"),
        p.set("前の返答", ""),
        p.set("読み取り", "オフ"),
        p.block("sensing_askandwait", {"QUESTION": p.txt("micro:bitの名前（5文字）を入力してください")}),
        p.set("名前", p.block("sensing_answer")),
        p.log(p.join("接続: ", p.get("名前"))),
        connect,
    ])

    # green flag: read every value while reading is on, and log each new response
    def reading_is_on():
        return p.block("operator_equals", {"OPERAND1": p.txt(p.get("読み取り")), "OPERAND2": p.txt("オン")})

    reads = [
        p.set("接続", p.ext("isConnected")),
        p.set("種類", p.ext("getVersion")),
        p.set("校正済み", p.ext("isCompassCalibrated")),
        p.set("方角", p.ext("getBearing")),
    ]
    for axis in ("x", "y", "z"):
        reads.append(p.set(f"磁力{axis}", p.ext("getMagneticForce", {"AXIS": p.menu("axes", axis)})))
    for axis in ("x", "y", "z"):
        reads.append(p.set(f"加速度{axis}", p.ext("getAcceleration", {"AXIS": p.menu("axes", axis)})))
    reads += [
        p.set("加速度の大きさ", p.ext("getAcceleration", {"AXIS": p.menu("axes", "strength")})),
        p.set("ピッチ", p.ext("getRotation", {"ROTATION": p.menu("rotations", "pitch")})),
        p.set("ロール", p.ext("getRotation", {"ROTATION": p.menu("rotations", "roll")})),
        p.set("温度", p.ext("getTemperature")),
        p.set("ボタンA", p.ext("isButtonPressed", {"BUTTON": p.menu("buttons", "A")})),
        p.set("ボタンB", p.ext("isButtonPressed", {"BUTTON": p.menu("buttons", "B")})),
        p.set("(2,2)点灯", p.ext("isLit", {"X": p.num(2), "Y": p.num(2)})),
        p.set("P1デジタル", p.ext("digitalRead", {"PIN": p.menu("pins", "1")})),
        p.set("P2アナログ", p.ext("analogRead", {"PIN": p.menu("pins", "2")})),
    ]
    changed = p.block("operator_not", {"OPERAND": p.cond(p.block(
        "operator_equals", {"OPERAND1": p.txt(p.get("今の返答")), "OPERAND2": p.txt(p.get("前の返答"))}))})
    loop_body = [
        p.block("control_if", {"CONDITION": p.cond(reading_is_on()), "SUBSTACK": p.sub(reads)}),
        p.set("今の返答", p.ext("lastResponse")),
        p.block("control_if", {"CONDITION": p.cond(changed), "SUBSTACK": p.sub([
            p.log(p.join("返答: ", p.get("今の返答"))),
            p.set("前の返答", p.get("今の返答")),
        ])}),
        p.block("control_wait", {"DURATION": p.num(0.1)}),
    ]
    p.script((20, 330), p.block("event_whenflagclicked"),
             [p.block("control_forever", {"SUBSTACK": p.sub(loop_body)})])

    # hats: buttons and gestures computed by the extension
    y = 20
    for value, text in (("A", "A"), ("B", "B"), ("AB", "A+B"), ("any", "どれか")):
        p.script((520, y), p.ext("whenButtonPressed", fields={"BUTTON": [value, None]}),
                 [p.log(f"ボタン {text} のハット")])
        y += 90
    for value, text in GESTURES:
        p.script((520, y), p.ext("whenGesture", fields={"GESTURE": [value, None]}),
                 [p.log(f"拡張: {text}")])
        y += 90

    # event hats: read the value in the first block, before another event hat can change it
    def event_hat(event_id, steps):
        nonlocal y
        p.script((520, y), p.ext("whenEventReceived", {"ID": p.num(event_id)}), steps)
        y += 110

    def event_value():
        return p.ext("getEventValue")

    def minus_offset():
        return p.block("operator_subtract", {"NUM1": p.num(event_value()), "NUM2": p.num(1000)})

    event_hat(9000, [p.log(p.join("受信 9000: ", event_value()))])
    event_hat(9002, [p.set("ロゴ回数", event_value())])
    gesture_name = p.block("data_itemoflist", {"INDEX": p.num(event_value())}, {"LIST": p.list("ジェスチャー名")})
    event_hat(9003, [p.log(p.join("micro:bit: ", gesture_name))])
    # the micro:bit's reading on a request (t), logged with the extension's value read on its arrival
    for event_id, name, label, reporter in (
            (9004, "ピッチ(mb)", "ピッチ", lambda: p.ext("getRotation", {"ROTATION": p.menu("rotations", "pitch")})),
            (9005, "ロール(mb)", "ロール", lambda: p.ext("getRotation", {"ROTATION": p.menu("rotations", "roll")})),
            (9006, "温度(mb)", "温度", lambda: p.ext("getTemperature"))):
        event_hat(event_id, [
            p.set(name, minus_offset()),
            p.log(p.join(f"{label} micro:bit: ", p.join(p.get(name), p.join(" / 拡張: ", reporter())))),
        ])

    # keys: each logs what it does, then runs the block; placed in two columns
    place = {"x": 900, "y": 20}

    def on_key(key, label, steps, before=()):
        """label is a text or a reporter block id; steps run after it is logged."""
        steps = list(before) + [p.log(label)] + steps
        p.script((place["x"], place["y"]), p.key(key), steps)
        place["y"] += 70 + 40 * len(steps)

    def cycled(key, name, label, make):
        """A key that runs make(value block) with the next value of a cycle list."""
        on_key(key, p.join(label, p.first_of(name)), [make(p.first_of(name))] + p.rotate(name))

    def pin0():
        return p.menu("pins", "0")

    on_key("1", "→ 文字 Hello!", [p.ext("displayText", {"TEXT": p.txt("Hello!")})])
    cycled("2", "数", "→ 数 ", lambda v: p.ext("displayNumber", {"NUM": p.num(v)}))
    cycled("3", "アイコン", "→ アイコン ", lambda v: p.ext("displayIcon", {"ICON": p.menu("icons", v)}))
    cycled("4", "矢印", "→ 矢印 ", lambda v: p.ext("displayArrow", {"ARROW": p.menu("arrows", v)}))
    on_key("5", "→ LEDの模様", [p.ext("displayMatrix", {"MATRIX": p.shadow("matrix", "MATRIX",
                                                                         "0101010101100010101000100")})])
    on_key("6", "→ 表示を消す", [p.ext("displayClear")])
    for key, opcode, text in (("7", "plot", "点灯"), ("8", "unplot", "消灯"), ("9", "toggle", "反転")):
        on_key(key, f"→ (2,2)を{text}", [p.ext(opcode, {"X": p.num(2), "Y": p.num(2)})])
    cycled("0", "棒グラフ", "→ 棒グラフ ",
           lambda v: p.ext("plotBarGraph", {"VALUE": p.num(v), "HIGH": p.num(1023)}))
    for key, interval, text in (("f", 50, "FAST 12345"), ("l", 300, "SLOW 12345")):
        on_key(key, f"→ 間隔{interval}ミリ秒で文字", [p.ext("setScrollInterval", {"MS": p.num(interval)}),
                                                 p.ext("displayText", {"TEXT": p.txt(text)})])
    on_key("c", "→ コンパスを校正する", [p.ext("calibrateCompass")])

    place.update(x=1300, y=20)
    for key, value in (("q", "1"), ("w", "0")):
        on_key(key, f"→ P0 デジタル {value}",
               [p.ext("digitalWrite", {"PIN": pin0(), "VALUE": p.menu("digitalValues", value)})])
    cycled("e", "アナログ", "→ P0 アナログ ",
           lambda v: p.ext("analogWrite", {"PIN": pin0(), "VALUE": p.num(v)}))
    for key, period in (("p", 200000), ("o", 20000)):
        on_key(key, f"→ P0 周期 {period}µs",
               [p.ext("analogSetPeriod", {"PIN": pin0(), "PERIOD": p.num(period)})])
    cycled("v", "角度", "→ P0 サーボ ",
           lambda v: p.ext("servoWrite", {"PIN": pin0(), "ANGLE": p.num(v)}))
    # count up before the log, so that the log shows the value sent
    on_key("n", p.join("送信 9001: ", p.get("送った値")), [
        p.ext("sendEvent", {"ID": p.num(9001), "VALUE": p.num(p.get("送った値"))}),
    ], before=[p.block("data_changevariableby", {"VALUE": p.num(1)}, {"VARIABLE": p.var("送った値")})])
    on_key("t", "→ micro:bitの値を問い合わせる", [p.ext("sendEvent", {"ID": p.num(9007), "VALUE": p.num(0)})])
    toggled = p.block("control_if_else", {
        "CONDITION": p.cond(reading_is_on()),
        "SUBSTACK": p.sub([p.set("読み取り", "オフ")]),
        "SUBSTACK2": p.sub([p.set("読み取り", "オン")]),
    })
    on_key("m", "→ 読み取りの切り替え", [toggled])
    on_key("d", "→ 切断", [p.ext("disconnect")])
    on_key("g", "→ 再接続", [p.ext("connect", {"NAME": p.txt(p.get("名前"))})])
    on_key("r", "→ 記録を消す", [p.block("data_deletealloflist", fields={"LIST": p.list("記録")})])

    assets = {}
    stage_svg = (b'<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360">'
                 b'<rect width="480" height="360" fill="#ffffff"/></svg>')
    stage_md5 = hashlib.md5(stage_svg).hexdigest()
    assets[f"{stage_md5}.svg"] = stage_svg
    meta, body = svg_costume("micro:bit", "#4c97ff")
    assets[meta["md5ext"]] = body

    def monitor(name, x, y):
        return {"id": p.variables[name], "mode": "default", "opcode": "data_variable",
                "params": {"VARIABLE": name}, "spriteName": None, "value": 0, "width": 0, "height": 0,
                "x": x, "y": y, "visible": True, "sliderMin": 0, "sliderMax": 100, "isDiscrete": True}

    monitors = []
    for column, x in zip(COLUMNS, (5, 165)):
        for row, name in enumerate(column):
            monitors.append(monitor(name, x, 5 + row * 27))
    log_name, (log_id, _) = "記録", p.lists["記録"]
    monitors.append({"id": log_id, "mode": "list", "opcode": "data_listcontents",
                     "params": {"LIST": log_name}, "spriteName": None, "value": [], "width": 150,
                     "height": 350, "x": 325, "y": 5, "visible": True})

    project = {
        "targets": [
            {"isStage": True, "name": "Stage",
             "variables": {var_id: [name, 0] for name, var_id in p.variables.items()},
             "lists": {list_id: [name, items] for name, (list_id, items) in p.lists.items()},
             "broadcasts": {}, "blocks": {}, "comments": {}, "currentCostume": 0,
             "costumes": [{"name": "backdrop", "dataFormat": "svg", "assetId": stage_md5,
                           "md5ext": f"{stage_md5}.svg", "rotationCenterX": 240, "rotationCenterY": 180}],
             "sounds": [], "volume": 100, "layerOrder": 0, "tempo": 60, "videoTransparency": 50,
             "videoState": "on", "textToSpeechLanguage": None},
            {"isStage": False, "name": "micro:bit", "variables": {}, "lists": {}, "broadcasts": {},
             "blocks": p.blocks,
             "comments": {"help": {"blockId": None, "x": 20, "y": 760, "width": 480, "height": 420,
                                   "minimized": False, "text": HELP}},
             "currentCostume": 0, "costumes": [meta], "sounds": [], "volume": 100, "layerOrder": 1,
             "visible": False, "x": 0, "y": 0, "size": 100, "direction": 90, "draggable": False,
             "rotationStyle": "all around"},
        ],
        "monitors": monitors,
        "extensions": [EXT],
        "meta": {"semver": "3.0.0", "vm": "0.2.0", "agent": "jtBrickTiles micro:bit (GATT) check generator"},
    }
    return project, assets


def main(out_dir):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    project, assets = build()
    with zipfile.ZipFile(out / NAME, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("project.json", json.dumps(project, ensure_ascii=False))
        for filename, body in assets.items():
            archive.writestr(filename, body)
    print(out / NAME)


if __name__ == "__main__":
    main(sys.argv[1])
