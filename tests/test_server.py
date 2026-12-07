# -*- coding: utf-8 -*-
"""
Analiz motoru testleri — internet bağlantısı gerektirmez, sentetik TJK CSV'si kullanır.
Çalıştırma (proje klasöründe):  python -m unittest discover -s tests -v
"""
import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import server as S  # noqa: E402

HEADER = "At No;At İsmi;Yaş;Baba;Anne;Kilo;Jokey;Sahip;Antrenör;St;AGF;HP;Son 6 Yarış;KGS;s20;En İyi D."


def make_csv(n_races=8, n_horses=10, altili_starts=(3,), with_agf=True, seed=1):
    rnd = random.Random(seed)
    lines = ["İzmir;(1. Yarış Günü);19/11/2026"]
    for r in range(1, n_races + 1):
        dist = [1200, 1400, 1600, 1900, 2200][r % 5]
        lines.append(f"{r}. Kosu :   {14 + r % 9}.00;HANDİKAP 15; 3 Yaşlı İngilizler; 57.00kg; {dist}m; Kum;;;;Rekor Derece :1.24.15")
        lines.append("1.)250.000 t;2.)100.000 t;3.)50.000 t")
        lines.append(HEADER)
        for n in range(1, n_horses + 1):
            eq = rnd.choice(["", "KG", "DB", "SK", "KG DB"])
            son6 = "".join(rnd.choice("KÇ") + str(rnd.randint(0, 9)) for _ in range(6))
            agf = f"%{rnd.randint(1, 30)}({n})" if with_agf else ""
            lines.append(
                f"{n};AT{r}{n} {eq};{rnd.choice(['3y d e', '2y a k', '4y k d'])};BABA{n};ANNE{n};"
                f"{rnd.choice([54, 56, 57, 58, 60])};{rnd.choice(['H.KARATAŞ', 'A.ÇELİK', 'X.YILMAZ AP'])};S;A;{n};"
                f"{agf};{rnd.randint(40, 90)};{son6};{rnd.randint(5, 60)};{rnd.randint(0, 15)};"
                f"1.{rnd.randint(22, 30)}.{rnd.randint(10, 99)}"
            )
        if r == 2:
            lines.append("(2) AT22 ve (5) AT25 eküridir.")
        if r in altili_starts:
            lines.append("6'LI GANYAN Bu koşudan başlar. İkili, Sıralı İkili oynanır.")
    return "\n".join(lines)


class TestParsing(unittest.TestCase):
    def setUp(self):
        self.data = S.parse_tjk_csv(make_csv())

    def test_races_and_horses(self):
        self.assertEqual(self.data["total_races"], 8)
        self.assertTrue(all(len(r["horses"]) == 10 for r in self.data["races"]))

    def test_equipment_split(self):
        name, eq = S.split_horse_name_and_equipment("LADY ECRİN KG DB SK")
        self.assertEqual(name, "LADY ECRİN")
        self.assertEqual(eq, ["KG", "DB", "SK"])

    def test_ekuri(self):
        race = self.data["races"][1]
        ek = sorted(h["no"] for h in race["horses"] if h["is_ekuri"])
        self.assertEqual(ek, [2, 5])
        self.assertIn("eküridir", race["ekuri_info"])

    def test_time_parsing_and_format(self):
        self.assertAlmostEqual(S.parse_time_to_seconds("1.24.15"), 84.15)
        self.assertAlmostEqual(S.parse_time_to_seconds("1:29.93"), 89.93)
        self.assertEqual(S.format_seconds_to_time_str(84.15), "1.24.15")
        self.assertEqual(S.format_seconds_to_time_str(119.996), "2.00.00")


class TestAltili(unittest.TestCase):
    def test_single_altili_from_footer(self):
        d = S.parse_tjk_csv(make_csv(altili_starts=(3,)))
        self.assertEqual(len(d["altili_groups"]), 1)
        g = d["altili_groups"][0]
        self.assertEqual(g["source"], "tjk")
        self.assertEqual([d["races"][i]["race_no"] for i in g["race_indices"]], [3, 4, 5, 6, 7, 8])

    def test_two_altili(self):
        d = S.parse_tjk_csv(make_csv(n_races=12, altili_starts=(1, 6)))
        self.assertEqual([g["start_race_no"] for g in d["altili_groups"]], [1, 6])

    def test_fallback_last_six(self):
        d = S.parse_tjk_csv(make_csv(altili_starts=()))
        g = d["altili_groups"][0]
        self.assertEqual(g["source"], "fallback")
        self.assertEqual(len(g["race_indices"]), 6)

    def test_regex_variants(self):
        self.assertTrue(S.ALTILI_RE.search("6'LI GANYAN Bu koşudan başlar"))
        self.assertTrue(S.ALTILI_RE.search("2. 6’lı Ganyan"))
        self.assertFalse(S.ALTILI_RE.search("İKİLİ GANYAN"))


