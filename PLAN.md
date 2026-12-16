# Aile Ortak Alışveriş Listesi — Uygulama Planı

> Tarih: 16.12.2026 · Durum: **Plan v3 — sade JSON veri yapısı + silme önerisi, kodlamaya onay bekleniyor**
> Çalışma klasörü: `C:\ilker\AlisverisListesi`

---

## 1. Özet

Aile bireylerinin telefon ve bilgisayardan ortak kullandığı, web tabanlı bir alışveriş listesi uygulaması.

- **Genel liste + market listeleri:** tek ürün havuzu; genel liste hepsini, market sayfası sadece o marketi gösterir.
- **Ortak görünürlük:** biri ekleyince/alınca herkesin ekranı anında güncellenir; ekleyen ve alan kişi görünür.
- **Kişisel giriş:** herkes kendi ismiyle girer; PIN koruması ailede **opsiyonel** açılır/kapanır.
- **Fiyat karşılaştırma:** aynı ürünün farklı marketlerdeki son fiyatları karşılaştırılabilir.
- **Sade veri:** veritabanı yok — tüm veri tek bir küçük **JSON dosyasında** tutulur. Liste bitince eski ürünler önerilen süreyle otomatik silinir (§5).

## 2. Alınan kararlar

| Konu | Karar |
|---|---|
| Market modeli | Tek ürün havuzu + market filtresi |
| Giriş | İsim seçimi + **opsiyonel PIN** (aile ayarı: `pinRequired`) |
| Kod / yayın | Kod **GitHub** deposunda. Çalışan uygulama küçük bir Node sunucusundan sunulur (ön yüz + API aynı yerden) |
| Veri | **Tek JSON dosyası** (`data.json`), veritabanı yok. XML yerine JSON: web'de doğal, daha küçük, okunması da kolay |
| Fiyat | Alırken toplam tutar (opsiyonel) + marketler arası fiyat karşılaştırma (§4.3) |

## 3. Veri yapısı (tek dosya, küçük)

`data.json` — sunucunun yanında durur, her değişiklikte atomik olarak yazılır (önce geçici dosya, sonra rename; elektrik kesintisinde dosya bozulmaz). Bir önceki sürüm `data.json.bak` olarak saklanır. Dosya büyüklüğü aile kullanımında 100 KB altında kalır; yedek = dosyayı kopyalamak.

```json
{
  "version": 1,
  "family":  { "name": "Yılmaz Ailesi", "inviteCode": "ev-4821", "pinRequired": false },
  "members": [
    { "id": "m1", "name": "Anne", "color": "#e11d48", "pinHash": null },
    { "id": "m2", "name": "Baba", "color": "#2563eb", "pinHash": "scrypt:..." }
  ],
  "markets": [
    { "id": "mk1", "name": "BİM", "color": "#f59e0b", "active": true }
  ],
  "items": [
    {
      "id": "i1", "name": "Süt", "quantityText": "2 litre", "note": "",
      "quantityValue": 2, "quantityUnit": "litre",
      "marketId": "mk1",
      "status": "active",
      "addedBy": "m1", "addedAt": "2026-12-16T09:30:00",
      "boughtBy": null, "boughtAt": null, "priceCents": null
    }
  ],
  "prices": {
    "süt|bim|litre": {
      "product": "Süt", "market": "BİM", "unit": "litre",
      "lastPriceCents": 4290, "minPriceCents": 3990,
      "lastBoughtAt": "2026-12-10", "count": 3
    }
  },
  "settings": { "boughtRetentionDays": 7 }
}
```

- `items`: yalnızca **aktif ve yakın zamanda alınmış** ürünler yaşar; eski alınanlar süresi dolunca silinir (§5).
- `prices`: ürün+market+birim başına **yalnızca son ve en düşük fiyat** özeti — ürün listeden silinse bile karşılaştırma verisi bu küçük özetle yaşar, dosya şişmez.
- Ayrıntılı işlem geçmişi (activity log) **tutulmaz** — istek üzerine sade yapı. Ürünün üzerinde ekleyen/alan adı ve saati yeterlidir.
- PIN hash: Node'un yerleşik `crypto.scrypt`'i kullanılır, ek paket gerekmez.

