"""Generate a Scratch 3 project that checks every block of micro:bit (UART) on a micro:bit V1 or V2.

The micro:bit runs the shipped program (microbit/jtbricktiles-uart-v1.hex or -v2.hex).
Values are shown in the monitors; hats, key actions and new responses are appended to
the list "記録" in the order they happen. The blocks that only a V2 has are read only on a V2;
on a V1, their keys show the extension's answer ("V2だけ") in the log.
"""
import hashlib
import importlib.util
import json
import sys
import zipfile
from pathlib import Path

# reuse the project builder of the micro:bit (GATT) check, without leaving __pycache__ in tests
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("make_microbit_gatt_sb3",
                                               Path(__file__).with_name("make_microbit_gatt_sb3.py"))
_gatt = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_gatt)
svg_costume = _gatt.svg_costume

NAME = "jtmicrobituart-check.sb3"
EXT = "jtmicrobituart"

# gestures in the order of the extension menu; the last three are V2 only
GESTURES = [
    ("shake", "ゆさぶられた"), ("logoUp", "ロゴが上になった"), ("logoDown", "ロゴが下になった"),
    ("screenUp", "画面が上になった"), ("screenDown", "画面が下になった"), ("tiltLeft", "左に傾けた"),
    ("tiltRight", "右に傾けた"), ("freeFall", "落とした"), ("3g", "3Gの力がかかった"),
    ("6g", "6Gの力がかかった"), ("8g", "8Gの力がかかった"),
]

# values that a key steps through, one per press
CYCLES = {
    # a V1 shows the first 20 characters and a V2 the first 50; other characters become "?"
    "文字": ["Hello!", "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyz", "日本語"],
    "数": ["-12.5", "7", "1234"],
    "アイコン": ["heart", "yes", "no", "happy", "sad", "surprised"],
    "矢印": ["N", "NE", "E", "SE", "S", "SW", "W", "NW"],
    "棒グラフ": ["0", "256", "512", "768", "1023"],
    "明るさ": ["32", "128", "255"],
    "範囲": ["1", "2", "4", "8"],
    "音量": ["32", "128", "255"],
    "テンポ": ["240", "60", "120"],
    "メロディー": [str(index) for index in range(20)],
    "効果音": [str(index) for index in range(10)],
    "アナログ": ["1023", "256", "32", "0"],
    "角度": ["0", "90", "180"],
    "パルス幅": ["500", "1500", "2500"],
    "プル": ["1", "2", "0"],
    "スピーカー": ["off", "on"],
}

# monitored variables in two columns, top to bottom; the long values are in the second column
COLUMNS = [
    ["接続", "種類", "明るさ", "(2,2)点灯", "ボタンA", "ボタンB", "どれか", "画面が上", "ピッチ", "ロール",
     "温度", "読み取り", "端子読み取り"],
    ["明るさセンサー", "音の大きさ", "ロゴ", "タッチ", "方角", "P1デジタル", "P2アナログ",
     "加速度", "磁力"],
]
OTHER_VARIABLES = ["名前", "今の返答", "前の返答"]

HELP = """micro:bit (UART) の確認（V1・V2、配布するhexのまま）
緑の旗：名前を聞いて接続する（値の読み取りは m、端子の読み取りは j で始める）
表示：1 文字（Hello!→62文字→日本語）  2 数（-12.5→7→1234）  3 アイコン（順に）
  4 矢印（順に）  5 LEDの模様  6 表示を消す  7/8/9 (2,2)を点灯/消灯/反転
  0 棒グラフ（0→256→512→768→1023、最大1023）  b 明るさ（32→128→255）
  f 流す間隔50ミリ秒で文字  l 300ミリ秒で文字
センサー：a 加速度センサーの範囲（1G→2G→4G→8G）  c コンパスを校正する（V2）
音（V2）：s 音を鳴らす（ド、休み、ミ）  z 鳴らし続ける（ラ）  x すべての音を止める
  u 音量（32→128→255）  i テンポ（240→60→120）  y メロディー（順に）
  k 効果音（順に）  h 内蔵スピーカー（オフ→オン）
端子（P0に出力、P1・P2を読む）：q デジタル1  w デジタル0
  e アナログ（1023→256→32→0）  p 周期0.2秒  o 周期20ミリ秒
  v サーボ（0→90→180）  n パルス幅（500→1500→2500µs）
  t P1のプル（プルアップ→プルダウン→なし）
その他：m 値の読み取りのオン/オフ  j 端子の読み取りのオン/オフ
  d 切断  g 再接続  r 記録を消す
加速度・磁力は「x y z 大きさ」、タッチは「P0 P1 P2」（1がタッチ）
V1は、明るさセンサー・音の大きさ・ロゴ・タッチ・方角・磁力・音がなく、
  ロゴと端子のタッチと3G・6G・8Gのハットは動かない
端子のタッチを試すときは、端子の読み取り（j）をオフにする
  （同じ端子を読むと、タッチの検出が切り替わるため）"""