class TestModel(unittest.TestCase):
    def test_probabilities_are_sane(self):
        d = S.parse_tjk_csv(make_csv())
        for r in d["races"]:
            total_win = sum(h["simulation"]["win_prob"] for h in r["horses"])
            self.assertTrue(95 <= total_win <= 106, total_win)
            for h in r["horses"]:
                sim = h["simulation"]
                self.assertLessEqual(sim["win_prob"], sim["top2_prob"])
                self.assertLessEqual(sim["top2_prob"], sim["top3_prob"])

    def test_running_style_is_field_relative(self):
        d = S.parse_tjk_csv(make_csv(n_races=20, seed=7))
        for r in d["races"]:
            self.assertLessEqual(r["pace_scenario"]["counts"]["E"], 3)
            for h in r["horses"]:
                self.assertIn(h["running_style"]["code"], ("E", "P", "S"))
                self.assertTrue(h["running_style"]["factors"] or h["running_style"]["index"] == 50.0)

    def test_style_ignores_horse_name(self):
        a = S.parse_tjk_csv(make_csv(seed=3))
        csv_b = make_csv(seed=3).replace("AT", "ZZ")
        b = S.parse_tjk_csv(csv_b)
        codes = lambda d: [h["running_style"]["code"] for r in d["races"] for h in r["horses"]]
        self.assertEqual(codes(a), codes(b))

    def test_no_agf_means_no_value_flags(self):
        d = S.parse_tjk_csv(make_csv(with_agf=False))
        for r in d["races"]:
            for h in r["horses"]:
                self.assertFalse(h["simulation"]["is_value_bet"])
                self.assertFalse(h["simulation"]["is_dark_horse"])
                self.assertFalse(h["simulation"]["has_market"])

    def test_coupon_tiers_present(self):
        d = S.parse_tjk_csv(make_csv())
        for r in d["races"]:
            self.assertTrue(r["coupon_tiers"]["kucuk"])


class TestWeights(unittest.TestCase):
    def test_default_reweight_is_identity(self):
        d = S.parse_tjk_csv(make_csv())
        d2 = S.reweight_program(d, S.DEFAULT_WEIGHTS)
        for r1, r2 in zip(d["races"], d2["races"]):
            self.assertEqual([h["quant_score"] for h in r1["horses"]], [h["quant_score"] for h in r2["horses"]])

    def test_reweight_does_not_mutate_cache(self):
        d = S.parse_tjk_csv(make_csv())
        before = [h["quant_score"] for h in d["races"][0]["horses"]]
        S.reweight_program(d, {"speed": 50, "form": 5, "class": 5, "jockey": 5, "weight": 5})
        self.assertEqual(before, [h["quant_score"] for h in d["races"][0]["horses"]])

    def test_param_parsing(self):
        self.assertEqual(S.parse_weights_param("25,24,18,14,19"), S.DEFAULT_WEIGHTS)
        self.assertIsNone(S.parse_weights_param("a,b"))
        self.assertIsNone(S.parse_weights_param(""))
        self.assertEqual(S.parse_weights_param("0,0,0,0,0"), S.DEFAULT_WEIGHTS)


class TestCache(unittest.TestCase):
    def test_ttl(self):
        S.cache_set("_t", 1)
        self.assertEqual(S.cache_get("_t", 60), 1)
        self.assertIsNone(S.cache_get("_t", -1))
        self.assertIsNone(S.cache_get("_t", 60))


if __name__ == "__main__":
    unittest.main()


FOREIGN_HEADER = "At No;At İsmi;Yaş;Orijin(Baba);Orijin(Anne);Kilo;Jokey Adı;Sahip Adı;Antrenör Adı;St;AGF;H;Son 6 Yarış"


