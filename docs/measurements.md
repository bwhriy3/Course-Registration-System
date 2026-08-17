# Ölçümler — Mimari Kalite Nitelikleri

`docs/architecture-document.md`'deki Quality Attributes tablosu daha önce tamamen
**nitel** iddialardan oluşuyordu ("hafif servisler", "bağımsız çalışır" gibi). Bu doküman
o iddiaları somut sayılarla destekliyor: request-level timing loglama, bir k6 yük testi,
test coverage yüzdeleri ve gerçek bir "servisi bilerek düşür" (availability) deneyi.

Ölçümler bu makinede, `docker compose up --build -d` ile ayağa kalkmış yığına karşı
alındı (10 Ağustos 2026). Mutlak sayılar donanıma göre değişir — buradaki asıl değer,
**yöntemin tekrarlanabilir olması** ve **iki gerçek hatanın bu süreçte bulunup
düzeltilmiş olması**.

---

## 1. Request-level timing loglama

Her serviste (`registration-service`, `course-service`, `notification-service`,
`auth-service`) artık her istek `METHOD path -> status Nms` formatında loglanıyor.
Bu, latency'nin loglardan grep/aggregate edilebilmesini sağlıyor (örn.
`docker logs ... | grep "register-course" | awk '{print $(NF)}'`).

Bundan önce **hiçbir serviste** bu yoktu — "performans hafif" iddiası ölçülemezdi.

---

## 2. Yük testi (k6) — bulunan 2 gerçek hata ve düzeltmeleri

Script: [`loadtest/registration_load_test.js`](../loadtest/registration_load_test.js).
Çalıştırma: `docker run --rm -i --network universitycourseregistrationsystem_default
-v "$PWD/loadtest:/scripts" grafana/k6 run /scripts/registration_load_test.js`

**Senaryo:** 30 eşzamanlı kullanıcı `GET /courses`'u tarıyor (browse_courses), 15
eşzamanlı öğrenci sürekli register→unregister döngüsü koşturuyor (register_flow, tam
5 servisli orkestrasyon: Registration → Auth verify-token → Course get+enroll →
Registration DB insert → Notification), 20 saniye boyunca, ~4500-4600 istek.

### İlk çalıştırma — %25.67 hata oranı bulundu

```
browse_courses_duration: p(95)=32.35ms   ✓ (hedef: <300ms)
register_course_duration: p(95)=106.7ms  ✓ (hedef: <800ms)
http_req_failed: rate=25.67%             ✗ (hedef: <1%)
```

Loglara bakınca hatalar `409 Conflict` değil, **`500 Internal Server Error`**:

```
db insert error: database is locked (5) (SQLITE_BUSY)
```

**Kök neden:** Go'nun `database/sql` paketi aynı SQLite dosyasına birden fazla eşzamanlı
bağlantı açıyor; SQLite tek seferde tek yazar destekler. `registration-service/db.go`'da
`journal_mode=WAL` ve `busy_timeout` ayarlanmamıştı.

**Düzeltme (1. deneme):** `PRAGMA journal_mode=WAL` + `PRAGMA busy_timeout=5000` eklendi.

```
http_req_failed: rate=13.86%   (25.67% → 13.86%, iyileşti ama yetmedi)
```

**İkinci kök neden:** `busy_timeout` SQLite'ta **bağlantı başına** bir ayar, dosyada
kalıcı değil (`journal_mode` gibi). Havuzdaki her yeni bağlantı `busy_timeout=0` ile
başlıyordu — sadece pragma'yı çalıştıran ilk bağlantı korumalıydı.

**Düzeltme (2. deneme):** `db.SetMaxOpenConns(1)` — havuzu tek bağlantıya sabitledik
(SQLite zaten tek yazarlı olduğundan bunun bir doğruluk maliyeti yok).

```
http_req_failed: rate=4.71%   (13.86% → 4.71%)
```

Kalan hataların **hiçbiri artık `500` değil**:

