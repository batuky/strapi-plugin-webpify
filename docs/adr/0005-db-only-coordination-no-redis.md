# Koordinasyon için Redis yok, sadece veritabanı

Çok pod'lu kurulumlarda Toplu dönüşümün tek pod'da çalışması plugin'in kendi tablosundaki heartbeat'li bir kilit satırıyla sağlanır; iş ve dosya durumu da veritabanında tutulur (kaldığı yerden devam, idempotent). Redis'in burada performans avantajı önemsiz ve genel amaçlı bir npm paketinde ek altyapı şartı kurulum yükü getirir. Yükleme seçimi için ayrı bir depoya gerek kalmadı (bkz. ADR 0004).
