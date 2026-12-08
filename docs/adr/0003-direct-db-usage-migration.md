# Kullanım taşıma doğrudan veritabanında, lifecycle'sız

Kullanım taşıma morph tablosunu (`files_related_morphs` / `files_related_mph`) ve metin alanlarını doğrudan veritabanında günceller; entityService / Document Service kullanılmaz, bu yüzden içerik lifecycle'ları tetiklenmez. Performans birinci öncelik: tüketici üretimde OOM ve GC kaynaklı yavaşlama yaşadı, ve servis katmanı her entry'yi tüm ilişkileriyle yükler. Lifecycle'a bağlı entegrasyonlar (Meilisearch reindex gibi) için etkilenen entry'lerin listesi bir `afterMigrate` config hook'una ve bir Strapi event'ine verilir.

## Consequences

- Lifecycle'a güvenen üçüncü parti plugin'ler değişikliği kendiliğinden görmez; tüketicinin `afterMigrate` ile bağlaması gerekir. Bu README'de açıkça belirtilmeli.
