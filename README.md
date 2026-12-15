# Dönüş Rehberi (prototip)

Dönüşü gerçek sokak fotoğrafı üzerinde okla gösteren, Türkçe sesli web uygulaması. iPhone ve Android'de tarayıcıdan açılır.

- Bilgisayarda: `node serve.mjs`, sonra http://localhost:5178
- Test: `node --test test/`
- Telefonda GPS yalnızca **https** adreste çalışır.

## Mapillary anahtarı (kartsız, önerilen)

1. mapillary.com'da ücretsiz hesap aç, https://www.mapillary.com/dashboard/developers sayfasına git.
2. "Register application" ile uygulama kaydet. Yalnızca okuma izni yeter.
3. "Client Token" (MLY|…) değerini uygulamanın Ayarlar ekranına yapıştır. Koda yazma.

Herkes anahtarsız kullansın istenirse aynı değer `js/config.js` içine konur. O dosya herkese açıktır; kötüye kullanılırsa Mapillary'deki kayıt silinip yenisi alınır.

Fotoğraflar CC BY-SA 4.0: çeken kişi ve Mapillary fotoğrafın altında yazmalı.

## Google Street View anahtarı (kart ister)

1. console.cloud.google.com adresinde proje aç, faturalandırma hesabı bağla.
2. Yalnızca **Street View Static API**'yi aç.
3. API anahtarı oluştur. Uygulama kısıtı: "Web siteleri" ve uygulamanın adresi. API kısıtı: yalnızca Street View Static API.
4. Günlük kota koy ve bütçe uyarısı ekle. Bütçe uyarısı harcamayı durdurmaz, kota durdurur.
5. Anahtarı uygulamada Ayarlar ekranına yapıştır. Koda yazma.

## Servisler

| İş | Kaynak |
| --- | --- |
| Rota | routing.openstreetmap.de (OSRM), trafik bilgisi yok |
| Adres arama | photon.komoot.io |
| Harita | OpenStreetMap |
| Fotoğraf | Mapillary ya da Google Street View Static API |

Rota planın aksine Google'dan gelmez: Google şartları içeriğinin sesli okumada kullanılmasını ve Street View'un Google dışı haritayla aynı ekranda gösterilmesini yasaklar. Herkese açmadan önce şartlar yeniden incelenmeli. Ücretsiz servisler deneme içindir, çok kullanıcıya uygun değildir.

## Fotoğraf ve ok

- Her dönüş için rota üzerindeki birkaç noktaya ücretsiz metadata sorgusu yapılır; rotaya en yakın, tercihen Google çekimi seçilir. 7 metreden uzak çekim gösterilmez.
- Rota, kamera açısına göre yolun üstüne şerit olarak çizilir; ok dönüşün fotoğraftaki yerinde durur. Hesap zemini düz sayar, dik yokuşta kayma olabilir.
- Maps Demo Key (kartsız) Street View'u kapsamaz; faturalandırmalı anahtar gerekir.
- Anahtar yokken kartta "Gerçek sokak görüntüsünü aç" düğmesi Google Haritalar'ı doğru yere ve yöne bakarak açar (üstünde ok olmaz).