class UartProject(_gatt.Project):
    """The builder of the GATT check, with the cycle lists of this project."""

    def first_of(self, name):
        return self.block("data_itemoflist", {"INDEX": self.num(1)}, {"LIST": self.list(name)})

    def field_choice(self, name, make):
        """Run make(value) for the first value of a cycle list, for a menu that takes no reporter."""
        steps = []
        for value in CYCLES[name]:
            same = self.block("operator_equals", {"OPERAND1": self.txt(self.first_of(name)),
                                                  "OPERAND2": self.txt(value)})
            steps.append(self.block("control_if", {"CONDITION": self.cond(same),
                                                   "SUBSTACK": self.sub([make(value)])}))
        return steps


def build():
    p = UartProject(EXT)
    for column in COLUMNS:
        for name in column:
            p.var(name)
    for name in OTHER_VARIABLES:
        p.var(name)
    p.list("記録")
    for name, items in CYCLES.items():
        p.list(name, items)

    def is_on(name):
        return p.block("operator_equals", {"OPERAND1": p.txt(p.get(name)), "OPERAND2": p.txt("オン")})

    def is_v2():
        return p.block("operator_equals", {"OPERAND1": p.txt(p.get("種類")), "OPERAND2": p.txt("V2")})

    def joined(*values):
        """Join values with spaces between them."""
        result = values[-1]
        for value in reversed(values[:-1]):
            result = p.join(value, p.join(" ", result))
        return result

    # green flag: ask for the name and connect; reading starts with the m and j keys
    # the values are cleared, so that the values that a V1 lacks stay empty
    connect = p.ext("connect", {"NAME": p.txt(p.get("名前"))})
    switches = ["読み取り", "端子読み取り"]
    p.script((20, 20), p.block("event_whenflagclicked"), [
        p.block("data_deletealloflist", fields={"LIST": p.list("記録")}),
        p.set("前の返答", ""),
        *[p.set(name, "") for column in COLUMNS for name in column if name not in switches],
        *[p.set(name, "オフ") for name in switches],
        p.block("sensing_askandwait", {"QUESTION": p.txt("micro:bitの名前（5文字）を入力してください")}),
        p.set("名前", p.block("sensing_answer")),
        p.log(p.join("接続: ", p.get("名前"))),
        connect,
    ])

    # green flag: read the values while reading is on, and log each new response
    def axes(opcode, menu_name):
        return joined(*[p.ext(opcode, {"AXIS": p.menu(menu_name, axis)}) for axis in ("x", "y", "z", "s")])

    # the connection and the version are kept by the extension, so they are shown even while reading is off
    status = [
        p.set("接続", p.ext("isConnected")),
        p.set("種類", p.ext("getVersion")),
    ]
    reads = [
        p.set("明るさ", p.ext("getBrightness")),
        p.set("(2,2)点灯", p.ext("isLit", {"X": p.num(2), "Y": p.num(2)})),
        p.set("ボタンA", p.ext("isButtonPressed", {"BUTTON": p.menu("buttons", "A")})),
        p.set("ボタンB", p.ext("isButtonPressed", {"BUTTON": p.menu("buttons", "B")})),
        p.set("どれか", p.ext("isButtonPressed", {"BUTTON": p.menu("buttons", "any")})),
        p.set("画面が上", p.ext("isGesture", {"GESTURE": p.menu("gestures", "screenUp")})),
        p.set("ピッチ", p.ext("getRotation", {"ROTATION": p.menu("rotations", "pitch")})),
        p.set("ロール", p.ext("getRotation", {"ROTATION": p.menu("rotations", "roll")})),
        p.set("温度", p.ext("getTemperature")),
        p.set("加速度", axes("getAcceleration", "axes")),
    ]
    touches = joined(*[p.ext("isPinTouched", {"PIN": p.menu("touchPins", pin)}) for pin in ("0", "1", "2")])
    reads_v2 = [
        p.set("明るさセンサー", p.ext("getLightLevel")),
        p.set("音の大きさ", p.ext("getSoundLevel")),
        p.set("ロゴ", p.ext("isLogoTouched")),
        p.set("タッチ", touches),
        p.set("方角", p.ext("getBearing")),
        p.set("磁力", axes("getMagneticForce", "axes")),
    ]
    reads.append(p.block("control_if", {"CONDITION": p.cond(is_v2()), "SUBSTACK": p.sub(reads_v2)}))
    pin_reads = [
        p.set("P1デジタル", p.ext("digitalRead", {"PIN": p.menu("digitalPins", "1")})),
        p.set("P2アナログ", p.ext("analogRead", {"PIN": p.menu("analogPins", "2")})),
    ]
    changed = p.block("operator_not", {"OPERAND": p.cond(p.block(
        "operator_equals", {"OPERAND1": p.txt(p.get("今の返答")), "OPERAND2": p.txt(p.get("前の返答"))}))})
    loop_body = [
        *status,
        p.block("control_if", {"CONDITION": p.cond(is_on("読み取り")), "SUBSTACK": p.sub(reads)}),
        p.block("control_if", {"CONDITION": p.cond(is_on("端子読み取り")), "SUBSTACK": p.sub(pin_reads)}),
        p.set("今の返答", p.ext("lastResponse")),
        p.block("control_if", {"CONDITION": p.cond(changed), "SUBSTACK": p.sub([
            p.log(p.join("返答: ", p.get("今の返答"))),
            p.set("前の返答", p.get("今の返答")),
        ])}),
        p.block("control_wait", {"DURATION": p.num(0.1)}),
    ]
    p.script((20, 380), p.block("event_whenflagclicked"),
             [p.block("control_forever", {"SUBSTACK": p.sub(loop_body)})])

    # hats: buttons, gestures, the logo and the pin touches
    y = 20
    for value, text in (("A", "A"), ("B", "B"), ("AB", "A+B"), ("any", "どれか")):
        p.script((520, y), p.ext("whenButtonPressed", fields={"BUTTON": [value, None]}),
                 [p.log(f"ボタン {text} のハット")])
        y += 90
    for value, text in GESTURES:
        p.script((520, y), p.ext("whenGesture", fields={"GESTURE": [value, None]}),
                 [p.log(f"ハット: {text}")])
        y += 90
    p.script((520, y), p.ext("whenLogoTouched"), [p.log("ハット: ロゴがタッチされた")])
    y += 90
    for pin in ("0", "1", "2"):
        p.script((520, y), p.ext("whenPinTouched", fields={"PIN": [pin, None]}),
                 [p.log(f"ハット: P{pin} がタッチされた")])
        y += 90

    # keys: each logs what it does, then runs the blocks; placed in three columns
    place = {"x": 900, "y": 20}

    def on_key(key, label, steps):
        """label is a text or a reporter block id; steps run after it is logged."""
        steps = [p.log(label)] + steps
        p.script((place["x"], place["y"]), p.key(key), steps)
        place["y"] += 70 + 40 * len(steps)

    def cycled(key, name, label, make):
        """A key that runs make(value block) with the next value of a cycle list."""
        on_key(key, p.join(label, p.first_of(name)), [make(p.first_of(name))] + p.rotate(name))

    def chosen(key, name, label, make):
        """Like cycled, for a menu that takes no reporter: make(value) gets a literal value."""
        on_key(key, p.join(label, p.first_of(name)), p.field_choice(name, make) + p.rotate(name))

    def pin0(menu_name):
        return p.menu(menu_name, "0")

    cycled("1", "文字", "→ 文字 ", lambda v: p.ext("displayText", {"TEXT": p.txt(v)}))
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
    cycled("b", "明るさ", "→ 明るさ ", lambda v: p.ext("setBrightness", {"BRIGHTNESS": p.num(v)}))
    for key, interval, text in (("f", 50, "FAST 12345"), ("l", 300, "SLOW 12345")):
        on_key(key, f"→ 間隔{interval}ミリ秒で文字", [p.ext("setScrollInterval", {"MS": p.num(interval)}),
                                                 p.ext("displayText", {"TEXT": p.txt(text)})])
    cycled("a", "範囲", "→ 加速度センサーの範囲 ",
           lambda v: p.ext("setAccelerometerRange", {"RANGE": p.menu("ranges", v)}))
    on_key("c", "→ コンパスを校正する", [p.ext("calibrateCompass")])

    place.update(x=1300, y=20)

    def note(value):
        return p.shadow("note", "NOTE", value)

    on_key("s", "→ 音を鳴らす（ド、休み、ミ）", [
        p.ext("playTone", {"NOTE": note("60"), "MS": p.num(500)}),
        p.ext("rest", {"MS": p.num(500)}),
        p.ext("playTone", {"NOTE": note("64"), "MS": p.num(500)}),
    ])
    on_key("z", "→ 鳴らし続ける（ラ）", [p.ext("ringTone", {"NOTE": note("69")})])
    on_key("x", "→ すべての音を止める", [p.ext("stopAllSounds")])
    cycled("u", "音量", "→ 音量 ", lambda v: p.ext("setVolume", {"VOLUME": p.num(v)}))
    cycled("i", "テンポ", "→ テンポ ", lambda v: p.ext("setTempo", {"BPM": p.num(v)}))
    cycled("y", "メロディー", "→ メロディー ", lambda v: p.ext("startMelody", {"MELODY": p.menu("melodies", v)}))
    cycled("k", "効果音", "→ 効果音 ", lambda v: p.ext("playSound", {"SOUND": p.menu("sounds", v)}))
    chosen("h", "スピーカー", "→ 内蔵スピーカー ",
           lambda v: p.ext("setSpeaker", fields={"STATE": [v, None]}))

    place.update(x=1700, y=20)
    for key, value in (("q", "1"), ("w", "0")):
        on_key(key, f"→ P0 デジタル {value}",
               [p.ext("digitalWrite", {"PIN": pin0("digitalPins"), "VALUE": p.menu("digitalValues", value)})])
    cycled("e", "アナログ", "→ P0 アナログ ",
           lambda v: p.ext("analogWrite", {"PIN": pin0("analogPins"), "VALUE": p.num(v)}))
    for key, period in (("p", 200000), ("o", 20000)):
        on_key(key, f"→ P0 周期 {period}µs",
               [p.ext("analogSetPeriod", {"PIN": pin0("analogPins"), "PERIOD": p.num(period)})])
    cycled("v", "角度", "→ P0 サーボ ",
           lambda v: p.ext("servoWrite", {"PIN": pin0("analogPins"), "ANGLE": p.num(v)}))
    cycled("n", "パルス幅", "→ P0 パルス幅 ",
           lambda v: p.ext("servoSetPulse", {"PIN": pin0("analogPins"), "MICROS": p.num(v)}))
    chosen("t", "プル", "→ P1 プル（1 上げる、2 下げる、0 なし） ",
           lambda v: p.ext("setPull", {"PIN": p.menu("digitalPins", "1")}, {"PULL": [v, None]}))

    def toggle(name):
        return p.block("control_if_else", {
            "CONDITION": p.cond(is_on(name)),
            "SUBSTACK": p.sub([p.set(name, "オフ")]),
            "SUBSTACK2": p.sub([p.set(name, "オン")]),
        })

    on_key("m", "→ 値の読み取りの切り替え", [toggle("読み取り")])
    on_key("j", "→ 端子の読み取りの切り替え", [toggle("端子読み取り")])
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
    for column, x in zip(COLUMNS, (5, 140)):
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
             "comments": {"help": {"blockId": None, "x": 20, "y": 860, "width": 520, "height": 520,
                                   "minimized": False, "text": HELP}},
             "currentCostume": 0, "costumes": [meta], "sounds": [], "volume": 100, "layerOrder": 1,
             "visible": False, "x": 0, "y": 0, "size": 100, "direction": 90, "draggable": False,
             "rotationStyle": "all around"},
        ],
        "monitors": monitors,
        "extensions": [EXT],
        "meta": {"semver": "3.0.0", "vm": "0.2.0", "agent": "jtBrickTiles micro:bit (UART) check generator"},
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
