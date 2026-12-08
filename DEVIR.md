# VELİEFENDİ & PADOK — Devir Notu

Son güncelleme: 08.12.2026

Bu belge, projeyi bırakıp başka işe geçerken her şeyin nerede olduğunu, nasıl çalıştığını ve sırada ne beklediğini anlatır.

---

## 1. Kısaca proje

TJK at yarışı bülteni için analiz sitesi. Bülten, at karneleri, form, sınıf, idman, simülasyon ve "Kıraathaneci Dayı" tahminleri tek ekranda.

| Ne | Nerede |
|---|---|
| Canlı site | https://haktan-kkjp.onrender.com |
| Sağlık / durum sayfası | https://haktan-kkjp.onrender.com/health |
| Kod deposu | GitHub `haktanerdogan1/haktan` (herkese açık) |
| Ana dal | `main` (Render bunu yayınlar) |
| Çalışma dalı | `claude/friendly-fermi-7nlqj5` (main ile aynı) |
| Barındırma | Render ücretsiz plan (15 dk kullanılmazsa uyur, ilk açılış ~1 dk) |

---

## 2. Dosyalar nerede, ne işe yarar

### Sunucu (Python, ek kütüphane yok)

| Dosya | Görevi |
|---|---|
| `server.py` | Ana sunucu. TJK'dan veri çekme, önbellek, bülten kurma, model, tüm `/api/...` uç noktaları, arka plan ön hazırlığı, TJK hız sınırı, yedek mod |
| `maiden.py` | Form tablosu (her koşu), Maiden / Şartlı 1 / Şartlı 19 modeli, aile ilk koşuları |
| `sim.py` | Koşu simülasyonu (500 kez koşturma, derece tahmini, sürprizler) |
| `dayi.py` | Kıraathaneci Dayı raporu (ilk 5, tek atılacaklar, sürprizler, gerekçeler) |
| `backtest.py` | Geçmiş sonuç arşivi toplama, analiz, idman kaydı (gece çalışır) |

### Site (arayüz)

| Dosya | Görevi |
|---|---|
| `static/index.html` | Sayfa iskeleti, açılır pencereler, alt menü, açılış ekranı |
| `static/app.js` | Tüm arayüz mantığı (kartlar, sekmeler, simülasyon, dayı, sınıf, idman…) |
| `static/sw.js` | Çevrimdışı/önbellek (her arayüz değişikliğinde `VERSION` artırılır, şu an `padok-v21`) |
| `static/img/dayi.svg` | Dayı çizimi (özgün) |
| `static/img/giris.jpg` | Açılış ekranı fotoğrafı (5 sn) |
| `static/data/maiden_model.json` | Maiden modeli ağırlıkları |
| `static/data/surprise_stats.json` | Sürpriz karnesi (gece yeniden hesaplanır) |

### Veri