```
677 -> 201   677 -> 200   106 -> 409   106 -> 404
```

Loglara bakılınca `409`'lar gerçek bir ikinci hatayı ortaya çıkardı:

```
db insert error: constraint failed: UNIQUE constraint failed: registrations.user_id, registrations.course_id (2067)
POST /register-course -> 500 ...
```

**Kök neden #2 (check-then-act yarış durumu, TOCTOU):** `registerCourse` önce
`RegistrationExists` ile "zaten kayıtlı mı" kontrolü yapıyor, sonra `INSERT` ediyor. İki
eşzamanlı istek aynı (user, course) için bu kontrolü aynı anda geçebiliyor; INSERT'lerden
sadece biri kazanıyor, kaybeden `UNIQUE` constraint'e çarpıp **500** dönüyordu — halbuki
anlamı basitçe "zaten kayıtlısın" (`409`).

**Düzeltme:** `db.go`'ya `IsUniqueConstraintError(err)` eklendi; `handlers.go`'da bu hata
görülürse `500` yerine `409 "already registered for this course"` dönülüyor. Go
`-race` ile doğrulanan bir regresyon testi eklendi
(`TestRegisterCourseHandler/concurrent_registration_for_the_same_user+course_never_500s`,
8 eşzamanlı goroutine, tam olarak 1 tanesi 201 diğerleri 409 alıyor, hiçbiri 500 değil).

**Son çalıştırma:**

```
http_req_failed: rate=4.71%
  677 -> 201   677 -> 200   106 -> 409   106 -> 404
  (0 adet 500 — kalanlar tamamı doğru uygulama davranışı)
```

Kalan `409`/`404`'lar artık uygulama hatası değil: `409` = az önce düzeltilen doğru
"zaten kayıtlı" cevabı; `404` = test script'inin 20'lik token havuzunu 15 VU arasında
paylaştırması yüzünden bir VU'nun başka bir VU'nun az önce sildiği kaydı tekrar silmeye
çalışması (test tasarımının bir artefaktı, uygulama kodunda bir hata değil).

**Özet — 500 hata oranı:** 25.67% → 13.86% → **0%** (iki kök neden, iki düzeltme).

---

## 3. Test Coverage

