# Aile Ortak Alışveriş Listesi

Telefon ve bilgisayardan ortak kullanılan, web tabanlı aile alışveriş listesi.

- **Genel liste + market listeleri:** tek ürün havuzu; genel liste hepsini, market sayfası yalnızca o marketi gösterir.
- **Canlı senkron:** biri ekleyince / alınca herkesin ekranı anında güncellenir (SSE). Ekleyen ve alan kişi görünür.
- **Sık Alınanlar:** ayrı `frequent.json` dosyasında tutulur (hazır örnekler: Ekmek, Süt, Kahve). Ürün eklerken "sık alınanlara da ekle" işaretlenebilir veya ürün detayından **"Sık'a Ekle"**ye basılabilir; sık alınan çiplerine dokununca ürün tek seferde listeye eklenir. Sık alınanlar **kendiliğinden silinmez** ve ekleme sırasıyla görünür — uzun süre alınmayan (örn. o markete uğranmayan) kayıtlar da korunur, yalnızca × ile elle çıkarılır. Liste üzerinde telefonda 3, tablette/masaüstünde 6 sütun hâlinde en fazla 3 satır görünür; fazlası alanda kaydırılır.
- **Çoklu Liste:** Bir aktif liste (örn. "Haftalık Alışveriş") ve yanında isimli ek listeler (örn. "Davet") tutulabilir. Liste seçici şeridinden geçiş yapılır; yeni liste hemen aktif olur. Aktif listedeki alışverişi herkes yapar; liste yönetimi (yeniden adlandırma/silme) oluşturana ve kurucuya aittir, aktif liste silinemez. Sık Alınanlar, fiyat karşılaştırma ve aylık toplamlar tüm listelerde ortaktır; aylık kartta liste kırılımı da gösterilir.
- **Push Bildirimleri:** Web Push (VAPID) ile ücretsiz anında bildirim — başkasının eklediği/alığı ürünler, tamamlanan listeler ve aktif liste değişiklikleri. Bildirimi işlemin kendisi hariç diğer üyelere gider.
- **Kişisel giriş:** isim seçimi + **opsiyonel PIN** (aile kurucusu ayardan açar/kapar).
- **Fiyat karşılaştırma:** alınan ürünün fiyatı market bazında kaydedilir; aynı ürünün farklı marketlerdeki son fiyatları (varsa birim fiyatıyla) karşılaştırılır, en ucuz vurgulanır.
- **Sade veri:** veritabanı yok — tüm veri tek küçük `data.json` dosyasında. Alınan ürünler varsayılan **7 gün** sonra otomatik silinir (ayarlanabilir), fiyat özetleri korunur.

Plan belgesi: [PLAN.md](PLAN.md)

## Hızlı başlangıç