| Klasör | İçerik |
|---|---|
| `data/records/` | Günlük sonuç arşivi, gün başına bir dosya (20.09.2026'dan beri, ~79 gün). Jokey ve antrenör kodları dahil |
| `data/idman/` | Maiden tipi koşuların idman kaydı (21.11.2026'dan beri her sabah). TJK geçmiş idmanı saklamadığı için biriktiriliyor |

### Testler ve otomasyon

| Dosya | Görevi |
|---|---|
| `tests/` | 75 birim testi: `python -m unittest discover -s tests` |
| `.github/workflows/render-deploy.yml` | main'e her gönderimde testleri çalıştırır, Render'ı yayınlatır (yalnız `.md` değişikliğinde yayın yapmaz) |
| `.github/workflows/daily-results.yml` | Her gece: dünkü sonuçları arşive ekler, idman kaydı alır, karneyi hesaplar, kaydeder, siteyi yayınlatır |
| `render.yaml`, `Procfile`, `railway.json` | Barındırma ayarları (başlatma: `python -u server.py`) |

### Gizli bilgiler

- Render yayın adresi (Deploy Hook) GitHub'da gizli anahtar olarak duruyor: **Settings → Secrets and variables → Actions → `RENDER_DEPLOY_HOOK`**. Sohbete veya koda yazılmamalı.

---

## 3. Veri kaynakları (şu an hepsi TJK)

| Veri | Adres | Not |
|---|---|---|
| Günlük program (CSV) | `medya-cdn.tjk.org/.../GunlukYarisProgrami/...csv` | Atlar, kilo, jokey, AGF. **Şu an engelsiz** |
| Sonuçlar (CSV) | `medya-cdn.tjk.org/.../GunlukYarisSonuclari/...csv` | Gece arşivi |
| İl bülten sayfası | `tjk.org/TR/YarisSever/Info/Sehir/...` | Forma, at kimliği, canlı ganyan, idman bağlantısı |
| At geçmişi | `tjk.org/.../Query/ConnectedPage/AtKosuBilgileri` | Karne, form, sınıf, derece |
| Jokey / antrenör / aygır istatistikleri | `tjk.org/.../Query/Page/...Istatistikleri` | |
| İdman | `tjk.org/.../Info/idmanpisti/...` | |
| At arama, pedigri, kardeş | `tjk.org/.../Query/Page/Atlar`, `Pedigri`, `Kardes` | Aile ilk koşuları |

---

## 4. Mevcut durum ve sorun (ÖNEMLİ)

**TJK, Render sunucumuzu sınırlıyor** (07.12.2026'dan beri "çok fazla istek" = HTTP 429).

- Sebep: arka plan ön hazırlığı ve sık yayınlar (her yayında sunucu yeniden başlıyor, hafıza sıfırlanıyor, binlerce sorgu baştan gidiyordu).
- Yapılanlar:
  - **Hız sınırı:** sorgu sayfaları kullanıcı yokken dakikada en fazla 30 istek; 429/403 gelince o sayfa türü 15 sn'den 8 dk'ya kadar bekler; tekrar deneme yok.
  - **Yedek mod:** TJK sayfaları kapalıyken bülten CSV'den kurulur (atlar, AGF, model var; forma, karne, idman yok). Başlıkta "⚠️ Yedek mod" yazar. TJK açılınca kendiliğinden düzelir.
  - Ön hazırlıktan antrenör ve aile sorguları çıkarıldı.
  - **Sayfa tarafı yedek:** bülten 12 sn'de gelmezse sayfa `&csv_only=1` ile doğrudan CSV bülteni ister (08.12 20:24 commit `48ca21b`). Yedek moddayken sayfa her dakika yeniden dener; TJK açılınca tam bülten kendiliğinden gelir.
- Durum (08.12 akşam): site açılıyor; TJK sınırı açılıp kapanıyor, sunucu her yeniden başladığında bir süre **yedek modda** kalabiliyor.
- `/health` sayfasında `tjk` bölümü: her sayfa türü için kaç 429 alındığı ve kalan bekleme süresi.

**Yapılmaması gerekenler:** TJK'nın engelini aşmak için tarayıcı kimliği değiştirmek, farklı IP/proxy kullanmak vb. Bunlar doğru değil; TJK bilerek sınırlıyor.

**Yük düşük kalsın diye:** yayınları toplu ve seyrek yapın (her yayın sunucuyu yeniden başlatır).

---

## 5. SIRADAKİ İŞ: TJK harici veri kaynağı bulmak

Amaç: TJK'ya yük bindirmeden (ya da izinli bir yoldan) at geçmişi, idman, jokey istatistiği gibi verileri almak.

### Aday siteler (araştırmada adı geçenler, henüz incelenmedi)

| Site | Bilinen içerik | Not |
|---|---|---|
| sporx.com (`/at-yarisi`, `/at-yarisi-agf`, `/at-yarisi-muhtemeller`) | Program, AGF, muhtemeller, sonuçlar | Hipodrom bazlı sayfalar |
| atyarisi.com | Bülten, AGF, kupon | TJK lisanslı resmi bayi; uygulaması da var |
| yenibeygir.com | Bülten / istatistik sitesi | At geçmişi ve idman olup olmadığı doğrulanmadı |
| hipodrom.com | Bülten, yorum | |
| liderform.com.tr | Bülten, form | |
| altiliganyan.com, agftablosu.com, agftahmin.com | AGF tabloları, tahmin | |

> Bu siteler geliştirme ortamının ağ ayarlarında kapalı olduğu için içerikleri, robots.txt kuralları ve kullanım şartları **kontrol edilemedi**.

### Değerlendirme adımları

1. Her sitenin **kullanım şartlarını** ve **robots.txt** kurallarını okuyun: otomatik veri çekmeye izin veriyor mu?
2. Hangi verileri veriyor: program, AGF, **at geçmişi (derece, kilo, sıra)**, **idman**, jokey/antrenör istatistikleri?
3. Veri sunucuda mı hazır (HTML), yoksa JavaScript ile mi geliyor? Bir API'si var mı?
4. Çoğu site veriyi zaten TJK'dan alıyor; izinsiz toplu çekim aynı sorunu orada da doğurur. **İzin veren / lisanslı / API'li kaynak** tercih edilmeli.
5. En sağlıklı yol: **TJK ile iletişime geçip veri erişimi veya izin istemek.**
6. Kaynak seçilince geliştirme ortamında o sitenin ağ erişimine izin verilmesi gerekir (Claude Code ortam ayarları → izin verilen alan adları).

### Alternatif: TJK'yı az yoran düzen

Gece işi günde bir kez, yavaş ve sınırlı sayıda istekle ertesi günün atlarının karnelerini toplar ve siteye hazır dosya olarak koyar; site gün içinde TJK'ya neredeyse hiç gitmez. (Yine TJK verisi otomatik toplanır; TJK kuralları kontrol edilmeli.)

---

## 6. Bekleyen kararlar

- **Kart sıralaması:** varsayılan sıra şu an "Bülten Puanı" (model). Testlerde AGF daha iyi tahminci çıktı. Seçenek: varsayılanı "Şans (AGF + model)" yapmak. Karar bekliyor.
- **Render planı:** ücretsiz planda site uyuyor ve her uyanışta hafıza sıfırlanıyor. Starter (~7 $/ay) ile uyumaz; TJK yükü de azalır.
- **GitHub deposu:** herkese açık (açılış fotoğrafı da). Gizlemek isterseniz önce Render'ın GitHub bağlantısını kontrol edin.

---

## 7. Araştırma bulguları (özet)

- **AGF en iyi tahminci.** Model tek başına AGF'den zayıf; değer kuralı: AGF^0.9 şansı × canlı ganyan ≥ 1,2.
- **Maiden / Şartlı 1 / Şartlı 19:** AGF'nin üstüne baba taylarının birincilik oranı, en iyi derece, ilk kez koşma, start ve form katkı yapıyor (297 koşu; küçük örnek). AGF yokken form en güçlü bilgi.
- **Jokey ve antrenör işaretleri** (il uzmanlığı vb.) gerçek ama halk zaten fiyatlıyor: AGF üstüne kazanç yok.
- **Simülasyon:** kazanan derecesi tahmini arşivde ortalama ±2 sn (km başına +1,25 sn düzeltmeyle).
- **İdman:** 21.11.2026'dan beri Maiden koşularının idmanı birikiyor; birkaç ay sonra modele eklenip ölçülebilir.

---

## 8. Sık kullanılan komutlar

```bash
# Yerelde çalıştır (http://localhost:8090)
python3 server.py

# Ön hazırlık olmadan çalıştır (TJK'ya yük bindirmemek için)
NO_WARM=1 python3 server.py

# Testler
python3 -m unittest discover -s tests

# Arşiv: son N günü topla / analiz / bir günü yeniden topla
python3 backtest.py collect --days 4
python3 backtest.py analyze
python3 backtest.py recollect 05/12/2026

# Bugünün Maiden idmanlarını kaydet
python3 backtest.py snapshot-idman
```

Yayın: `main`'e gönderim yeter (GitHub Actions testleri çalıştırıp Render'ı yayınlatır). Yayının oturduğu `/health` sayfasındaki `commit` alanından görülür.
