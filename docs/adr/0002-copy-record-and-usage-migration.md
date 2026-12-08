# Toplu dönüşüm yerinde güncelleme değil, yeni kayıt + kullanım taşıma

Toplu dönüşüm mevcut dosya kaydını yerinde WebP'ye çevirmez; ayrı bir WebP kopyası kaydı açar, Orijinal'in kullanımlarını (media alanı bağlantıları ve metin içi URL'ler) ona taşır ve Orijinal'i kullanımsız bırakır. Kullanıcı Media Library'de Çiftleri yan yana görüp neyi sileceğine kendisi karar vermek istiyor; ayrıca Geri alma kullanımları geri taşımaktan ibaret olur ve dosya kaybı riski olmaz.

## Considered Options

- **Yerinde güncelleme** (aynı kayıt, yeni dosya/URL): daha basit ve kullanım taşıma gerektirmez, ama Orijinal kaybolur, Çift gösterilemez ve geri dönüş için yedek gerekir. Terk edildi.

## Consequences

- Silinene kadar depolamada iki dosya durur; Orijinallerin temizliği her zaman kullanıcı seçimiyle yapılır.
- v5 Content History anlık görüntüleri dosyalara id ile bağlıdır; Orijinal silinirse eski sürümlerde o görsel "eksik" görünür.