## 4. MVP kapsamı

### 4.1 Hesap ve aile
- Aile oluşturma + **davet kodu** ile katılma; üye ekleme/silme (isim, renk, opsiyonel PIN).
- PIN ayarı (`pinRequired`): kapalıyken yalnızca isim seçimiyle giriş; açıkken PIN belirlenmiş üyelerden PIN istenir, PIN'siz üye ilk girişte PIN oluşturur.
- Oturum cihazda saklanır (hatırla).

### 4.2 Listeler ve ürünler
- **Genel liste:** tüm aktif ürünler, market etiketiyle.
- **Marketler / Market Detay:** market kartları ve filtreli ürün listeleri; market ekle/düzenle.
- Ürün ekleme: ad, miktar metni, yapılandırılmış miktar/birim (opsiyonel), market, not. Ekleyen/zaman otomatik.
- Durumlar: **Bekliyor → Alındı** (alan kişi + zaman + opsiyonel fiyat), geri alma, düzenleme, silme.
- Filtreler: Bekleyenler / Alınanlar / Tümü, market, arama. Aynı isimli aktif ürün uyarısı.

### 4.3 Fiyat ve marketler arası karşılaştırma
- Alındı işaretlerken opsiyonel toplam fiyat; miktarı bilinen üründe **birim fiyat** hesaplanır ve `prices` özetine yazılır (son fiyat + en düşük fiyat güncellenir).
- Ürün detayında karşılaştırma: *"Süt — BİM ₺42,90 · Migros ₺45,90 · **En ucuz: BİM**"*.
- Ürün eklerken geçmiş fiyat önerisi gösterilir.

### 4.4 Senkron
- Küçük sunucu her değişikliği bağlı cihazlara anında duyurur (SSE — tek yönlü canlı akış, basit ve yeterlidir; telefon tarayıcısında sorunsuz çalışır).
- İyimser arayüz güncellemesi.

### MVP dışı (V2)
- İnternetsiz kuyruk, push bildirim, barkod okuma, bütçe uyarıları.

## 5. Liste bitince ne olur? — Silme önerisi

Önerilen yaşam döngüsü:

```
Ürün eklenir ──► Bekliyor ──► Alındı (fiyatlı ise özet "prices"a yazılır)
                                   │
                                   └─► 7 gün sonra listeden otomatik SİLİNİR
                                       (fiyat özeti kalır, ürün kaydı gider)

Bekleyen ürün ──► silinmez (süresi yok), alışveriş yapılana kadar listede kalır
```

| Veri | Öneri | Ayar |
|---|---|---|
| Alınan ürünler | **7 gün sonra otomatik silinir** — o hafta boyunca "Alınanlar/Harcamalar"da görünür, sonra dosya temizlenir | 1 / 3 / **7** / 14 / 30 gün veya "sadece elle temizle" |
| Bekleyen ürünler | Silinmez; unutulan eski ürünler için ileride "hâlâ gerekli mi?" uyarısı eklenebilir | — |
| Fiyat özeti (`prices`) | **Silinmez** ama zaten miniktir: ürün+market başına tek satır (son fiyat, en düşük fiyat, tarih, adet). Yüzlerce üründe bile dosya büyümez. İstenirse 6 ay görünmeyen kayıtlar budanabilir | süresiz (varsayılan) |
| Üyeler / marketler / aile | Kalıcı (manuel silme dışında) | — |
| Yedek | Her yazmada önceki sürüm `.bak`; ayrıca günlük kopya tutulur, son 7'si saklanır | kodda sabit |

- Temizlik, sunucu her açıldığında ve günde bir kez kontrol edilerek yapılır; silme kalıcıdır (ekranda bilgi notu gösterilir).
- İsteyen kişi ayrıca **"Alınanları şimdi temizle"** düğmesiyle (onay sorularak) süreyi beklemeden temizlik yapabilir.
- Böylece `data.json` her zaman küçük ve sade kalır — eski alışverişler birikmez, fiyat karşılaştırma verisi kaybolmaz.

## 6. Ekranlar

