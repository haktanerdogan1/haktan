# -*- coding: utf-8 -*-
"""
KIRAATHANECİ DAYI — günün raporu (bir hipodrom, bütün koşular).

Sıralama ve şans: 500 koşuluk simülasyon (sim.py). Simülasyonun kazanma sıklığı sitenin en iyi
tahminine oturtulur (AGF varsa halkın düzeltilmiş şansı, Maiden koşularında Maiden modeli, yoksa model).
Gerekçeler (dayının sözleri): sınıf düşüşü, form, jokey (il uzmanlığı / formda), puanına göre kilo,
pist tercihi. Not: geçmiş testlerde jokey ve antrenör işaretleri AGF'nin üstüne kazanç sağlamadı;
gerekçeler açıklama içindir, şansı değiştirmez.
"""
import re

import server as S

TEK_MIN_WIN = 40.0         # tek: simülasyonda en az %40 birincilik
TEK_RATIO = 2.0            # ve en yakın rakibin en az 2 katı
SURPRISE_MIN_WIN = 5.0     # sürpriz: favori dışı, en az %5 birincilik ve en az bir artı işaret


def class_score(key):
    """Sınıf puanı (yüksek = iyi). static/app.js classScore ile aynı."""
    k = key or ""
    m = re.match(r"^grup(\d)$", k)
    if m:
        return {"1": 100, "2": 95, "3": 90}.get(m.group(1), 90)
    if k == "kv":
        return 85
    m = re.match(r"^sartli(\d+)$", k)
    if m:
        n = int(m.group(1))
        return 40 + 5 * n if 1 <= n <= 5 else 45
    m = re.match(r"^handikap(\d+)$", k)
    if m:
        return 30 + 1.5 * min(int(m.group(1)), 26)
    return {"handikap": 50, "maiden": 45, "satis": 35}.get(k, 30)


def _when(b):
    """O sınıfta en son koştuğu yıl: ', o sınıfta son koşusu 2024'."""
    d = b.get("last_date") or ""
    return f", o sınıfta son koşusu {d[-4:]}" if len(d) >= 4 else ""


def horse_signals(race, h, karne, form_row):
    """Atın artı (+) ve eksi (−) işaretleri: [(işaret, kısa metin)]."""
    pos, neg = [], []
    today = class_score(race.get("class_key"))
    # Sınıf: bugünkünden açıkça iyi sınıfta koşmuş ve orada ilk 5'e girmiş
    cb = (karne or {}).get("class_breakdown") or []
    better = [b for b in cb if class_score(b.get("key")) > today + 2]
    if better:
        top = max(better, key=lambda b: class_score(b.get("key")))
        good = [b for b in better if b.get("best_pos") and b["best_pos"] <= 3]
        if good:
            g = max(good, key=lambda b: class_score(b.get("key")))
            pos.append(("class", f"{g['label']} seviyesinden iniyor (en iyi {g['best_pos']}.{_when(g)})"))
        else:
            pos.append(("class_weak", f"{top['label']} koşmuş, sınıf düşüyor ({_when(top).strip(', ')})"))
    elif cb and all(class_score(b.get("key")) < today - 2 for b in cb):
        neg.append(("class_up", "ilk kez bu kadar zor koşuda"))
    # Form (son 3 koşu)
    if form_row:
        f = form_row.get("form")
        seq = "-".join(str(p or "–") for p in (form_row.get("last3") or []))
        if f == "Formda":
            pos.append(("form", f"formda ({seq})"))
        elif f == "Yükselişte":
            pos.append(("form_up", f"yükselişte ({seq})"))
        elif f in ("Durgun", "Derecesiz"):
            neg.append(("form_bad", f"formu düşük ({seq})"))
    # Jokey
    js = h.get("jockey_stats") or {}
    jn = h.get("jockey", "")
    if js.get("elite"):
        pos.append(("jockey", f"{jn} her yerde etkili"))
    elif js.get("city_strong"):
        pos.append(("jockey", f"{jn} bu ilde etkili"))
    if (js.get("recent") or {}).get("form"):
        pos.append(("jockey_form", f"{jn} formda"))
    if js.get("city_weak"):
        neg.append(("jockey_weak", f"{jn} bu ilde zayıf"))
    # Puanına göre kilo / kilo marjı
    hf = (h.get("hp_weight") or {}).get("flag")
    if hf and hf.get("type") == "light":
        pos.append(("weight", f"puanına göre {abs(hf.get('kg', 0))} kg hafif"))
    elif hf and hf.get("type") == "heavy":
        neg.append(("weight_heavy", f"puanına göre {abs(hf.get('kg', 0))} kg ağır"))
    # Bugünkü pist
    surf = "Çim" if "Çim" in (race.get("surface") or "") else "Sentetik" if "Sentetik" in (race.get("surface") or "") else "Kum"
    sp = ((karne or {}).get("surface_pref") or {}).get(surf) or {}
    acc = {"Kum": "kumu", "Çim": "çimi", "Sentetik": "sentetiği"}[surf]
    if sp.get("verdict") == "loves":
        pos.append(("surface", f"{acc} sever"))
    elif sp.get("verdict") == "dislikes":
        neg.append(("surface_bad", f"{acc} sevmez"))
    return pos, neg


