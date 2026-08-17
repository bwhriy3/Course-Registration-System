# Reflection Report

**Ders:** SFWE415 – Software Architecture
**Proje:** Mini Kurs Kayıt Sistemi — Service-Oriented Architecture (SOA)

---

## 1. Genel Değerlendirme

Bu proje kapsamında, bir üniversitenin ders kayıt sürecini modelleyen, 4 bağımsız
backend servisinden ve bir React frontend'inden oluşan bir SOA sistemi tasarlandı ve
implemente edildi: Auth Service (Python/FastAPI), Course Service (Node.js/Express),
Registration Service (Go), ve Notification Service (Node.js/Express). Her servis kendi
SQLite veritabanına sahip (database-per-service) ve REST API üzerinden haberleşiyor.
Sistem sadece bir "ders kayıt CRUD uygulaması" değil, gerçek bir akademik sürecin
(öğrenci ders seçer → danışman onaylar/reddeder → dönem sonunda yeniden açılır) durum
makinesini de modelliyor. Bu, projeye mimari açıdan salt teknik bir SOA örneğinin
ötesinde bir iş süreci karmaşıklığı kattı ve servis sınırlarının nereye çizileceği
sorusunu daha gerçekçi hale getirdi.

Projenin amacı yalnızca çalışan bir sistem üretmek değil, mimari kararların gerekçelerini
açıkça ortaya koymak ve bu kararların doğruluğunu iddia etmek yerine ölçmekti. Bu yüzden
projeye ~95 birim/entegrasyon testi ve ayrı bir k6 yük testi eklendi; bu yük testi
sırasında sistemde gerçekten var olan iki eşzamanlılık hatası (concurrency bug) tespit
edilip düzeltildi (bkz. §3 ve [`docs/measurements.md`](measurements.md)). Bu deneyim,
mimari kararların "kağıt üzerinde doğru görünmesi" ile "yük altında doğru davranması"
arasındaki farkı somut biçimde gösterdi.

## 2. Öğrenilenler

- **Servis sınırlarını çizmek zor bir mimari karardır.** Kapasite kontrolünü Registration
  Service'te mi yoksa Course Service'te mi yapmak gerektiği net değildi; sonunda kapasite
  artırma işlemini Course Service'e taşıyarak (`POST /courses/:id/enroll`) veri
  tutarlılığının sahibi olan servisin bu işlemi de yönetmesini sağladık. Bu, "her servis
  kendi verisinin tek sahibidir" prensibini pratikte uygulamayı gerektirdi. Benzer bir
  karar, ders seçimi onay/red iş akışı için de verildi: danışmana öğrencinin ders
  listesini doğrudan değiştirme yetkisi vermek yerine (ki bu Registration Service'in veri
  sahipliğini ihlal ederdi), danışmana sadece öğrencinin kendi yaptığı seçimi
  onaylama/reddetme yetkisi tanındı (`registration_locks` state machine).
- **Senkron servisler arası iletişim, cascading failure riski taşır.** Registration Service,
  Auth ve Course servislerine bağımlı olduğu için, bu servislerden biri çökerse kayıt akışı
  da çöker. Bunu, timeout'lar (5 saniye) ve açık hata kodları (503 Service Unavailable,
  409 Conflict) ile yönetilebilir hale getirmeye çalıştık, ama gerçek bir üretim
  sisteminde circuit breaker veya retry/backoff gibi ek dayanıklılık desenleri
  gerekirdi. Bu riski somut olarak ölçmek için auth-service'i bilerek durdurup
  Registration Service'in verdiği yanıtı gözlemledik: 503 hatası, yapılandırılan 5
  saniyelik timeout ile tutarlı bir gecikmeyle döndü — yani sistem "sessizce takılmak"
  yerine öngörülebilir şekilde başarısız oldu (fail predictably), ki bu availability
  açısından kritik bir tasarım hedefiydi.
- **Farklı dillerle çalışmak (Python, Node.js, Go) servisler arası sözleşmenin önemini
  gösterdi.** Ortak bir JSON şeması ve tutarlı hata formatı olmadan servisler arası
  entegrasyon çok daha kırılgan olurdu. Go'nun statik tipli doğası ile Python/Node.js'in
  dinamik tipli doğası arasındaki fark, özellikle JWT payload'ının ve hata gövdelerinin
  ayrıştırılmasında (parsing) dikkatli davranmayı gerektirdi.
- **JWT doğrulamasını merkezi tutmak (Auth Service'te `/verify-token`)** secret paylaşımını
  önledi, ama her kayıt isteğinde ekstra bir network call'a mal oldu — güvenlik ve
  performans arasında bilinçli bir trade-off yapıldı. Alternatif olarak JWT secret'ı tüm
  servislere dağıtıp yerel doğrulama (stateless) yapmak performansı artırırdı, ama secret
  sızıntı yüzeyini genişletirdi; küçük ölçekli bir sistemde güvenliği önceliklendirdik.
- **Ölçmeden "scalable" veya "reliable" demek boş bir iddiadır.** Yük testinden önce
  sistemin eşzamanlı yazmalar altında nasıl davrandığına dair sadece varsayımlarımız
  vardı. k6 ile 45 eşzamanlı kullanıcı simüle ettiğimizde, SQLite'ın varsayılan
  yapılandırmasının eşzamanlı yazmaların %25.67'sinde `SQLITE_BUSY` hatası verdiğini
  gördük — bu, mimari dokümanda "SQLite kullanıyoruz çünkü basit" demekle yetinmenin
  yetersiz olduğunu, gerçek bir trade-off analizinin ölçümle desteklenmesi gerektiğini
  öğretti.

## 3. Karşılaşılan Zorluklar

- Go'da SQLite kullanmak için CGO gerektirmeyen `modernc.org/sqlite` sürücüsünü seçmek
  gerekti, çünkü Docker imajını basit tutmak (Alpine + `CGO_ENABLED=0`) istedik. Bu,
  derleme zincirine bir C derleyicisi eklemeden statik bir Go binary üretmemizi sağladı.
- Notification Service'i best-effort yaparak (hata registration'ı geri almasın) fault
  tolerance ile veri tutarlılığı arasında bir denge kurduk — bu, dağıtık sistemlerde
  "distributed transaction" problemi ile ilk kez pratik olarak karşılaşmamızı sağladı.
  İki farklı veritabanına (registration.db ve course.db) yazan bir işlemin atomik
  olmaması, kısmi başarısızlık senaryolarını (kayıt oluşturuldu ama bildirim gitmedi)
  bilinçli olarak kabul etmemizi gerektirdi.