| Ekran | İçerik |
|---|---|
| Giriş / Aileye Katıl | Aile kodu, üye seçimi, PIN (ailede açıksa) |
| Genel Liste (ana ekran) | Bekleyen ürünler (market etiketli), hızlı ekleme, filtreler |
| Marketler + Market Detay | Market kartları; filtreli ürün listeleri |
| Ürün Ekle/Düzenle + Alındı Onayı | Alan kişi otomatik; opsiyonel fiyat ve geçmiş fiyat önerisi |
| Ürün Detay / Fiyat Karşılaştır | Market bazında son fiyatlar, en ucuz vurgusu |
| Geçmiş / Harcamalar | Son 7 günün alınanları ve toplamları (market/kişi bazında) |
| Ayarlar | Üyeler, davet kodu, PIN açık/kapalı, **alınanları silme süresi**, elle temizle |

Mobil öncelikli tek kolon, telefona kurulabilir PWA.

## 7. Mimari

```
Telefon / Bilgisayar tarayıcısı (React + TS + Vite, PWA)
        │  aynı adresten sunulur: sayfa + API + canlı akış (SSE)
        ▼
Küçük Node sunucusu (tek süreç, Docker veya doğrudan node)
  ├─ data.json        ← tüm veri (aile, üyeler, marketler, ürünler, fiyat özeti)
  ├─ data.json.bak    ← bir önceki sürüm (yedek)
  └─ günde bir temizlik denetimi (süresi dolan alınanları sil)
```

- **GitHub** yalnızca kod deposu olarak kullanılır; **GitHub Pages tek başına yeterli değildir** (sayfa sunar ama veri yazamaz ve cihazları senkronlayamaz). Bu yüzden uygulama, JSON dosyasının yanında koşan küçük sunucuyla yayınlanır: evdeki bilgisayar/NAS/mini-PC'de ya da küçük bir VPS'te tek komutla (`docker compose up`) çalışır. Aile dış ağdan erişecekse güvenli erişim için Tailscale gibi basit bir VPN önerilir.
- Sunucu bağımlılığı azdır: ön yüz statik dosyalar + küçük API; veritabanı servisi gerekmez.

### Güvenlik ve gizlilik
- PIN varsa hash'li saklanır; kapalıyken aile içi güven varsayılır.
- Davet kodu olmadan aileye katılınamaz; e-posta/telefon toplanmaz.
- Sunucu tek aile içindir; veri dosyası tamamen sizde kalır.

## 8. Fazlar ve tahmini süre

| Faz | İş | Tahmin |
|---|---|---|
| 0 | Plan onayı + GitHub deposu hazırlığı | 0,5 gün |
| 1 | **MVP çekirdek:** aile/üye/opsiyonel PIN, JSON veri katmanı + otomatik temizlik, genel/market listeleri, ekle-al-fiyat, canlı senkron (SSE), PWA | 3–5 gün |
| 2 | Fiyat karşılaştırma görünümü + öneriler, harcamalar özeti, düzenleme/geri alma/tekrar ekle, arama-filtre | 2–3 gün |
| 3 | Aile cihazlarında deneme, düzeltmeler, kurulum belgesi (Docker) | 1–2 gün |

### Kabul kriterleri
- İki cihaz aynı ailedeyken ekleme/alma/fiyat gecikmesiz herkeste görünür; fiyat girmeden de "alındı" denebilir.
- PIN kapalıyken isimle, açıkken PIN ile giriş yapılır.
- Alınan ürün 7 gün (ayarlanan süre) sonra `data.json`'dan silinir; fiyat özeti karşıştırmada kalır.
- Aynı ürün iki markette farklı fiyatla alınırsa en ucuz doğru vurgulanır.
- `data.json` elle yedeklenip geri yüklenerek uygulama aynen çalışır.

## 9. Başlamadan önce

1. Bu planın ve **silme süresinin (varsayılan 7 gün)** onayı — süre ayardan her zaman değiştirilebilir.
2. GitHub kullanıcı adı / depo adı (öneri: `alisveris-listesi`) — küçük sunucunun ilk kurulum yeri (ev bilgisayarı/NAS/VPS) kararı Faz 1 sonunda birlikte netleştirilir; şimdilik engel değildir.