class TestRealWorldFormats(unittest.TestCase):
    """Kasım 2026 canlı TJK bültenlerinde görülen biçimler."""

    def foreign_csv(self):
        lines = ["Lingfield Birleşik Krallık;(0. Yarış Günü);19/11/2026"]
        for r, surf in [(1, "Sentetik"), (2, "TAPETA"), (3, "Çim")]:
            lines += [f"{r}. Kosu {14 + r}.48;Handikap; 2 Yaşlı İngilizler; kg; 1400m; {surf};;;;Rekor Derece :",
                      "İkramiye;;;;;Yetiştirici Primi;;;;", "1.)4.972 £;2.)2.333 £;", FOREIGN_HEADER]
            for n in range(1, 6):
                lines.append(f"{n};HORSE{r}{n} (GB);2y a d;SIRE (AUS);DAM (IRE);61;D EGAN;OWNER;TRAINER;{n};%{n * 3}.5({n})  %0(0);83;537211;40")
        return "\n".join(lines)

    def test_colonless_race_headers(self):
        d = S.parse_tjk_csv(self.foreign_csv())
        self.assertEqual(d["total_races"], 3)
        self.assertEqual([len(r["horses"]) for r in d["races"]], [5, 5, 5])
        self.assertEqual(d["races"][0]["time"], "15:48")

    def test_surface_aliases(self):
        d = S.parse_tjk_csv(self.foreign_csv())
        self.assertEqual([r["surface"] for r in d["races"]], ["Sentetik", "Sentetik (Tapeta)", "Çim"])

    def test_digit_only_son6(self):
        d = S.parse_tjk_csv(self.foreign_csv())
        h = d["races"][0]["horses"][0]
        self.assertEqual([it["pos"] for it in h["form_analysis"]["items"]], [5, 3, 7, 2, 1, 1])
        self.assertEqual(h["form_analysis"]["surface_win_bonus"], 0.0)
        self.assertEqual(h["agf_pct"], 3.5)

    def test_scratched_horses_excluded(self):
        csv = make_csv(n_races=1).replace("1;AT11", "1;AT11 (Koşmaz)", 1)
        d = S.parse_tjk_csv(csv)
        race = d["races"][0]
        self.assertEqual([x["no"] for x in race["scratched"]], [1])
        self.assertNotIn(1, [h["no"] for h in race["horses"]])
        self.assertAlmostEqual(sum(h["simulation"]["win_prob"] for h in race["horses"]), 100, delta=6)

    def test_multiple_ekuri_groups(self):
        race = {"bet_info": "", "ekuri_info": "", "is_altili_start": False, "ekuri_groups": [],
                "horses": [{"no": i, "is_ekuri": False} for i in range(1, 15)]}
        S.handle_race_footer(race, "[(1)A (CHI),(6)B (CHI),] eküridir.[(2)C (CHI)],(11)D (CHI)],(14)E (CHI)],] eküridir."
                                   "[(4)F (CHI)],(9)G (CHI)],] eküridir.7'Lİ PLASE;2. 6'LI GANYAN Bu koşudan başlar")
        self.assertEqual(race["ekuri_groups"], [[1, 6], [2, 11, 14], [4, 9]])
        self.assertTrue(race["is_altili_start"])
        self.assertEqual(sorted(h["no"] for h in race["horses"] if h["is_ekuri"]), [1, 2, 4, 6, 9, 11, 14])

    def test_turkey_date(self):
        self.assertEqual(S.tr_now().utcoffset().total_seconds(), 3 * 3600)


class TestAgfAndCities(unittest.TestCase):
    def test_agf_formats(self):
        self.assertEqual(S.parse_agf("%14.63(4)")[:2], (14.63, 4))
        self.assertEqual(S.parse_agf("%15.82(3)  %15.55(3)")[:2], (15.82, 3))
        # Yalnız 2. Altılı'ya dahil koşu: ilk değer %0(0)
        self.assertEqual(S.parse_agf("%0(0)  %27.84(1)")[:2], (27.84, 1))
        self.assertEqual(S.parse_agf("")[:2], (0.0, 0))
        self.assertEqual(S.parse_agf("%12,5(2)")[:2], (12.5, 2))

    def test_domestic_allowlist(self):
        page = "".join(
            f'<a href="/TR/YarisSever/Info/Sehir/GunlukYarisProgrami?SehirId={i}&amp;QueryParameter_Tarih=01%2F01%2F2030&amp;SehirAdi={n}&amp;Era=today">x</a>'
            for i, n in [(3, "%C4%B0stanbul"), (200, "Tokyo%20Japonya"), (201, "Doha%20Katar"), (9, "%C5%9Eanl%C4%B1urfa")])
        orig = S.fetch_url
        S.fetch_url = lambda url, **kw: page
        try:
            S.CACHE.clear()
            cities = S.get_available_cities("01/01/2030")
        finally:
            S.fetch_url = orig
        # Yurt dışı hipodromlar sistemi yormamak için listelenmez
        self.assertEqual([c["name"] for c in cities], ["İstanbul", "Şanlıurfa"])