Gereksinim: [Node.js](https://nodejs.org/) 18+. Push bildirimleri için bir kez `npm install` gerekir (tek bağımlılık: `web-push`); paket kurulmadan da uygulama çalışır, yalnızca bildirimler kapalı olur.

```bash
node server.js
```

Sonra tarayıcıda `http://localhost:3000` adresini açın:

1. **Aile Oluştur** sekmesinden aile adını ve kendi isminizi girin (PIN korumasını isterseniz açın).
2. Ayarlar ekranındaki **davet kodunu** aile bireyleriyle paylaşın; onlar **Aileye Katıl** sekmesinden kendi isimleriyle katılır.

Veriler ilk çalışmada `data.json` olarak oluşur. Bir önceki sürüm otomatik olarak `data.json.bak` dosyasında tutulur.

## Bulutta 7/24 çalıştırma (bilgisayar kapalıyken de)

Ev bilgisayarınız sürekli açık kalmayacaksa uygulamayı ücretsiz bulut katmanına taşıyın:

1. **Upstash Redis (ücretsiz, kalıcı veri):** [upstash.com](https://upstash.com)'a GitHub hesabınızla girin → **Create Database** → veritabanı sayfasındaki **REST API** bölümünden `UPSTASH_REDIS_REST_URL` ve `UPSTASH_REDIS_REST_TOKEN` değerlerini kopyalayın. Tanımlıysa uygulama verilerini (aile, listeler, sık alınanlar, abonelikler) dosyalar yerine bu Redis'e saklar; tanım yoksa mevcut `data.json` davranışı aynen sürer.
2. **Render (ücretsiz web servisi):** [render.com](https://render.com)'a GitHub hesabınızla girin → **New → Web Service** → bu depoyu seçin. Ayarlar: Build `npm ci --omit=dev`, Start `node server.js` (depoldaki `render.yaml` blueprint'i de aynı ayarları otomatik uygular). Environment bölümüne yukarıdaki iki Upstash değerini ekleyin.
3. Servis `https://alisveris-listesi.onrender.com` gibi bir adres verir; aile bu adresten (push bildirimleri dahil) kullanır. Ücretsiz katman bir süre kullanılmazsa uyur; ilk istekte uyanması ~1 dakika sürebilir.

> Gizlilik: Redis anahtarları ve aile verisi repoda değildir (env değişkenleri yalnızca bulut panelinde durur). `.env` dosyasını asla commitlemeyin.

## Docker ile çalıştırma

```bash
docker compose up -d --build
```

Uygulama `http://localhost:3000` adresinde açılır; veri `data/` klasöründeki `data.json` dosyasında kalır.

## Telefona kurma (PWA)

Arayüz PWA uyumludur (manifest + service worker). Telefonda siteyi açıp tarayıcı menüsünden **"Ana ekrana ekle"** derseniz uygulama ikonu gibi kullanılır.

## Push Bildirimleri (ücretsiz)

Ayarlar → **Bildirimler** kartından her cihaz kendi bildirimini açabilir. VAPID anahtarları sunucuda üretilir ve `data.json` içinde saklanır (bu dosyayı yedeklerken gizli tutun; anahtarlar değişirse cihazların yeniden abone olması gerekir). Abonelikler yine `data.json`'da tutulur, API durumu yanıtında dışarı verilmez.

Önemli koşullar:

- Push, tarayıcı güvenlik kuralı gereği **https://** adresi veya **localhost** üzerinden çalışır. Ev ağında düz `http://192.168.x.x:3000` adresiyle abonelik açılamaz; ev dışından erişim için Tailscale'in HTTPS sunumu gibi güvenli bir adres kullanın.
- iPhone/iPad'de push yalnızca **ana ekrana eklenmiş** PWA'da çalışır (iOS 16.4+).
- Docker kurulumunda bağımlılıklar imaj içinde kurulur (`npm ci`); elle çalıştırmada `npm install` yeterlidir.

## Aile dışındayken erişim

Uygulama evdeki bir bilgisayarda/NAS'ta çalışırsa aile bireylerinin ev dışından erişimi için [Tailscale](https://tailscale.com/) gibi basit bir özel ağ (VPN) önerilir: sunucuyu çalıştıran cihaza Tailscale kurun, aile bireyleri de uygulamayı kursun ve `http://<cihazın-tailscale-ip>:3000` adresinden bağlansın.

> Sunucuyu doğrudan internete açacaksanız mutlaka HTTPS'li bir ters vekil (reverse proxy) arkasına koyun; düz HTTP yalnızca ev ağı / Tailscale gibi kapalı ağlarda kullanılmalıdır.

## Veri, yedek ve silme

- **Yedek:** `data.json` dosyasını kopyalamanız yeterlidir. Geri yüklemek için dosyayı yerine koymanız yeter (uygulamayı yeniden başlatın). Bozuk ana dosya durumunda sunucu otomatik olarak `data.json.bak` yedeğine döner.
- **Otomatik silme:** Alınan ürünler, Ayarlar → Kurucu ayarları'ndaki süre dolunca (varsayılan 7 gün) silinir. Süre 1/3/7/14/30 gün, "hemen" veya "otomatik silme yok" olarak ayarlanabilir; ayrıca **"Alınanları Şimdi Temizle"** düğmesi vardır. Bekleyen ürünler silinmez. Fiyat özetleri (ürün+market başına son 10 alım) ürünler silinse bile karşılaştırma için saklanır.
- **PIN:** Ayarlardan açılıp kapatılabilir. Açıkken PIN'li üyelerden PIN istenir; PIN'siz üye ilk girişte PIN belirler. Kurucu, üyelerin PIN'ini sıfırlayabilir.
- **PIN unutulursa (kurucu kurtarma):** PIN sıfırlama yalnızca kurucu oturumuyla yapılabildiği için kurucu PIN'ini unutursa sunucuyu durdurup `data.json` dosyasını bir metin düzenleyiciyle açın: `family.pinRequired` değerini `false` yapın (veya ilgili üyenin `pinHash` alanını silin), kaydedip sunucuyu yeniden başlatın. Aynı dosyadaki `family.inviteCode` herkesin oturumu kapalıyken giriş için gereken davet kodudur — bu dosyayı aileyle paylaşmayın.

## GitHub kullanımı

Proje kökünde `git init` ile yerel depo hazırdır; `data.json` ve `frequent.json` `.gitignore` ile hariç tutulur (veri repoya girmez). GitHub'da boş bir depo oluşturup bağlayabilirsiniz:

```bash
git remote add origin https://github.com/<kullanici-adiniz>/alisveris-listesi.git
git push -u origin main
```

(Not: GitHub Pages yalnızca statik sayfa sunabildiği için bu uygulama Pages ile **çalışmaz**; sunucunun `node server.js` veya Docker ile bir cihazda çalışması gerekir. GitHub, kod deposu olarak kullanılır.)

## Testler

```bash
node --test test/
```

## Proje yapısı

```
server.js                  Bağımlılıksız Node sunucusu (API + SSE + JSON veri katmanı)
public/
  index.html               Tek sayfa arayüz iskeleti
  app.js                   Ön yüz mantığı (giriş, listeler, fiyat karşılaştırma, ayarlar)
  styles.css               Mobil öncelikli stil
  sw.js                    PWA service worker
  manifest.webmanifest     PWA bildirimi
  icon.svg                 Uygulama ikonu
test/server.test.js        Birim + entegrasyon testleri
PLAN.md                    Uygulama planı ve kararlar
data.json                  Çalışma verisi (otomatik oluşur, repoya girmez)
frequent.json              Sık alınanlar şablonları (data.json ile aynı klasörde, repoya girmez)
```

## Ortam değişkenleri

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | `3000` | Dinlenecek port |
| `HOST` | `0.0.0.0` | Dinlenecek arayüz |
| `DATA_FILE` | `./data.json` | Veri dosyasının yolu |