def race_report(date_str, city_id, race, karnes):
    sim = S.race_simulation(date_str, city_id, race["race_no"])
    try:
        form = {r["no"]: r for r in S.race_maiden(date_str, city_id, race["race_no"])["rows"]}
    except Exception:
        form = {}
    by_no = {h["no"]: h for h in race["horses"]}
    rows = []
    for r in sim["rows"]:
        h = by_no.get(r["no"])
        if not h:
            continue
        pos, neg = horse_signals(race, h, karnes.get(h.get("at_id")), form.get(r["no"]))
        rows.append({"no": r["no"], "name": r["name"], "jockey": h.get("jockey"), "win": r["win"], "top3": r["top3"],
                     "avg_pos": r["avg_pos"], "time": r["time"], "sim_rank": r["sim_rank"],
                     "plus": [t for _, t in pos], "minus": [t for _, t in neg], "plus_keys": [k for k, _ in pos]})
    by_win = sorted(rows, key=lambda x: -x["win"])
    tek = None
    if len(by_win) > 1 and by_win[0]["win"] >= TEK_MIN_WIN and by_win[0]["win"] >= TEK_RATIO * by_win[1]["win"]:
        tek = dict(by_win[0], rival=by_win[1]["win"])
    favs = set(sim.get("favorites") or [x["no"] for x in by_win[:3]])
    surprises = [dict(x, race_no=race["race_no"]) for x in rows
                 if x["no"] not in favs and x["win"] >= SURPRISE_MIN_WIN and x["plus"]]
    return {"race_no": race["race_no"], "time": race.get("time"), "distance": race.get("distance_m"),
            "surface": race.get("surface"), "class_label": race.get("class_label"), "source": sim.get("source"),
            "win_time": sim.get("win_time"), "top5": rows[:5], "tek": tek, "surprises": surprises,
            "surprise_rate": round(sim.get("surprise_wins", 0) / max(1, sim.get("n", 500)) * 100)}


PROGRESS = {}  # key -> "3/9 koşu" (arkada hazırlanırken)


def city_report_async(date_str, city_id):
    """İlk hazırlık 1–2 dk sürebilir (ağ katmanı 100 sn'de keser): arkada başlatır, hazır değilse
    {"pending": True, "progress": ...} döner; sayfa birkaç saniyede bir yeniden sorar."""
    import threading
    key = f"dayi_{date_str}_{city_id}"
    cached = S.cache_get(key, 300)
    if cached is not None:
        return cached
    with S.USER_REQ_LOCK:
        running = key in PROGRESS
        if not running:
            PROGRESS[key] = "başlıyor"
    if not running:
        def work():
            try:
                city_report(date_str, city_id)
            finally:
                PROGRESS.pop(key, None)
        threading.Thread(target=work, name="dayi", daemon=True).start()
    return {"pending": True, "progress": PROGRESS.get(key, "başlıyor")}


def city_report(date_str, city_id):
    key = f"dayi_{date_str}_{city_id}"
    cached = S.cache_get(key, 300)
    if cached is not None:
        return cached
    prog = S.fetch_city_program(date_str, city_id=city_id)
    n_races = len(prog["races"])
    if key in PROGRESS:
        PROGRESS[key] = f"0/{n_races} koşu"
    karnes = {}
    if key in PROGRESS:
        PROGRESS[key] = "atların karneleri"
    for race in prog["races"]:
        is_arab = "arap" in (race.get("age_group") or "").lower()
        for h in race["horses"]:
            if not h.get("at_id"):
                continue
            try:
                karnes[h["at_id"]] = S.fetch_horse_bankomat_sheet(h["at_id"], today_weight=float(h.get("weight") or 57),
                                                                  target_dist=int(race.get("distance_m") or 1400),
                                                                  is_arab=is_arab, lite=True)
            except Exception:
                pass
    races, failed = [], []
    for i, race in enumerate(prog["races"]):
        if key in PROGRESS:
            PROGRESS[key] = f"{i}/{n_races} koşu"
        try:
            races.append(race_report(date_str, prog.get("city_id") or city_id, race, karnes))
        except Exception as e:
            failed.append({"race_no": race["race_no"], "error": str(e)})
    surprises = sorted([s for r in races for s in r["surprises"]],
                       key=lambda s: -(s["win"] * (1 + 0.5 * len(s["plus"]))))
    out = {"date": prog["date"], "city_name": prog["city_name"], "races": races,
           "surprises": surprises[:6], "teks": [r["tek"] | {"race_no": r["race_no"]} for r in races if r["tek"]],
           "failed": failed}
    S.cache_set(key, out)  # hatalı koşu olsa da sakla: sayfa sürekli baştan başlatmasın
    return out