class TestWeightMargin(unittest.TestCase):
    def horses(self, weights):
        return [{"no": i + 1, "name": f"AT{i + 1}", "weight": w} for i, w in enumerate(weights)]

    def test_single_light_horse_flagged(self):
        hs = self.horses([61, 62, 60.5, 61, 63, 50])   # kullanıcının örneği: 5 at 60+ kg, biri 50 kg
        wm = S.compute_weight_margin(hs)
        self.assertEqual([f["no"] for f in wm["flags"]], [6])
        f = wm["flags"][0]
        self.assertEqual((f["type"], f["alone"]), ("light", True))
        self.assertIn("tek başına", f["text"])
        self.assertIsNotNone(hs[5]["weight_flag"])
        self.assertIsNone(hs[0]["weight_flag"])

    def test_heavy_and_normal_spread(self):
        wm = S.compute_weight_margin(self.horses([55, 56, 55.5, 54, 62]))
        self.assertEqual([(f["no"], f["type"]) for f in wm["flags"]], [(5, "heavy")])
        self.assertEqual(S.compute_weight_margin(self.horses([55, 56, 57, 58, 59]))["flags"], [])


class TestTjkResilience(unittest.TestCase):
    def test_transient_404_is_retried(self):
        import urllib.error
        calls = {"n": 0}

        class Resp:
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def read(self): return b"ok"

        def fake_urlopen(req, timeout=0):
            calls["n"] += 1
            if calls["n"] < 3:
                raise urllib.error.HTTPError(req.full_url, 404, "Not Found", {}, None)
            return Resp()

        orig, orig_sleep = S.urllib.request.urlopen, S.time.sleep
        S.urllib.request.urlopen, S.time.sleep = fake_urlopen, (lambda s: None)
        try:
            self.assertEqual(S.fetch_url("https://www.tjk.org/x"), "ok")
            self.assertEqual(calls["n"], 3)
        finally:
            S.urllib.request.urlopen, S.time.sleep = orig, orig_sleep

    def test_relative_names_with_html_entities(self):
        page = ('<a href="/TR/YarisSever/Query/Page/AygirIstatistikleri?QueryParameter_AygirAdi=U&#199;ANBEY">x</a>'
                '<a href="/TR/YarisSever/Query/Page/KisrakIstatistikleri?QueryParameter_KisrakAdi=EDAD&#220;L&#220;LE&amp;x=1">y</a>'
                '<a href="/TR/YarisSever/Query/Page/KisrakBabasi?QueryParameter_KisrakBabaAdi=&#214;ZHABER">z</a>')
        orig = S.fetch_cached
        S.fetch_cached = lambda url, ttl: page if "AtKosuBilgileri" in url else "<html></html>"
        try:
            S.CACHE.clear()
            rel = S.fetch_horse_relatives("555")
        finally:
            S.fetch_cached = orig
        self.assertEqual(rel["names"], {"baba": "UÇANBEY", "anne": "EDADÜLÜLE", "kisrak_baba": "ÖZHABER"})


class TestHpWeight(unittest.TestCase):
    def test_handicap_residual(self):
        # HP 40..80 -> kilo 50..62 doğrusu; 5 numara apranti ile 3 kg hafif
        hs = [{"no": i + 1, "name": f"AT{i + 1}", "handicap": hp, "weight": 50 + (hp - 40) * 0.3, "jockey": "A.B"}
              for i, hp in enumerate([40, 50, 60, 70, 80, 55])]
        hs[5]["weight"] -= 3.0
        hs[5]["jockey"] = "X.Y AP"
        info = S.compute_hp_weight(hs, "Handikap 16")
        self.assertTrue(info["used_fit"])
        self.assertEqual([f["no"] for f in info["flags"]], [6])
        self.assertIn("apranti", info["flags"][0]["text"])
        self.assertTrue(hs[5]["hp_weight"]["model_uses"])
        self.assertLess(hs[5]["hp_weight"]["residual"], -2)

    def test_conditions_race_top_rated_light(self):
        hs = [{"no": i + 1, "name": f"AT{i + 1}", "handicap": hp, "weight": w, "jockey": "A.B"}
              for i, (hp, w) in enumerate([(93, 55), (70, 60), (60, 59), (55, 59), (50, 58)])]
        info = S.compute_hp_weight(hs, "ŞARTLI 4")
        self.assertFalse(info["used_fit"])
        self.assertEqual([f["no"] for f in info["flags"]], [1])
        self.assertFalse(hs[0]["hp_weight"]["model_uses"])


