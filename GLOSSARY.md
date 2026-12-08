# Webpify

Strapi Media Library içindeki png/jpg/jpeg görselleri WebP'ye çeviren plugin. Yüklemede dönüştürür; mevcut medyayı orijinali koruyarak çiftlere dönüştürür ve kullanımları taşır.

## Language

### Dosyalar

**Orijinal**:
Dönüştürülen png, jpg veya jpeg medya dosyası.
_EN_: Original
_Avoid_: Kaynak, eski dosya

**WebP kopyası**:
Toplu dönüşümün bir Orijinal'den ürettiği ayrı WebP medya dosyası.
_EN_: WebP copy
_Avoid_: Türev, varyant, format (Strapi'de "format" thumbnail/small/medium/large boyutları demektir)

**Çift**:
Toplu dönüşümün kaydettiği Orijinal → WebP kopyası bağı. Adları benzeyen ama plugin'in üretmediği dosyalar Çift değildir.
_EN_: Pair
_Avoid_: Duplicate, kopya (gerçek içerik kopyası anlamında)

### Kullanım

**Kullanım**:
Bir içerik kaydından bir dosyaya verilen bağlantı; ya bir media alanı bağlantısı ya da metin içindeki URL'si.
_EN_: Usage
_Avoid_: Referans, ilişki

**Kullanım taşıma**:
Bir Orijinal'in tüm kullanımlarını WebP kopyasına aktarmak.
_EN_: Usage migration
_Avoid_: Değiştirme, replace

**Geri alma**:
Bir Çift'te kullanımları WebP kopyasından Orijinal'e geri taşıyıp WebP kopyasını kaldırmak.
_EN_: Revert
_Avoid_: Undo, rollback

### Dönüşüm

**Yükleme anı dönüşümü**:
Yüklenen görselin Strapi'ye girmeden WebP'ye çevrilmesi; Orijinal saklanmaz, Çift oluşmaz.
_EN_: Upload-time conversion
_Avoid_: Otomatik dönüşüm

**Aday**:
Toplu dönüşüme girebilecek Orijinal; hariç tutulan bir klasörde olmayan ve henüz Çift'i bulunmayan png, jpg veya jpeg dosyası.
_EN_: Candidate

**Toplu dönüşüm**:
Media Library'de zaten bulunan Orijinaller için WebP kopyası üretip kullanımları taşıyan iş.
_EN_: Bulk conversion
_Avoid_: Migration, batch job
