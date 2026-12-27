import importlib.util
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]
FOLDER = ROOT / "microbit/jtbricktiles-uart"


def load_make_v1():
    spec = importlib.util.spec_from_file_location("make_v1", FOLDER / "make_v1.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class MakeV1Tests(unittest.TestCase):
    def setUp(self):
        self.make_v1 = load_make_v1().make_v1

    def test_main_v1_is_made_from_the_current_main(self):
        main = (FOLDER / "main.ts").read_text(encoding="utf-8")
        main_v1 = (FOLDER / "main-v1.ts").read_text(encoding="utf-8")
        self.assertEqual(main_v1, self.make_v1(main), "run python3 make_v1.py in microbit/jtbricktiles-uart")

    def test_removes_v2_blocks_and_unmarks_v1_lines(self):
        source = "a\n// V2 BEGIN\nb\n    // V2 END\n//V1     c\n"
        self.assertTrue(self.make_v1(source).endswith("a\n    c\n"))

    def test_rejects_unbalanced_marks(self):
        for source in ["// V2 BEGIN\n", "// V2 END\n", "// V2 BEGIN\n// V2 BEGIN\n// V2 END\n"]:
            with self.subTest(source=source), self.assertRaises(ValueError):
                self.make_v1(source)


if __name__ == "__main__":
    unittest.main()
