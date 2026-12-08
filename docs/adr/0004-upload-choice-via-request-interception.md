# Yükleme seçimi upload isteğinin içinde taşınır

Strapi upload modalında (v4 4.26.2 ve v5) injection zone yok. Plugin modala DOM üzerinden kendi şeridini/rozetlerini ekler ve `XMLHttpRequest.send`'i sararak her dosyanın upload isteğindeki `fileInfo` alanına `webpify: { convert, quality }` ekler; sunucu bunu `image-manipulation.optimize` override'ında okur. Modal her dosyayı ayrı istekle gönderdiği ve `fileInfo`'daki ek alanlar doğrulamadan geçtiği için seçim, dosyanın kendisine kesin olarak bağlanır.

## Considered Options

- **Intent tablosu** (kullanıcı + dosya adı + boyut, TTL 10 dk): aynı ad/boyutta dosyalar çakışır, ayrı veri modeli ve temizlik gerektirir. Reddedildi.
- **Strapi'nin Upload butonunu değiştirmek**: en kırılgan seçenek. Reddedildi.

## Consequences

- Strapi istek biçimini değiştirirse seçim sunucuya ulaşmaz; bu durumda sunucu `convertOnUpload` varsayılanını uygular (kademeli bozulma). Rozet bulunamazsa yalnızca şerit, şerit de bulunamazsa yalnızca sunucu varsayılanı çalışır.
- Modal dışı yüklemeler (REST, programatik, Replace media) aynı varsayılana uyar; API istemcileri `fileInfo.webpify.convert=false` ile kapatabilir.

## Implementation note (v4 #6, v5 #7)

`fileInfo.webpify` is dropped by Strapi's `formatFileInfo` before `image-manipulation.optimize` runs, so the server cannot read it there. The plugin wraps `upload.upload` and `upload.replace`, records `temp file path -> fileInfo.webpify` in a map for the duration of the call, and the `optimize` override looks the choice up through `file.filepath`. Consequences: the REST `/api/upload` schema strips unknown `fileInfo` keys, so REST and programmatic uploads use the configured default; per-file overrides work on the admin routes only. Replace media never converts (the file keeps its own format and the skip reason `replace` is logged).
