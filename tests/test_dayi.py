# -*- coding: utf-8 -*-
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dayi as D  # noqa: E402


class DayiTests(unittest.TestCase):
    def test_class_score_order(self):
        sc = D.class_score
        self.assertGreater(sc("grup1"), sc("grup3"))
        self.assertGreater(sc("kv"), sc("sartli5"))
        self.assertEqual(sc("maiden"), sc("sartli1"))
        self.assertGreater(sc("handikap24"), sc("sartli4"))
        self.assertGreater(sc("sartli2"), sc("satis"))

    def test_signals(self):
        race = {"class_key": "maiden", "surface": "Çim"}
        h = {"jockey": "V.ABİŞ", "jockey_stats": {"elite": True, "recent": {"form": True}},
             "hp_weight": {"flag": {"type": "light", "kg": -2.0}}}
        karne = {"class_breakdown": [{"key": "sartli3", "label": "Şartlı 3", "best_pos": 2, "last_date": "01.10.2026"}],
                 "surface_pref": {"Çim": {"verdict": "loves"}}}
        pos, neg = D.horse_signals(race, h, karne, {"form": "Formda", "last3": [1, 2, 3]})
        keys = [k for k, _ in pos]
        self.assertEqual(keys, ["class", "form", "jockey", "jockey_form", "weight", "surface"])
        self.assertIn("çimi sever", dict(pos)["surface"])
        self.assertEqual(neg, [])

    def test_class_up_negative(self):
        race = {"class_key": "grup2", "surface": "Kum"}
        karne = {"class_breakdown": [{"key": "sartli4", "label": "Şartlı 4", "best_pos": 1}]}
        pos, neg = D.horse_signals(race, {"jockey": "X"}, karne, None)
        self.assertEqual([k for k, _ in neg], ["class_up"])


if __name__ == "__main__":
    unittest.main()
