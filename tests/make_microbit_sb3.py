"""Generate a Scratch 3 project that exercises jtV2micro:bit: buttons, bearing and calibration."""
import hashlib
import importlib.util
import json
import sys
import zipfile
from pathlib import Path

# reuse the block builder of the Mesh test projects, without leaving __pycache__ in tests
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("make_mesh_sb3", Path(__file__).with_name("make_mesh_sb3.py"))
_mesh = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mesh)
Blocks, text, number, slot, svg_costume = _mesh.Blocks, _mesh.text, _mesh.number, _mesh.slot, _mesh.svg_costume

NAME = "jtV2microbit-test.sb3"


def build():
    assets = {}
    count_a, count_b = ("countA", "var-countA"), ("countB", "var-countB")

    stage_svg = (b'<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360">'
                 b'<rect width="480" height="360" fill="#ffffff"/></svg>')
    stage_md5 = hashlib.md5(stage_svg).hexdigest()
    assets[f"{stage_md5}.svg"] = stage_svg

    b = Blocks("microbit-")

    # green flag: ask for the five-letter name, connect, reset the counters, then show the state
    def connect_with_answer(parent):
        answer = b.reporter("sensing_answer")
        connect = b.add("jtv2microbit_connect", {"NAME": slot(answer, "pogot")}, parent=parent)
        b.adopt(connect, answer)
        return connect

    def status_loop(parent):
        loop = b.add("control_forever", parent=parent)
        bearing = b.reporter("jtv2microbit_getBearing")
        response = b.reporter("jtv2microbit_lastResponse")
        left = b.reporter("operator_join", {"STRING1": text("方角: "), "STRING2": slot(bearing)})
        right = b.reporter("operator_join", {"STRING1": text(" / 返答: "), "STRING2": slot(response)})
        whole = b.reporter("operator_join", {"STRING1": slot(left), "STRING2": slot(right)})
        say = b.add("looks_say", {"MESSAGE": slot(whole)}, parent=loop)
        b.adopt(left, bearing)
        b.adopt(right, response)
        b.adopt(whole, left, right)
        b.adopt(say, whole)
        b.blocks[loop]["inputs"]["SUBSTACK"] = [2, say]
        return loop

    ask = ("sensing_askandwait", {"QUESTION": text("micro:bitの名前（5文字）を入力してください")})
    b.script((20, 20), ("event_whenflagclicked",), [
        ("data_setvariableto", {"VALUE": text("0")}, {"VARIABLE": list(count_a)}),
        ("data_setvariableto", {"VALUE": text("0")}, {"VARIABLE": list(count_b)}),
        ask, connect_with_answer, status_loop,
    ])

    # each press counts up, to compare with the number of presses
    b.script((20, 330), ("jtv2microbit_whenButtonPressed", None, {"BUTTON": ["A", None]}), [
        ("data_changevariableby", {"VALUE": number(1)}, {"VARIABLE": list(count_a)}),
    ])
    b.script((20, 430), ("jtv2microbit_whenButtonPressed", None, {"BUTTON": ["B", None]}), [
        ("data_changevariableby", {"VALUE": number(1)}, {"VARIABLE": list(count_b)}),
    ])

    # k tells whether the compass is calibrated, for two seconds
    def say_calibrated(parent):
        calibrated = b.reporter("jtv2microbit_isCompassCalibrated")
        message = b.reporter("operator_join", {"STRING1": text("校正されている: "), "STRING2": slot(calibrated)})
        say = b.add("looks_sayforsecs", {"MESSAGE": slot(message), "SECS": number(2)}, parent=parent)
        b.adopt(message, calibrated)
        b.adopt(say, message)
        return say

    b.script((320, 660), ("event_whenkeypressed", None, {"KEY_OPTION": ["k", None]}), [say_calibrated])

    # keys: c calibrates the compass, r resets the counters, d disconnects
    b.script((320, 330), ("event_whenkeypressed", None, {"KEY_OPTION": ["c", None]}),
             [("jtv2microbit_calibrateCompass",)])
    b.script((320, 430), ("event_whenkeypressed", None, {"KEY_OPTION": ["r", None]}), [
        ("data_setvariableto", {"VALUE": text("0")}, {"VARIABLE": list(count_a)}),
        ("data_setvariableto", {"VALUE": text("0")}, {"VARIABLE": list(count_b)}),
    ])
    b.script((320, 560), ("event_whenkeypressed", None, {"KEY_OPTION": ["d", None]}),
             [("jtv2microbit_disconnect",)])

    meta, body = svg_costume("micro:bit", "#4c97ff")
    assets[meta["md5ext"]] = body

    def monitor(monitor_id, opcode, params, y):
        return {"id": monitor_id, "mode": "default", "opcode": opcode, "params": params,
                "spriteName": None, "value": 0, "width": 0, "height": 0, "x": 5, "y": y,
                "visible": True, "sliderMin": 0, "sliderMax": 100, "isDiscrete": True}

    project = {
        "targets": [
            {"isStage": True, "name": "Stage",
             "variables": {count_a[1]: [count_a[0], 0], count_b[1]: [count_b[0], 0]}, "lists": {},
             "broadcasts": {}, "blocks": {}, "comments": {}, "currentCostume": 0,
             "costumes": [{"name": "backdrop", "dataFormat": "svg", "assetId": stage_md5,
                           "md5ext": f"{stage_md5}.svg", "rotationCenterX": 240, "rotationCenterY": 180}],
             "sounds": [], "volume": 100, "layerOrder": 0, "tempo": 60, "videoTransparency": 50,
             "videoState": "on", "textToSpeechLanguage": None},
            {"isStage": False, "name": "micro:bit", "variables": {}, "lists": {}, "broadcasts": {},
             "blocks": b.blocks, "comments": {}, "currentCostume": 0, "costumes": [meta], "sounds": [],
             "volume": 100, "layerOrder": 1, "visible": True, "x": -60, "y": -40, "size": 100,
             "direction": 90, "draggable": False, "rotationStyle": "all around"},
        ],
        "monitors": [
            monitor(count_a[1], "data_variable", {"VARIABLE": count_a[0]}, 5),
            monitor(count_b[1], "data_variable", {"VARIABLE": count_b[0]}, 32),
            monitor("jtv2microbit_getBearing", "jtv2microbit_getBearing", {}, 59),
        ],
        "extensions": ["jtv2microbit"],
        "meta": {"semver": "3.0.0", "vm": "0.2.0", "agent": "jtBrickTiles micro:bit test generator"},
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