- k6 yük testi sırasında bulunan iki gerçek hata, kod incelemesiyle asla
  yakalanamayacak türden hatalardı: (1) SQLite'ın tek yazarlı doğası ile Go'nun
  varsayılan connection pool davranışı çakışıyordu (`busy_timeout` bağlantı başına bir
  ayar olduğu için birden fazla açık bağlantı bu ayarı etkisiz kılıyordu); (2)
  check-then-act deseniyle yazılmış "zaten kayıtlı mı?" kontrolü, iki eşzamanlı isteğin
  aynı anda kontrolü geçip veritabanı `UNIQUE` kısıtına çarpmasına (TOCTOU race
  condition) yol açıyor ve bu da öğrenciye anlamsız bir `500 Internal Server Error`
  olarak dönüyordu. Her iki hata da düzeltildi ve `-race` bayrağıyla çalışan bir
  regresyon testiyle doğrulandı.
- Danışman-öğrenci ilişkisini modellemek başlangıçta öngörülenden daha fazla durum
  yönetimi gerektirdi: bir öğrencinin ders seçimi "none / pending / approved / rejected"
  durumları arasında geçiş yapabiliyor ve her geçişin hangi rolden (student/advisor)
  tetiklenebileceği ayrı ayrı yetkilendirilmesi gerekiyordu.

## 4. Mimari Kararların Değerlendirilmesi

Projenin en değerli çıktılarından biri, mimari kararların iddia edilmekle kalmayıp
sistematik olarak değerlendirilmiş olmasıdır (bkz. CLO5). Bunun için üç farklı yöntem
kullanıldı:

1. **Yük testi (k6):** 45 eşzamanlı kullanıcıyla p95 gecikme ölçümleri alındı
   (browse=20.7ms, register=118.7ms) ve eşzamanlılık hataları tespit edildi.
2. **Kontrollü hata enjeksiyonu:** notification-service ve auth-service kasıtlı olarak
   durdurularak, sistemin geri kalanının bu servislerin yokluğuna nasıl tepki verdiği
   gözlemlendi (best-effort notification → kayıt yine başarılı; auth-service down →
   503 ile öngörülebilir başarısızlık).
3. **Test coverage ölçümü:** her serviste birim test kapsamı ölçülerek (%56.9–%97)
   maintainability için dolaylı ama somut bir gösterge elde edildi.

Bu üç yöntem birlikte, mimari dokümanda yazılan iddiaların (scalability, availability,
fault tolerance) sadece teorik değil, ölçülmüş iddialar olmasını sağladı.

## 5. Gelecek İyileştirmeler

- **Event-Driven Architecture'a geçiş:** Notification Service çağrısı şu an senkron ve
  best-effort. Bunun yerine Registration Service bir `course.registered` event'i
  RabbitMQ'ya publish edebilir, Notification Service bu event'i asenkron tüketebilir.
  Bu, senkron bağımlılığı tamamen kaldırır ve dersin EDA seçeneğine de uyar.
- **Circuit breaker / retry-backoff:** Registration Service'in Auth ve Course
  servislerine yaptığı çağrılara bir circuit breaker deseni eklemek, bir alt servis
  kısa süreliğine yavaşladığında tüm isteklerin timeout'a düşmesini önleyebilir.
- **Merkezi veritabanından yatay ölçeklenebilir bir çözüme geçiş:** SQLite yerine
  PostgreSQL gibi eşzamanlı yazmaları daha iyi destekleyen bir veritabanına geçmek,
  ölçülen `SQLITE_BUSY` sınırlamasını üretim ölçeğinde ortadan kaldırır.
- **Merkezi log/metrik toplama:** Şu an her servis kendi konsoluna log basıyor; bir
  ELK/Grafana stack'i ile merkezi gözlemlenebilirlik (observability) eklemek,
  gerçek bir üretim ortamında hata ayıklamayı kolaylaştırır.

## 6. Sonuç

Proje, SOA mimarisinin temel prensiplerini (servis bağımsızlığı, database-per-service,
gevşek bağlılık, açık API sözleşmeleri) küçük ölçekte ama somut ve ölçülmüş şekilde
göstermeyi başardı. Yük testi sırasında bulunan ve düzeltilen iki gerçek eşzamanlılık
hatası, mimari kararların sadece tasarım aşamasında değil, uygulama ve doğrulama
aşamasında da sürekli gözden geçirilmesi gerektiğini kanıtladı. Gelecekte bu sistemi bir
mesaj kuyruğu (RabbitMQ) ile event-driven mimariye çevirmek, servisler arası senkron
bağımlılığı azaltacak ve dayanıklılığı artıracaktır.