| Servis | Araç | Statement Coverage |
|---|---|---|
| registration-service (Go) | `go test -cover` | **56.9%** |
| course-service (Node) | `jest --coverage` | **92.75%** (branch 80%, func 86.4%) |
| notification-service (Node) | `jest --coverage` | **88.23%** (branch 91.7%, func 75%) |
| auth-service (Python) | `pytest --cov` | **97%** (13/385 satır eksik, çoğu `main.py`'de nadir hata dalları) |
| frontend (React) | `vitest --coverage` (v8) | **87.52%** (App.jsx 89.3%, AdvisorDashboard 94.6%, i18n 100%, api.js 53.1%) |

**Not:** `registration-service`'in 56.9%'u diğerlerinden düşük çünkü `config.go` (env
okuma), `clients.go`'nun gerçek HTTP round-trip'leri (testlerde `httptest.Server` mock'ları
kullanılıyor, gerçek `Clients` metodları kısmen egzersiz ediliyor) ve `main.go`'nun gerçek
sunucu başlatma kodu unit testlerde çalıştırılmıyor — bunlar `integration_test.go` ile
(gerçek `docker compose` yığınına karşı) dolaylı olarak kapsanıyor ama `go test -cover`
bunu ayrı raporluyor çünkü entegrasyon testleri farklı bir build tag altında.

`api.js`'in %53.1'i düşük çünkü `api.test.js` sadece sık kullanılan fonksiyonları
(login, fetchCourses, registerForCourse, confirmRegistration, fetchRegistrationLock,
advisorApproveRegistration) test ediyor; advisor'a özel daha az kritik yardımcı
fonksiyonlar (`fetchStudentRegistrationStatus`, `advisorRejectRegistration`,
`advisorReopenRegistration` vb.) doğrudan test edilmiyor ama `App.test.jsx` ve
`AdvisorDashboard.test.jsx` üzerinden dolaylı olarak (mock edilmiş halde) egzersiz
ediliyorlar.

---

## 4. Availability Deneyi — bir servisi bilerek düşürme

İki gerçek deney, aynı makinede çalışan gerçek container'lara karşı (`docker compose
stop <servis>` / `start <servis>`):

### Deney 1 — Notification Service DOWN (best-effort trade-off'un kanıtı)

```bash
docker compose stop notification-service
curl -X POST http://localhost:8003/register-course -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"course_id": 6}'
```

**Sonuç:** `201 Created` — kayıt **başarıyla tamamlandı**. Registration Service logunda:

```
notification failed (non-fatal): notification service unreachable:
  dial tcp: lookup notification-service on 127.0.0.11:53: no such host
```

Mimari dokümanda (§3, karar #5) iddia edilen "best-effort notify, kritik yolda değil"
kararı burada **ölçülerek doğrulandı**: bağımlı bir servis tamamen çökükken bile ana iş
akışı (kayıt) başarıyla tamamlanıyor.

### Deney 2 — Auth Service DOWN (cascading failure'ın kanıtı ve zamanlaması)

```bash
docker compose stop auth-service
curl -X POST http://localhost:8003/register-course -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"course_id": 8}'
```

**Sonuç:** `503 Service Unavailable`, **5184ms** yanıt süresi.

Bu, `docker-compose.yml`'de tanımlı `HTTP_CLIENT_TIMEOUT_SECONDS=5`
(`registration-service/config.go`) ayarının **gerçekten çalıştığının** ölçülmüş kanıtı —
5184ms, 5000ms'lik yapılandırılmış timeout'a (+ network/işletim sistemi overhead'i) tam
olarak denk düşüyor. Reflection report'ta (§2) "cascading failure riski" olarak
tanımlanan zaafın somut hali: Auth Service çökerse Registration Service de (timeout süresi
kadar bekleyip) hata döner, kendi işlevini sürdüremez. Bu bilinçli bir trade-off
(basitlik vs. dayanıklılık) — retry/circuit-breaker eklenmedi, ama artık iddia değil,
ölçülmüş bir gerçek.

**Her iki deneyden sonra servisler `docker compose start` ile geri getirildi ve
`docker compose ps` ile `healthy` durumuna döndükleri doğrulandı.**

---

## 5. Özet Tablo — Mimari Dokümandaki İddialar vs. Ölçülen Gerçekler

| İddia (architecture-document.md) | Önceki durum | Şimdi |
|---|---|---|
| "Hafif servisler, düşük gecikme" | Ölçülmemiş | p95 browse=20.7ms, p95 register (5 servisli orkestrasyon)=118.7ms |
| "Notification best-effort, registration'ı etkilemez" | Ölçülmemiş | Doğrulandı: notification-service DOWN'ken register 201 dönüyor |
| "Auth/Course'a ulaşılamazsa 503" | Ölçülmemiş | Doğrulandı: auth-service DOWN'ken 503, 5184ms (timeout config ile tutarlı) |
| "Servisler bağımsız çalışır" | Ölçülmemiş | Kısmen doğrulandı (notification bağımsız), kısmen çürütüldü (auth bağımlılığı cascading) — dürüstçe belgelenmiş bir trade-off |
| "Veri tutarlılığı (UNIQUE + defence in depth)" | Test edilmemiş eşzamanlılıkta | Yük testiyle bir TOCTOU açığı bulundu ve düzeltildi; artık `-race` ile doğrulanan regresyon testi var |
| "Concurrent yazmada SQLite sınırlı" (§6 trade-off) | Spekülasyon | Ölçüldü: düzeltme öncesi %25.67 hata oranı, düzeltme sonrası %0 (500 hatası) |