class TestProbabilityOrder(unittest.TestCase):
    def test_win_le_top2_le_top3_after_calibration(self):
        d = S.parse_tjk_csv(make_csv(n_races=6, n_horses=14, seed=11))
        for r in d["races"]:
            for h in r["horses"]:
                sm = h["simulation"]
                self.assertLessEqual(sm["win_prob"], sm["top2_prob"] + 1e-9)
                self.assertLessEqual(sm["top2_prob"], sm["top3_prob"] + 1e-9)


class TestJockeyStats(unittest.TestCase):
    PAGE = ('<table id="queryTable"><tr><th>Jokey</th><th>Koşu</th><th>1.</th><th>2.</th><th>3.</th><th>4.</th><th>5.</th>'
            '<th>1.%</th><th>2.%</th><th>3.%</th><th>4.%</th><th>5.%</th></tr>'
            '<tr><td>X JOKEY</td><td>{n}</td><td>{w1}</td><td>{w2}</td><td>{w3}</td><td>0</td><td>0</td>'
            '<td>0</td><td>0</td><td>0</td><td>0</td><td>0</td></tr></table>')

    def stats(self, n, w1, w2, w3):
        orig = S.fetch_cached
        S.fetch_cached = lambda url, ttl: self.PAGE.format(n=n, w1=w1, w2=w2, w3=w3)
        try:
            S.CACHE.clear()
            return S.fetch_jockey_stats("1", "2026", None)
        finally:
            S.fetch_cached = orig

    def test_small_sample_shrinks(self):
        js = self.stats(5, 2, 0, 0)            # 5 koşuda %40 birincilik
        self.assertEqual(js["year"]["win_pct"], 40.0)
        self.assertLess(js["win_adj"], 15)     # ortalamaya çekilir

    def test_big_sample_kept(self):
        js = self.stats(800, 160, 120, 100)    # %20 birincilik, 800 koşu
        self.assertGreater(js["win_adj"], 19)


class TestApprentice(unittest.TestCase):
    def test_classes_and_eligibility(self):
        self.assertEqual(S.apprentice_info("Maiden/DHÖW", 0)["class"], "Y0")
        self.assertEqual(S.apprentice_info("Handikap 16", 120)["class"], "Y2")
        self.assertTrue(S.apprentice_info("Handikap 16", 120)["eligible"])
        self.assertFalse(S.apprentice_info("SATIŞ 2", 5)["eligible"])
        self.assertFalse(S.apprentice_info("ŞARTLI 1", 5)["eligible"])
        self.assertFalse(S.apprentice_info("KV-7", 5)["eligible"])
        self.assertFalse(S.apprentice_info("Handikap 22", 5)["eligible"])

    def test_y_race_table(self):
        self.assertEqual(S.apprentice_info("ŞARTLI 4/Y2", 0)["y_allowance_kg"], 3)
        self.assertEqual(S.apprentice_info("ŞARTLI 4/Y2", 40)["y_allowance_kg"], 1)
        self.assertEqual(S.apprentice_info("ŞARTLI 3/Y3", 100)["y_allowance_kg"], 1)


class CacheLimitTests(unittest.TestCase):
    def test_size_based_eviction_keeps_recent(self):
        import server as S
        old_max = S.CACHE_MAX_BYTES
        try:
            S.CACHE_MAX_BYTES = 50_000
            ev0 = S.CACHE_STATS["evicted"]
            for i in range(20):
                S.cache_set(f"zz_test_{i}", "x" * 5000)
            self.assertGreater(S.CACHE_STATS["evicted"], ev0)
            self.assertIsNotNone(S.cache_get("zz_test_19", 60))  # en yeni kalır
            self.assertIsNone(S.cache_get("zz_test_0", 60))       # en eski gider
        finally:
            S.CACHE_MAX_BYTES = old_max
            with S.CACHE_LOCK:
                for k in [k for k in S.CACHE if k.startswith("zz_test_")]:
                    S._cache_drop(k)


class RateLimitTests(unittest.TestCase):
    def test_429_starts_cooldown_and_busy(self):
        import server as S
        saved = {c: dict(r) for c, r in S.TJK_RATES.items()}
        try:
            S._tjk_429("query")
            self.assertGreater(S.TJK_RATES["query"]["cooldown_until"], __import__("time").time() + 10)
            with self.assertRaises(S.TJKBusy):
                S._tjk_slot(1, "query")
            S._tjk_slot(1, "info")  # bülten sayfaları etkilenmez
            self.assertEqual(S._tjk_cat("https://medya-cdn.tjk.org/x.csv"), "cdn")
        finally:
            for c, r in saved.items():
                S.TJK_RATES[c].update(r)
