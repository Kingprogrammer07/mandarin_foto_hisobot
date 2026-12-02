# HANDOFF.md — Reys Hisoboti v2 AI & Developer Handoff Guide

> **DIQQAT / QOIDA**: Har qanday AI agent yoki dasturchi loyihaga o'zgartirish kiritganda, ushbu faylni (`HANDOFF.md`), shuningdek `AGENTS.md` va `CLAUDE.md` fayllarini yangilashi **shart**. Ushbu hujjatlar har doim codebase ning joriy holatini 100% to'g'ri aks ettirishi lozim.

---

## 1. Loyihaning Maqsadi va Umumiy Ko'rinishi

Bu loyiha yuk tashuvchilar va omborlar uchun xizmat qiladigan **"Reys hisoboti" (Trip Reports)** tizimidir. U:
1. **Telegram Bot (aiogram 3)** — faqat ruxsat berilgan adminlar (`ADMIN_IDS`) uchun ishlaydi, Mini App ochish tugmasini beradi.
2. **Telegram Mini App (WebApp)** — vanilla JavaScript (build-step yo'q), mobil qurilmalarga moslangan, kutilmagan uzilishlarda oflayn ishlash uchun `IndexedDB` ga asoslangan outbox mexanizmiga ega.
3. **Brauzer kirish** — username va 4 xonali PIN yoki WebAuthn (Passkeys) orqali Telegramsiz ham kompyuter/brauzerdan foydalanish imkoniyati.
4. **Cloudflare R2 / S3 Storage** — yuk rasmlarini bulutli obyektlar omboriga (R2) yuklaydi; SQLite BLOB va lokal disk nusxasi ham doim yoziladi.
5. **Durable Telegram Forwarding (Outbox)** — kiritilgan yuklarni tegishli Telegram kanallariga rasmlari va hisob-kitob matni bilan jo'natadi.
6. **Excel va Word Eksport** — Kargolarga tarqatish (`shablon.xlsx`), Obshiy ves (`obshiy_ves_shablon.xlsx`) va Umumiy hisobot (`umumiy_hisobot_shabloni.xlsx`) larni jonli formulalar bilan, shuningdek ko'p reysli filtr Excelini va maxsus reys Word (`.docx`) hisobotini generatsiya qiladi.

---

## 2. Loyiha Tuzilishi (Directory Map)

```text
reys_hisoboti_v2/
├── app/
│   ├── __init__.py
│   ├── __main__.py          # Yagona jarayon: FastAPI + aiogram bot + outbox worker
│   ├── bot.py               # aiogram 3 bot (IsAdmin filtri, WebAppInfo tugmasi)
│   ├── compare.py           # Yuklangan Excel bilan Top / Bizda og'irliklarini solishtirish
│   ├── config.py            # .env o'qish, sozlamalar va kanallar xaritasi
│   ├── db.py                # Asinxron SQLite (aiosqlite) orqali hisobotlar va balans
│   ├── excel_export.py      # Excel (kargo, obshiy, umumiy, filtr) va Word (docx) eksport
│   ├── archive_years.py     # Yopilgan yillar (yil papkalari)
│   ├── monthly_export.py    # Oylik va yillik Excel (kargo bo'yicha C va E yig'indisi)
│   ├── images.py            # Rasmlarni WebP ga o'tkazish (Pillow, pillow_heif)
│   ├── outbox.py            # Telegram kanallariga jo'natuvchi navbat va worker
│   ├── passkeys.py          # WebAuthn passkeys (data/passkeys.json)
│   ├── passwords.py         # PBKDF2-HMAC-SHA256 parol xeshlash
│   ├── queue.py             # arq / Redis asinxron navbat boshqaruvi
│   ├── security.py          # Telegram initData validatsiya, sessiya tokenlari, CSRF
│   ├── server.py            # FastAPI API endpointlari va statik fayllar
│   ├── storage.py           # Cloudflare R2 / S3 asinxron fayl ombori (lokal fallback bilan)
│   └── storage_migrate.py   # Lokal rasmlarni R2 ga xavfsiz ko'chirish vositasi (Zero Data Loss)
├── tests/                   # Pytest avtomatlashtirilgan testlar to'plami
│   ├── test_archive_years.py
│   ├── test_compare.py
│   ├── test_db_and_storage.py
│   ├── test_entries_data.py
│   ├── test_migrate.py
│   ├── test_monthly_export.py
│   ├── test_needed_boxes.py
│   ├── test_server_api.py
│   └── test_webp_conversion.py
├── assets/                  # Excel shablonlari (.xlsx)
├── webapp/                  # Mini App frontend (Vanilla HTML, CSS, JS)
│   ├── css/styles.css       # Dizayn va mavzular (Light/Dark/Auto)
│   ├── js/app.js            # Frontend holat mashinasi, kamera, IndexedDB outbox
│   └── index.html           # Yagona sahifali Mini App interfeysi
├── data/                    # Baza (reys.db), passkeys va lokal rasmlar (gitignored)
├── AGENTS.md                # Agentlar uchun yo'riqnoma
├── CLAUDE.md                # Claude Code yo'riqnomasi (AGENTS.md nusxasi)
├── HANDOFF.md               # Ushbu kontekst topshirish hujjati
└── requirements.txt         # Python paketlar
```

---

## 3. Asosiy Modullar va Arxitektura Tafsilotlari

### A. Yagona Process va Event Loop (`app/__main__.py`)
- FastAPI serveri (`uvicorn`) va aiogram bot (`dp.start_polling(handle_signals=False)`) yagona `asyncio` event loop ichida birgalikda ishlaydi.
- Server ishga tushganda `outbox.ensure_started()` chaqiriladi.

### B. Rasmlar Ombori (`app/storage.py`, `app/storage_migrate.py` & Cloudflare R2)
- Rasmlar Cloudflare R2 bucket-ga yuklanadi.
- **Tartibli Papkalar Ierarxiyasi (Clean Folder Structure)**:
  - Format: `{action}/report_{report_id}/{entry_id}/{idx}.webp`
  - Masalan:
    - `top/report_44/5915/0.webp`
    - `reys/report_44/5916/0.webp`
    - `bizda/report_44/5917/0.webp`
    - `chiqgan/report_44/5918/0.webp`
    - `adjust/report_44/5919/0.webp`
  - Bu orqali Cloudflare Dashboardda har bir bo'lim va hisobot bo'yicha rasmlar alohida papkalarda toza va tartibli saqlanadi.
- **R2 CORS Siyosati (Cross-Origin Resource Sharing)**:
  - Agar rasmlar to'g'ridan-to'g'ri R2 CDN public domenidan (`R2_PUBLIC_URL`) brauzer va Telegram Mini Appga yuklansa, brauzer `fetch()` yoki canvas xatosi bermasligi uchun Cloudflare R2 da quyidagi CORS sozlanishi tavsiya etiladi:
    ```json
    [
      {
        "AllowedOrigins": ["*"],
        "AllowedMethods": ["GET", "HEAD"],
        "AllowedHeaders": ["*"],
        "MaxAgeSeconds": 3600
      }
    ]
    ```
  - Agar `R2_PUBLIC_URL` bo'sh qolsa, FastAPI serveri rasmlarni o'zidan `/api/entry/{id}/photo/{idx}` orqali stream qilib beradi (CORS talab etilmaydi).
- **Graceful Local Fallback**: Agar R2 sozlamalari (`.env`) kiritilmagan bo'lsa yoki R2 vaqtincha uzilsa, tizim avtomatik ravishda lokal diskka (`data/photos/<entry_id>/<idx>`) yozadi.
- **Xavfsiz R2 ga ko'chirish (`python -m app.storage_migrate`)**:
  - **Zero Data Loss Kafolati**: Sukut bo'yicha lokal fayllar va bazadagi BLOB hech qachon o'chirilmaydi.
  - Har bir rasm R2 ga yuklangach, `head_object` orqali baytma-bayt to'liq tekshiriladi; faqat 100% muvaffaqiyatli tekshiruvdan keyingina SQLite da `r2_key`/`r2_url` yoziladi.
  - Jarayon to'xtab qolsa yoki internet uzilsa, qayta ishga tushirish qolgan rasmlardan davom etadi (idempotent).
  - `--dry-run`: hech narsani o'zgartirmasdan holatni ko'rsatish; `--purge-local`: faqat R2 ga yuklangani tasdiqlangach disk nusxasini tozalash.


### C. Ma'lumotlar Modeli va Balans Qoidalari (`app/db.py`)
- **`reports`**: Maksimal 200 ta faol hisobot (`MAX_REPORTS`, env orqali sozlanadi). Limitdan oshsa, eng eskisi yozuvlari va rasmlari (R2 bilan) qo'shilib qattiq o'chiriladi (`_prune`).
- **`inventory`**: `(report_id, tovar_turi) -> weight`.
- **`activity`**: Yozuvlar logi (`reys`, `adjust`, `top`, `topchiqgan`, `bizda`, `chiqgan`, `kg_fix`).
- **`send_queue`**: holatlar — `pending`, `sent`, `canceled`.
- **`app_settings`**: kalit/qiymat sozlamalari (`last_filter_channel`, `archive_year_closed:{yil}`).
- **`needed_boxes`**: reys bo'yicha kerakli karobka kodlari (GG bo'limi).
- **`compare_files`**: solishtirish uchun yuklangan fayllar (II bo'limi).
- **Balans qoidasi**:
  - `reys`: Sof vazn $\text{net} = \text{weight} - \text{coefficient}$. Faqat `net` inventarga qo'shiladi.
  - `adjust`: Bir tovar turidan boshqasiga vazn ko'chiradi. Agar qoldiq yetmasa `InsufficientStock` (409) beradi.
  - **Obshiy ves harakatlari inventarga ta'sir qilmaydi**: `coefficient = 0`, `net = weight` bo'ladi, koeffitsient esa `box_weight` ustunida saqlanadi. `kg_fix` ham inventarga tegmaydi (V bo'limiga qarang).

### D. Outbox va Kanallar (`app/outbox.py`)
- Harakatlar bo'yicha Telegram kanallari:
  - `top` $\rightarrow$ `BOT_TOP_TYPE_CHANNEL_ID`
  - `topchiqgan` $\rightarrow$ `BOT_TOPDAN_CHIQGAN_CHANNEL_ID`
  - `bizda` $\rightarrow$ `BOT_BIZDA_QOLADIGAN_CHANNEL_ID`
  - `chiqgan` $\rightarrow$ `BOT_BIZDAN_CHIQGAN_CHANNEL_ID`
  - `reys` va `adjust` $\rightarrow$ `BOT_KARGOLARGA_TARQATISH_CHANNEL_ID`
- Xatolik yuz berganda qayta urinish zinapoyasi: `[5, 15, 30, 60, 120, 300, 600, 900]` soniya.
- Haqiqiy jo'natishni faqat jarayon ichidagi worker bajaradi; Redis/`arq` (agar `REDIS_URL` bo'lsa) faqat qo'shimcha uyg'otish signali.
- `POST /api/send-filtered` `send_queue` dan o'tmaydi: xotiradagi fon vazifasi, restartda davom etmaydi (har yozuvga 3 urinish).

### E. Avtomatlashtirilgan Testlar (`tests/`)
- Loyihada to'liq regressiya va integratsiya testlari mavjud (`python -m pytest`).
- **DIQQAT**: testlarda baza izolyatsiyasi yo'q — ular haqiqiy `data/reys.db` va `data/photos/` ga yozadi va `_prune` ni ishga tushirishi mumkin. Ishlab chiqarish papkasida yurgizilmaydi; alohida klonda yurgiziladi.
- `test_db_and_storage.py` — Baza yaratilishi, balans hisoblash, tovarlararo ko'chirish (`adjust`), R2 storage va lokal fallback sinovlari.
- `test_migrate.py` — R2 xavfsiz migratsiyasi, ma'lumotlar saqlanishi va unmigrated rasmlar tekshiruvi.
- `test_server_api.py` — FastAPI marshrutlari, rasmli multipart yuborish, Excel/DOCX eksporti va xavfsizlik (CSRF/Origin) sinovlari.
- `test_entries_data.py` — yozuvlar ro'yxati ma'lumotlari; `test_webp_conversion.py` — WebP konvertatsiya sinovlari.
- `test_monthly_export.py` — oylik Excel; `test_needed_boxes.py` — kerakli karobkalar; `test_archive_years.py` — yil papkalari; `test_compare.py` — solishtirish. Faqat shu to'rt fayl vaqtinchalik baza ishlatadi.

### F. Ishlash Unumdorligi (Performance Tuning)
- SQLite PRAGMAlari: `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000`, `cache_size=-64000`, `temp_store=MEMORY`.
- `list_entries` dagi N+1 so'rovlar muammosi bartaraf qilindi: `LEFT JOIN` va `IN (...)` orqali 1000 ta so'rov atigi 2 ta tezkor so'rovga qisqartirildi.
### G. WebP Rasmlar Konvertatsiyasi (Client & Server)
- **Klient tomoni (`webapp/js/app.js`)**:
  - `convertFileToWebP`: Galereyadan tanlangan rasmlarni brauzer canvas orqali avtomatik WebP ga (95% sifat) o'tkazadi (maksimal o'lcham 2560px).
  - Jonli kameradan (`capturePhoto`): to'g'ridan-to'g'ri `image/webp` formatida olinadi.
  - Qurilma xotirasi (IndexedDB) va mobil internet trafigi 70-85% tejaladi.
- **Server tomoni (`app/images.py`)**:
  - `Pillow` va `pillow_heif` kutubxonalari orqali istalgan format (HEIC, HEIF, JPEG, PNG, WEBP) qabul qilinadi.
  - EXIF orientation avtomatik to'g'rilanadi (`ImageOps.exif_transpose`), o'lcham 2560px gacha Lanczos orqali optimal masshtablanadi.
  - Server diskiga va Cloudflare R2 ga doimo `.webp` saqlanadi.
- **Migratsiya (`app/storage_migrate.py`)**:
  - Eskidan diskda qolgan JPEG/PNG rasmlarni R2 ga ko'chirishda avtomatik WebP ga aylantiradi va `head_object` orqali tekshirib, Zero Data Loss tamoyili bilan saqlaydi.

### H. Oflayn Rejim, Floating Status Bar va Outbox Diagnostikasi
- **Outbox oynasi (iOS va Android xatosi tuzatildi)**:
  - Ilgari `#outboxSheet` z-index (50) to'liq ekranli `.screen` (90) ortida qolib ketgani uchun mobil qurilmalarda ko'rinmas edi.
  - Endi `#outboxSheet` (100) va `#outboxBackdrop` (99) barcha ekranlar ustida ko'rinadi.
  - `.sheet--tall` da `touch-action: pan-y;` va `-webkit-overflow-scrolling: touch;` orqali sensorli ekranda ravon aylantirish ta'minlandi.
- **Floating Status Bar (`#outboxPillWrap`, `.outbox-pill`)**:
  - Adminlarning "yukim tushdimi, internet bormi, bazaga yuklash boshlandimi?" degan xavotirlarini yo'qotish uchun ekranning yuqori qismida ixcham holat indikatori ishlaydi.
  - Konteynerda `pointer-events: none` o'rnatilgan — forma to'ldirishga, tugmalarni bosishga va skrollga **aslo xalaqit bermaydi**.
  - Tugmaning o'zini bosganda esa darhol batafsil diagnostika oynasi ochiladi.
  - Jonli holatlar: `⚡ 3 ta kutilmoqda (Oflayn)`, `🔄 Yuklanmoqda…`, `⏳ 3 ta yozuv navbatda`.
- **Batafsil Diagnostika Kartalari (`.outbox-card`)**:
  - Har bir yozuv bo'yicha: Reys nomi, Bo'lim (`Top`, `Bizda`, `Chiqgan`, `Kargo`), Kod, Og'irlik, Koeffitsient ko'rsatiladi.
  - **Rasmlarning haqiqiy miniatyurasi (Thumbnails)**: Blob lardan `<img>` miniatyuralar chiziladi, admin aynan qaysi rasm kutayotganini ko'z bilan ko'rib xotirjam bo'ladi.
  - Alohida yuborish va o'chirish tugmalari mavjud.

### I. "Yuklanganlar" Oynasida Qidiruv, Saralash va Filtr Tizimi
- **Barcha 6 ta bo'lim uchun umumiy (`#entriesScreen`)**:
  - Kargolarga tarqatish (`reys`), Adashgan yuklar (`adjust`), Top yuklangan (`top`), Bizda qoladigan (`bizda`), Bizdan chiqgan (`chiqgan`), Topdan chiqgan (`topchiqgan`).
- **Tezkor qidiruv (Instant Search)**:
  - Karobka kodi (`code`), tovar/kargo nomi (`type`), o'tkazish yo'nalishi (`from -> to`), og'irlik bo'yicha 0ms kechikish bilan real-time izlash + tozalash (×) tugmasi.
- **Sana bo'yicha saralash va oraliq**:
  - Tezkor chiplar: `Barchasi`, `Bugun`, `Kecha`, `7 kun`.
  - Maxsus sana oralig'i: `Dan` va `Gacha` taqvimi orqali ixtiyoriy oraliqni filtrlash.
- **Saralash tartibi (Sort Order)**:
  - `⏳ Yangilari oldin` (yangidan eskiga)
  - `⌛ Eskilari oldin` (eskidan yangiga)
  - `⚖️ Og'irlari oldin` (katta vazndan kichikka)
  - `🪶 Yengillari oldin` (kichik vazndan kattaga)
  - `🔤 Kod / Tovar (A-Z)` (alifbo / son tartibi)
- **Kanal va Tovar filtrlari**:
  - Telegram kanali holati: `Barchasi`, `📤 Yuborilmaganlar`, `✅ Yuborilganlar`, `🖼️ Faqat rasmlilar`.
  - Tovar turi bo'yicha filtrlash (mavjud tovarlar bo'yicha dinamik dropdown).
- **Statistika va Xulosa Bar (`#entriesSummaryBar`)**:
  - `N ta yozuv (jami M tadan)` va `Jami: X.XX kg` doimiy ko'rinib turadi.
  - Filtr aktiv bo'lganda filtr tugmasida ko'k nuqta (`#entriesFilterDot`) yonadi va bitta bosish bilan tozalash (`Tozalash`) tugmasi paydo bo'ladi.

### J. Mobil-Birinchi Dizayn Tizimi (Mobile-First Design System)
- **Zamonaviy Palitra**:
  - Asosiy harakat rangi: Electric Blue (`#2457ff`).
  - Faol indikator va urg'u: Neon Volt (`#c8ff3d`).
  - Chuqur OLED Obsidian qora mavzu (`#090b10` / `#050608` / `#11141d`) va ko'zni toliqtirmaydigan tiniq oq mavzu (`#f8fafc` / `#090d16`).
- **Mobil Ergonomika va Sensor Qulaylik**:
  - Barcha asosiy tugmalar (`.btn--primary`, `.work-save`, `#saveBtn`) va elementlar uchun 48-52px minimal sensor nishoni (touch target).
  - iPhone Dynamic Island / notch va Android navigatsiya paneli uchun to'liq xavfsiz maydon (`env(safe-area-inset-top)`, `env(safe-area-inset-bottom)`).
  - Taktil sensor bosish animatsiyasi: `:active { transform: scale(0.97); }`.
- **Ombor Operatsiyalari uchun Hero Og'irlik Maydoni**:
  - `#weight`, `#adjWeight`, `#topWeight` maydonlari 28px qalin tabulyar raqamlar (`tabular-nums`) bilan jihozlandi.
  - Suffix maydonida aniq ko'rinadigan `kg` yorlig'i va tezkor saqlash tabletkasi (`.suffix-save`).
- **Tezkor Rejim Yorug' Banneri (`.fast-mode-banner`)**:
  - `#panel-report` va `#topScreen` formalarida tezkor rejim faollashganda Neon Volt (`#c8ff3d`) yorug'lik taratuvchi banner paydo bo'ladi.
  - Banner saqlashdan so'ng keyingi yuk uchun kamera avtomatik ochilishini doimo eslatib turadi va bosilganda tezkor rejimni to'g'ridan-to'g'ri o'chiradi/yoqadi.

### K. Server Deploy va Cloudflare R2 / CORS Arxitekturasi
- **Ishlab chiqarish serveri holati (`89.167.37.232`)**:
  - Supervisor dasturi: `report` (`127.0.0.1:5555`), Nginx reverse-proxy (`https://report.xckep.uz`).
  - Ma'lumotlar to'liq zaxirasi: `/root/mandarin_foto_hisobot/data_backup_20260930_pre_pull/` (422MB SQLite `data/reys.db` va 3,998 ta rasm papkalari saqlangan).
  - Maxsus Redis porti: `127.0.0.1:6385`, parol `Mandarin2026!`. Alohida xavfsiz instansiya, boshqa loyihalarga tegmaydi.
- **Cloudflare R2 Folder Tuzilishi**:
  - `{action}/report_{report_id}/{entry_id}/{idx}.webp`
  - Bo'limlar bo'yicha toza kataloglash:
    - Obshiy ves: `top/report_44/5915/0.webp`, `bizda/report_44/5916/0.webp`, `chiqgan/report_44/5917/0.webp`, `topchiqgan/report_44/5918/0.webp`
    - Kargolarga tarqatish: `reys/report_44/5919/0.webp`
    - Adashgan yuklar (razves): `adjust/report_44/5920/0.webp`
- **R2 CORS (Cross-Origin Resource Sharing) Qoidalari**:
  - **Server orqali proksi (standart holat)**: `R2_PUBLIC_DOMAIN` belgilanmaganda rasmlar `/api/entry/{id}/photo/{idx}` orqali server tomonidan uzatiladi. Bu holatda **CORS umuman shart emas**, R2 bucketni public qilish ham kerak emas.
  - **Direct Public CDN / Custom Domain qo'llanilganda**: Agar R2 ga ommaviy havola (masalan, `pub-xxx.r2.dev` yoki `cdn.xckep.uz`) ulanib `.env` ga berilsa, Mini App brauzerida rasm yuklanishi va canvas tahlilida bloklanmasligi uchun Cloudflare R2 bucket settingsda CORS policy (`GET`, `HEAD`, `*`) yoqilishi shart.

### L. iOS (WebKit) va Oflayn Rejimda Rasmlar Barqarorligi (Oktyabr 2026)
- **Xatoliklarni formatlash (`formatApiError`)**:
  - FastAPI 422 xatolari va ichki xato massivlari inson tushunadigan o'zbekcha matnga aylantiriladi.
  - Ekranda tushunarsiz `[object Object]` ko'rinishi butunlay bartaraf etildi.
- **IndexedDB xavfsiz Blob saqlash**:
  - iOS Safari (WebKit / Telegram in-app brauzeri) da `File` obyektlarini IndexedDB ga yozishda yuz beradigan `DataCloneError` muammosi bartaraf etildi: rasmlar sof `Blob` (`file.slice`) va `{ name, type, blob }` formatida xavfsiz saqlanadi.
  - `uploadCreateRaw` da `b instanceof Blob` qat'iy tekshiriladi, bu serverga tasodifan `photos = "[object Object]"` matni ketishini 100% oldini oladi.
- **iPhone Kamera WebP/JPEG Fallback**:
  - `capturePhoto` da `canvas.toBlob("image/webp")` xotira yoki format cheklovi sababli `null` qaytarganda, avtomatik `image/jpeg` (0.92) ga o'tish zanjiri joriy etildi. Kamera hech qachon bo'sh rasm qoldirmaydi.
- **Onlayn Tezkor Saqlash (Optimistic Dual Strategy)**:
  - Qurilma onlayn bo'lganda, yozuv to'g'ridan-to'g'ri serverga yuklanadi (IndexedDB ga ortiqcha yozish/o'chirish tsikli aylanmaydi, tezlik 2x oshadi).
  - Faqat tarmoq uzilsa yoki telefon oflayn bo'lsagina yozuv IndexedDB navbatiga qo'yiladi va aloqa tiklanganda fonda yuklanadi.
- **Backend 422 Handler (`app/server.py`)**:
  - `RequestValidationError` uchun maxsus handler qo'shilib, xom Pydantic JSON massivlari o'rniga doim standart `{"ok": false, "detail": "..."}` qaytariladi.

### M. 200 Reyslar Limiti, Reys Nomini Tahrirlash (Rename) va Tezkor Qidiruv (Oktyabr 2026)
- **Maksimal Hisobotlar Limiti 200 taga ko'tarildi**:
  - `app/config.py` va `app/db.py` da `MAX_REPORTS = int(os.getenv("MAX_REPORTS", "200"))` qilib sozlandi.
  - `.env.example` ga `MAX_REPORTS=200` kiritildi.
  - Mini App interfeysi `homeReportsMax = 200` bilan ishlaydi va serverdan olingan limitni aks ettiradi.
- **Reys Nomini O'zgartirish (Rename Report)**:
  - Backend: `app/db.py` da `rename_report(report_id, new_name)` qo'shildi (takroriy nom, bo'sh nom va uzunlik cheklovlari tekshiriladi). Barcha yozuvlar `report_id` ga bog'langanligi sababli nom o'zgartirish mutlaqo xavfsiz.
  - API: `PATCH /api/reports/{report_id}` endpointi yaratildi (admin auth, rate limiting, xatoliklar tekshiruvi bilan).
  - Frontend: Har bir reys kartasida **✏️ Nom** tugmasi va reys menyusida sarlavha yonida `#menuRenameBtn` qalamchasi qo'shildi. Bosilganda ochiluvchi modal orqali nom bir zumda o'zgartiriladi va toast bildirishnomasi chiqadi.
- **Hisobotlar Bo'yicha Jonli Qidiruv (Live Search)**:
  - Bosh ekranda `#homeSearchInput` qidiruv paneli joylashtirildi.
  - Foydalanuvchi nom yozishi bilan reyslar ro'yxati jonli ravishda filtrlanadi va topilganlar soni (`N ta hisobot topildi`) ko'rsatiladi. Tozalash tugmasi (`&times;`) mavjud.

### N. Hisobotlar Oynasida Ko'p Reysli Filtr va Excel Eksport (Oktyabr 2026)
> **Qisman eskirgan**: Excel ichidagi rasmlar ("Rasmlarni ham tortish", Col E+) P bo'limida bekor qilingan. Hozir Excel faqat 4 ustun.
- **Bosh ekrandagi Filtr interfeysi (`#/reports`)**:
  - `#homeScreen` da "Yangi hisobot qo'shish" yonida zamonaviy `#homeFilterBtn` filtr tugmasi joylashtirildi.
  - Bosilganda qulay pastki panel (`#reportsFilterSheet`) ochiladi:
    1. **Tovar turi tanlash** (`<select id="filterTovarSelect">`): Standart va maxsus qo'shilgan barcha tovar turlari ro'yxati.
    2. **Reyslar ro'yxati (Multi-select checkbox list)**: Mavjud hisobotlar ro'yxati, har bir reys nomi va undagi yozuvlar soni ko'rsatiladi. Barcha reyslarni bir bosishda belgilash ("Barchasi") yoki tozalash ("Tozalash") havolalari mavjud.
    3. **"Rasmlarni ham tortish" toggle**: Yoqilganda tanlangan reyslardagi ushbu tovar turiga tegishli rasmlar avtomatik yuklanadi.
    4. **"Excel yuklab olish" tugmasi**: Jarayon davomida yuklanish holatini ko'rsatadi va tayyor faylni yuklab beradi.
- **Excel Hisobot Tuzilishi (`app/excel_export.py`)**:
  - **1-ustun (Col A)**: Reys nomi (`FilterRep1`, `Reys 10` va h.k.).
  - **2-ustun (Col B)**: Og'irligi (Umumiy hisobot formulasidagi ushbu tovar turining baza og'irligi).
  - **3-ustun (Col C)**: Qo'shiladigan karobka og'irligi (Umumiy hisobot formulasidagi taqsimlangan karobka og'irligi).
  - **4-ustun (Col D)**: Jami og'irlik (Jonli Excel formulasi: `=B{row}+C{row}`).
  - **5-ustun va keyingilar (Col E+)**: Agar rasmlar tanlansa, har bir reysdagi o'sha tovar turiga yuklangan fotosuratlar 110x110 px o'lchamdagi miniatyura (thumbnail) sifatida katakchalarga (`1-rasm`, `2-rasm`...) chiroyli joylashtiriladi.
  - **Pastki qatordagi JAMI**: Yakuniy umumiy yig'indi satri jonli Excel formulalari (`=SUM(B2:B{N})`, `=SUM(C2:C{N})`, `=SUM(D2:D{N})`) bilan hisoblanadi.
- **Backend API & Baza (`app/server.py`, `app/db.py`)**:
  - `POST /api/export/filtered` (JSON body) va `GET /api/export/filtered` endpointlari.
  - `db.get_report_type_photos(report_id, tovar_turi)`: Ushbu hisobot va tovar turiga tegishli barcha rasmlarni tartib bilan olib beradi.
  - `excel_export.calculate_report_metrics(report_id)`: Umumiy hisobotdagi mandarin, taqsimlanuvchi va taqsimlanmaydigan tovar turlari bo'yicha og'irlik va karobka og'irliklarini hisoblab beruvchi yagona mantiqiy markaz.
- **Avtomatlashtirilgan Testlar**:
  - `tests/test_server_api.py` da `test_cross_report_filtered_export` testi qo'shildi (openpyxl orqali formulalar, qatorlar, JAMI va rasmlar to'liq tekshirildi). Barcha 15 ta test muvaffaqiyatli o'tadi.

### O. Desktop & Tablet UI/UX Moslashuvi va Sheet Z-Index / Kesh Tuzatishlari (2026-10-07)
- **Sheet Z-Index & Ko'rinish Tuzatishi**:
  - `.screen` qatlami `z-index: 90` ga ega bo'lganligi sababli, ilgari `.sheet` (`z-index: 50`) va `.sheet-backdrop` (`z-index: 40`) bosh ekranning orqasida qolib ketgan edi.
  - Barcha `.sheet` va modal elementlar (`#reportsFilterSheet`, `#nameSheet`, `#setSheet`, `#entryActSheet`, `#outboxSheet`) qat'iy `z-index: 100 !important`, ularning fonlari esa `z-index: 99 !important` ga ko'tarildi.
  - Brauzer keshini yangilash uchun `index.html` da CSS va JS versiyalari `?v=desktopux2` ga oshirildi.
- **Desktop & Tablet Responsiv Dizayn**:
  - `.home-container` va `.screen__top-inner` uchun `max-width: 1000px; margin: 0 auto;` o'rnatildi, bu keng monitorlarda (1920px+) elementlarning xunuk cho'zilib ketishining oldini oladi.
  - Bosh ekran boshqaruv paneli (`.home-toolbar`):
    - Mobilda: yuqorida `Filtr` (ixcham) + `Yangi hisobot qo'shish` (asosiy) yonma-yon, pastda to'liq kenglikdagi qidiruv satri.
    - Planshet va kompyuterda (`min-width: 640px`): bir chiziqli zamonaviy panel — chapda moslashuvchan qidiruv satri, o'rtada `Filtr` tugmasi, o'ngda `Yangi hisobot qo'shish` tugmasi.
  - Reyslar ro'yxati: Planshet va kompyuterda 2 ustunli chiroyli grid (`grid-template-columns: repeat(2, minmax(0, 1fr))`), hover effektlari, interaktiv soyalar va harakatlar.
  - Modallar: Keng ekranlarda pastki tortma (drawer) o'rniga markazlashtirilgan macOS/iPadOS modal dialogi (`width: min(540px, 92vw)`, markazda suzuvchi, 24px yumaloqlangan burchaklar, nozik hoshiya va chuqur soya).
  - Tovar tanlash `<select id="filterTovarSelect">`: `.input--select` maxsus o'ng tomondagi ko'rsatkich burchak (chevron arrow) belgisi bilan to'liq stilizatsiya qilindi.

### P. Filtrlangan Rasmlarni Telegram Kanalga Yuborish va Kanalni Eslab Qolish (2026-10-07)
- **Talab & Konseptual O'zgarish**:
  - Foydalanuvchi talabi bilan Excel fayl ichiga og'ir rasmlarni yuklash to'xtatildi ("rasmlar exelda kerak emas"). Buning o'rniga Excel toza va yengil 4 ta ustun (Reys nomi, Og'irligi, Qo'shiladigan karobka, Jami) va pastki `JAMI` yig'indi formulasi bilan lahzada shakllanadi.
  - Tanlangan reyslardagi belgilangan tovar turiga tegishli fotosuratlar va yozuvlar "Kargolarga tarqatish" xabarlari formatida (`{report_name} - {tovar_turi}\n\n{weight} - {coef} = {net} kg`) foydalanuvchi kiritgan Telegram kanalga yuboriladi.
- **Kanalni Eslab Qolish (Memory across devices & sessions)**:
  - Baza: `app/db.py` da `app_settings` jadvali (`key TEXT PRIMARY KEY, value TEXT NOT NULL`) va `get_setting` / `set_setting` yordamchilari joriy qilindi.
  - API: `GET /api/reports` endopointi `last_filter_channel` parametrini ham qaytaradi.
  - Frontend: `#filterChannelInput` maydoni avval `localStorage.getItem("last_filter_channel")`, agar u bo'sh bo'lsa serverdan kelgan `state.lastFilterChannel` bilan avtomatik to'ldiriladi. Har safar yuborilganda kiritilgan kanal `localStorage` da yangilanadi.
- **Kanalga Yuborish API & Xavfsizlik (`app/server.py`, `app/outbox.py`)**:
  - `POST /api/send-filtered`:
    - Parametrlar: `{ init_data, report_ids, tovar_turi, channel_id }`.
    - Erta tekshiruv: `_bot.get_chat(chat)` orqali bot ushbu kanalga a'zoligi va ruxsati bor-yo'qligi darhol tekshiriladi. Agar bot kanalda admin bo'lmasa, tushunarli o'zbekcha xatolik beriladi (`"Bot ushbu kanalga ulanmagan yoki admin huquqi yo'q..."`).
    - Fon jarayoni: `outbox.send_filtered_to_channel(chat, entries)` orqali har bir yozuv 1 ta rasm bo'lsa `send_photo`, ko'p rasm bo'lsa `send_media_group`, rasm bo'lmasa `send_message` orqali yuboriladi. Telegram flood control (`retry_after`) va xabarlar orasida 0.4s pauza bilan himoyalangan.
- **Interfeys**:
  - `#reportsFilterSheet` da eski rasmlar checkboxi o'rniga `#filterChannelInput` kiritish maydoni.
  - Pastda ikkita alohida boshqaruv tugmasi: `#filterDownloadBtn` ("Excel yuklab olish") va `#filterSendBtn` (Telegram ko'k rangida "Telegramga yuborish").
  - Kesh yangilanishi: `?v=tgchannel1`.
- **Top Tovar Turi Maxsus Mantiqi ("Bizda qoladigan"dan olish)** — **ESKIRGAN, EE bo'limi bilan almashtirilgan** (hozir og'irlik `top_total` dan, rasmlar `action == 'top'` dan olinadi):
  - Tovar turi `top` tanlanganda og'irlik `inventory` dan emas (u yerda doim 0), balki Obshiy ves ichidagi "bizda qoladigan" sheetining yakuniy jami og'irligi (`bizda_total`) dan olinadi (`metrics["top"]`).
  - Telegramga yuborishda `tovar_turi == 'top'` bo'lganda `action in ('bizda', 'top')` bo'lgan barcha Obshiy ves yozuvlari avtomatik tanlanadi va fotosuratlari bilan kanalga yuboriladi.

### Q. Tovar Turlarini To'g'ri Ajratish (x637 vs xabib) va Reys Kartasi 3-Talik Nuqta Menyusi (2026-10-07)
- **Tovar Turlari Normalizatsiyasi (`normalize_type_key` & `normalize_telegram_type_key`)**:
  - Reysning umumiy hisobotlarida (Umumiy hisobot Excel, Word DOCX summary) `x637`, `x517`, `x657` kabi barcha `x`+raqamli turlar 7-qator (`xabib`) hisobiga jamlanadi.
  - **Ko'p reysli filtr & Excel eksport (`POST /api/export/filtered`) hamda Telegramga yuborishda (`normalize_telegram_type_key`)**: Har bir `x`+raqamli tur (`x637`, `x517`, `x657`) va sof `xabib` to'liq alohida mustaqil tur sifatida ajratiladi, natijada `x657` Excel yuklab olinganda yoki kanalga yuborilganda `xabib` yoki boshqa `x`-kodlar aralashib ketmaydi.
- **Reys Kartasida 3 Talik Nuqtacha Menyusi (Kebab menu ⋮)**:
  - Bosh ekrandagi har bir reys kartasiga qulay 3-talik nuqtacha tugmasi (`.report-item__more`) qo'shildi.
  - Bosilganda zamonaviy `#reportMoreSheet` menyusi ochiladi va 2 ta asosiy amaliyotni taklif etadi:
    1. **"Maxsus reys nomi (Card Badge & Umumiy hisobot Excel)" (`#specialReysSheet`, `POST /api/reports/{id}/special-name`)**:
       - Alohida yangi hisobot/karta ochmaydi. Tanlangan reysga maxsus nom biriktiradi (`special_name` ustuni).
       - Shu reys kartasining ichida o'ziga xos yuqori kontrastli, o'qish juda oson bo'lgan issiq oltin/amber rangli VIP belgi (`.report-item__special-badge`) bo'lib ko'rinadi (yorug' rejimda quyuq bronza matn `#78350f` va yumshoq fon `#fef3c7`, qorong'u rejimda yorqin oltin `#fde68a`).
       - Agar mavjud badge bo'lsa, uni tahrirlash yoki "Badgeni o'chirish" tugmasi orqali tozalash mumkin.
       - **Umumiy hisobot Excel (`build_umumiy_excel`)**: Shablonning `B2` katakchasidagi eski statik `M174` matni o'rniga dinamik ravishda shu reysning maxsus nomi (`special_name`) yoziladi.
    2. **"Kg to'g'rilash" (`#kgFixSheet`)**:
       - Tanlangan reysdagi istalgan tovar turiga to'g'ridan-to'g'ri `+` yoki `-` kg (masalan `+6` yoki `-2.5`) qo'shish yoki ayirish imkonini beradi.
       - Sababi/izoh kiritish maydoni (`note`).
       - Baza darajasida (`db.fix_report_kg`): `inventory` ga tegilmaydi (V bo'limiga qarang), `activity` jadvaliga `action = 'kg_fix'`, `weight = delta`, `net = delta`, `actor = identity`, `note = note` ko'rinishida audit qaydi yoziladi.
       - Foydalanuvchi kim qilganini aniq ko'rishi uchun: Faoliyat (Activity) tarixida `Kg to'g'rilash: {tovar} ({+6/-2.5} kg) | Admin: {actor} · {izoh}` ko'rinishida aniq audit ko'rsatiladi. `GET /api/activity` faqat so'rov yuborgan adminning o'z yozuvlarini qaytaradi.
- **Backend API**:
  - `POST /api/reports/{report_id}/special-name` (JSON: `{ special_name }`).
  - `POST /api/reports/{report_id}/adjust-kg` (JSON: `{ tovar_turi, weight, note }`).
- **Kesh yangilanishi**:
  - `index.html` da CSS va JS fayllar versiyasi `?v=badgecolor1` ga yangilandi.

### R. Word DOCX Hisoboti va Maxsus Reys Filtr Tizimi (2026-10-07)
- **Talab & Maqsad**:
  - Maxsus reysi (`special_name`) mavjud bo'lgan reyslarda Umumiy hisobot Excel yuklab olinganda unga qo'shimcha ravishda avtomatik ravishda Word (`.docx`) hisobot hujjati ham birga yuklab beriladi.
  - Qidiruv va ko'p reysli filtrda maxsus reys nomi bo'yicha ham tezkor qidirish va saralash imkoniyati yaratildi.
- **DOCX Hujjat Strukturasi & Hisob-kitob Qoidalari (`app/excel_export.py:build_special_docx`)**:
  - **Sana**: Reys bo'yicha birinchi yozuv kiritilgan vaqt (`db.get_report_start_ts` -> `SELECT MIN(ts) FROM activity WHERE report_id = ? AND deleted_at IS NULL`, `DD.MM.YYYY` formatida).
  - **1-qator**: `AVIA {special_name} ({report_name}) UCHUN OPSHI VES: {total_ves:.2f} KG. {date}` (`total_ves` = Obshiy ves `top` worksheet D ustun jami + `bizda qoladigan` worksheet D ustun jami).
  - **2-qator**: `TOP CARGO {special_name} ({report_name}) - {top_total:.2f} KG. {date}` (Obshiy ves `top` worksheet D ustun jami).
  - **3-qator**: `Avia {special_name} ({report_name})  - {bizda_total:.2f} KG. {date}` (Obshiy ves `bizda qoladigan` worksheet D ustun jami).
  - **4-qator**: `(O'zimizga qolgan.)`.
  - **5-qator va keyingilari**: Umumiy hisobot E ustunidagi og'irliklar ("To'lashi kerak bo'lgan summa:"): `{CARGO_NOMI} ({special_name}) - {total:.2f} KG` (`mandarin`, `akb`, `jet`, `xabib` va barcha kargolar bo'yicha karobka taqsimoti va kg_fix qo'shilgan yakuniy to'lov og'irligi).
  - Toza va ixcham Calibri 11.5pt shrifti, qalin sarlavhalar va 1.15 qatorlar oralig'i bilan `python-docx` orqali hosil qilinadi.
- **Backend API & Bog'liqliklar**:
  - `requirements.txt`: `python-docx>=1.1.0`.
  - `GET /api/export/docx?report_id=`: DOCX faylini `application/vnd.openxmlformats-officedocument.wordprocessingml.document` ko'rinishida yuklab beradi.
- **Frontend Imkoniyatlari (`webapp/js/app.js`, `webapp/index.html`, `webapp/css/styles.css`)**:
  - **Avtomatik yuklash**: Reys kartasidagi `Excel` tugmasi bosilganda (`downloadSummaryExcel`), agar reysda `special_name` mavjud bo'lsa, 350ms kechikish bilan `downloadDocx(rep)` ham avtomatik ishga tushib, foydalanuvchiga Word hujjatini yuklab beradi.
  - **Kebab menyuda alohida tugma**: `#reportMoreSheet` da reysda maxsus nom bo'lsa `#reportMoreDocxBtn` ("Word (DOCX) yuklab olish") tugmasi ko'rinadi va faqat DOCX faylni alohida yuklash imkonini beradi.
  - **Asosiy qidiruv (`#homeSearchInput`)**: Reys nomi bilan bir qatorda maxsus reys nomi bo'yicha ham real vaqtda filtrlaydi.
  - **Ko'p reysli filtr oynasida (`#reportsFilterSheet`)**:
    - Har bir reys checkbox satrida maxsus reys nomi oltin rangli VIP badge bilan ko'rsatiladi.
    - `#filterReportsSearch` orqali ro'yxatni nom yoki maxsus reys bo'yicha lahzada qidirish.
    - `#filterSpecialOnlyReports` ("Maxsus reyslar") tugmasi orqali birgina bosishda faqat maxsus reyslarni belgilash.
  - Kesh yangilanishi: `?v=specialdocx1`.

### S. Dinamik Koeffitsient va Karobka Og'irligi Presets ('+' tugmasi va boshqaruv) (2026-10-08)
- **Talab & Maqsad**:
  - Kargolarga tarqatish (`#workScreen`) va Obshiy ves (`#topScreen`) oynalarida koeffitsient va karobka og'irliklarini tezkor tanlash imkonini kengaytirish.
  - Foydalanuvchilar har safar "O'zim kiritaman" orqali yangi sonlarni qayta-qayta yozib o'tirmasligi uchun dinamik `+` tugmasi orqali yangi qiymatlarni kiritish, ularni qurilma xotirasida (`localStorage`) saqlab qolish va istalgan payt o'chirish/boshqarish imkoniyatini ta'minlash.
- **Foydalanuvchi Interfeysi & Amallar**:
  - **Kargolarga tarqatish (`#coefChips`)**: Boshlang'ich `0.94`, `1.22`, `1.4`, `1.05` chiplari yonida interaktiv `+` tugmasi (`.chip--add`) joylashtirildi. Bosilganda koeffitsient qo'shish paneli ochiladi.
  - **Obshiy ves (`#topCoefChips`)**: Boshlang'ich `1`, `1.22`, `1.4`, `1.05` chiplari yonida interaktiv `+` tugmasi (`.chip--add`) joylashtirildi.
  - **"Ayirilmasin" menyusi (`#coefBoxMenu`)**: Kargolarga tarqatishdagi ochiluvchi menyu pastida `+ Yangi karobka og'irligi` elementi qo'shildi. Kiritilgan yangi og'irlik ham Obshiy ves, ham Ayirilmasin menyusida bir zumda paydo bo'ladi.
  - **Yangi Bottom Sheet (`#presetSheet`)**:
    - Zamonaviy va ixcham modal: sarlavha, o'nlik klaviatura (`inputmode="decimal"`), "Saqlash va tanlash" tugmasi.
    - **Mavjud qiymatlarni boshqarish / o'chirish**: Sheet pastida barcha mavjud qiymatlar ko'rinadi va foydalanuvchi qo'shgan shaxsiy qiymatlar yonidagi `×` tugmasi orqali tasodifiy xato kiritilgan qiymatlarni bir zumda o'chirib tashlash mumkin.
- **Saqlash va Barqarorlik**:
  - Qiymatlar `localStorage` dagi `reys_coef_presets` va `reys_box_presets` kalitlarida saqlanadi.
  - Xatoliklardan himoyalangan (`try/catch` va musbat son tekshiruvi).
  - Yangi qiymat kiritilganda chiplar avtomatik qayta chiziladi va yangi kiritilgan qiymat darhol tanlanadi (`setCoefUI` / `setTopCoefUI`).
- **Kesh yangilanishi**:
### T. Barcha Tovar Turlarini Uppercase Qilish (2026-10-09)
- **Talab & Maqsad**:
  - Ma'lumotlar bazasida (`data/reys.db`) barcha tovar turlari (`tovar_turi`, `from_type`, `to_type`, `custom_types.name`) bosh harflarga (UPPERCASE: `AKB`, `TRITON`, `IZI`, `NAVO`, `XABIB`, `JET`, `JON`, `TOP`, `UZTEZ`, `MANDARIN`, `ONEWAY`, `X637`, `X517`, `REDWING`, `MEBEL`, `XON CAROGO`, `MUSR`) o'tkazildi.
  - Tizimda aralash holat (masalan bir joyda `x637` va `X637`, `oneway` va `ONEWAY`) to'liq bartaraf qilindi va yagona bosh harf standartiga keltirildi.
- **Baza Migratsiyasi (`schema_migrations: uppercase_all_tovar_turi_20261009`)**:
  - `init()` funksiyasida idempotent xavfsiz migratsiya qo'shildi:
    1. `inventory` jadvalidagi mumkin bo'lgan duplikatlar tekshirilib birlashtiriladi.
    2. `custom_types` dagi duplikatlar birlashtiriladi.
    3. `UPDATE custom_types SET name = UPPER(name)`
    4. `UPDATE inventory SET tovar_turi = UPPER(tovar_turi)`
    5. `UPDATE activity SET tovar_turi = UPPER(tovar_turi) WHERE tovar_turi IS NOT NULL`
    6. `UPDATE activity SET from_type = UPPER(from_type) WHERE from_type IS NOT NULL`
    7. `UPDATE activity SET to_type = UPPER(to_type) WHERE to_type IS NOT NULL`
  - Hech qanday og'irlik, audit yozuvi yoki rasm yo'qotilmadi (to'liq zero data loss).
- **Backend & Frontend Sinxronizatsiyasi**:
  - `app/db.py`: `DEFAULT_TYPES = ["AKB", "TRITON", "IZI", "NAVO", "XABIB", "JET", "JON", "TOP", "UZTEZ", "MANDARIN", "ONEWAY", "X637", "X517", "REDWING"]`, `DEFAULT_TYPE_SET = {t.upper() for t in DEFAULT_TYPES}`.
  - `_clean_type(name: str)` endi har doim `.strip().upper()` qaytaradi, shuningdek `add_reys`, `adjust`, `fix_report_kg`, `edit_reys`, `edit_adjust` amallarida barcha kiritilgan turlar avtomatik ravishda bosh harflarga normallashtiriladi.
  - `webapp/js/app.js`: `DEFAULT_TYPES` massivi va boshlang'ich tanlovlar `AKB` ga yangilandi, yangi tovar turi kiritilganda `addType` uni avtomatik `.toUpperCase()` qiladi.
  - `webapp/index.html`: Boshlang'ich tovar turi ko'rinishi `#typeValue` `AKB` ga yangilandi.
  - Avtomatlashtirilgan testlar: `tests/test_db_and_storage.py:test_uppercase_tovar_turi` qo'shildi va 20 ta test to'liq muvaffaqiyatli o'tishi tekshirildi.

### U. XON CARGO To'g'rilash va Umumiy Hisobot Excel Custom Kargolari (2026-10-09)
- **Talab & Maqsad**:
  - `M296 UMUMIY HISOBOT.xlsx` standarti asosida foydalanuvchi "Kargolarga tarqatish" bo'limidan yangi tovar turi (`XON CARGO`, `MEBEL`, `X213` va h.k.) qo'shganda, Umumiy hisobot Excelida to'liq taqsimlanuvchi kargo sifatida D ustunida `=C{row}*$H$3`, E ustunida `=C{row}+D{row}` formulalari hosil bo'lishi, Mandarin (C4) formulasidan ayrilishi, va Toza yuk (G3) formulasidan ayrilmasligini ta'minlash.
  - Serverdagi ma'lumotlar bazasida `XON CAROGO` nomidagi xatolik barcha jadvallarda (`custom_types`, `inventory`, `activity`) to'liq **`XON CARGO`** deb to'g'rilanishi.
- **Baza Migratsiyasi (`schema_migrations: rename_xon_carogo_and_clean_types_20261009`)**:
  - `activity` jadvalida: `tovar_turi`, `from_type`, `to_type` ustunlaridagi `XON CAROGO` qiymatlari `XON CARGO` ga o'zgartirildi.
  - `custom_types` jadvalida: `XON CAROGO` to'liq `XON CARGO` ga o'zgartirildi, `DEFAULT_TYPES` da mavjud bo'lgan takroriy standart turlar olib tashlandi.
  - `inventory` jadvalida: har bir `report_id` uchun `XON CAROGO` qiymati `XON CARGO` ga o'tkazildi, agar reysda ikkala yozuv ham bo'lsa og'irliklari birlashtirildi (`SUM(weight)`).
  - `_clean_type(name)` va `normalize_type_key` funksiyalarida `xon carogo` -> `XON CARGO` / `xon cargo` avtomatik xavfsiz moslash kodi kiritildi.
- **Umumiy hisobot Excel Formulalari (`app/excel_export.py:build_umumiy_excel`)**:
  - `NON_DISTRIBUTED_LABELS = {"izi", "triton", "top"}` qilib belgilandi.
  - `distributable_rows`: `NON_DISTRIBUTED_LABELS` va `karobka`/`mandarin` dan tashqari BARCHA standart va yangi custom kargolar.
  - Har bir taqsimlanuvchi yangi qator uchun D ustuniga `=C{row}*$H$3`, E ustuniga `=C{row}+D{row}` formulalari yoziladi.
  - Mandarin `C4` formulasiga barcha taqsimlanuvchi qatorlar `-C{row}` sifatida ulanadi.
  - `G3` sof yukdan faqat `izi`, `triton`, `top` va `C3` (karobka) ayriladi.
  - `calculate_report_metrics` va Word DOCX (`build_special_docx`) funksiyalarida yangi kargolar avtomatik taqsimlangan karobka og'irligi bilan qo'shildi.
  - `assets/umumiy_hisobot_shabloni.xlsx` da B11 katakchasi `oneway` ga keltirildi.
- **Avtomatlashtirilgan Testlar**:
  - Jami 22 ta avtomatlashtirilgan test 100% muvaffaqiyatli o'tdi.

### V. Kg to'g'rilashni Umumiy Hisobot E ustuniga ("To'lanishi kerak bo'lgan summa") bog'lash (2026-10-09)
- **Talab & Muammo**:
  - Ilgari `fix_report_kg` amali to'g'ridan-to'g'ri `inventory` jadvalini (C ustuni - sof yuk) o'zgartirar edi. Natijada D ustunidagi karobka taqsimoti, Mandarin (C4) formulasi va boshqa hisoblar asossiz qayta hisoblanib ketar edi. Mandarin kabi formulali kargolarda esa C ustuniga umuman ta'sir qilmas edi.
  - Foydalanuvchi talabi: Kg to'g'rilash (`+` / `-` kg) sof yukka (C ustuni) emas, aynan **E ustuni ("To'lashi kerak bo'lgan summa:")** ga qo'llanilishi kerak.
- **Yechim & Arxitektura**:
  - `fix_report_kg`: `inventory` jadvaliga tegmaydi (sof ombor qoldig'i 100% buzilmaydi). Faqat `activity` jadvaliga `action = 'kg_fix'` deb audit yozuvini kiritadi.
  - `db.get_report_kg_fixes(report_id)` va `db.get_report_kg_fix_totals(report_id)`: Reys bo'yicha har bir tovar turining `kg_fix` deltalari ro'yxatini qaytaradi.
  - `app/excel_export.py:build_umumiy_excel`:
    - Har bir kargo uchun (Mandarin, standart kargolar va barcha custom kargolar) E ustuniga jonli formula yoziladi:
      - Agar to'g'rilash bo'lsa: `=C{row}+D{row}+{delta}` (masalan, `=C5+D5+6` yoki `=C5+D5-2.5` yoki `=C4+D4+0.01`).
      - Agar to'g'rilash bo'lmasa: standart `=C{row}+D{row}`.
    - C ustuni (sof yuk), D ustuni (karobka taqsimoti), Mandarin (C4) va Toza yuk (G3) formulalari toza va o'zgarishsiz qoladi.
  - `calculate_report_metrics` va Ko'p reysli filtr (`build_filtered_cross_report_excel`): Jami og'irlik E ustuniga to'liq mos keladi.
  - `build_special_docx`: Word (.docx) hisobotidagi kargo qatorlari ham C ustunidan emas, aynan E ustunidan (`m["total"]`) olinadigan qilindi (karobka taqsimoti va kg_fix hisobga olingan holda).
  - `schema_migrations: unlink_kg_fix_from_inventory_20261009`: Eskidan qolgan `kg_fix` tufayli `inventory` ga qo'shilib qolgan deltalarni to'liq qaytarib, inventarni asl holiga keltirdi.
  - `#kgFixSheet` modalidagi tushuntirish hinti yangilandi.

### W. Ko'p Reysli Filtr Excel Eksportida X-Kodlarni (x657, x637, x517) Xabibdan To'liq Ajratish (2026-10-10)
- **Talab & Muammo**:
  - Foydalanuvchi "Filtr va Excel eksport" modalida (`#reportsFilterSheet`) `x657` (yoki `x637`, `x517`) tovar turini tanlab "Excel yuklab olish" tugmasini bosganda, yuklangan Excel jadvaliga `xabib` tovarining og'irligi ham qo'shilib ketayotgan edi.
  - Sababi: `build_filtered_cross_report_excel` funksiyasida `norm_tovar = db.normalize_type_key(tovar_turi)` ishlatilgan va u barcha `x`+raqamli kodlarni `"xabib"` ga aylantirib, umumiy hisobotdagi jamlangan `xabib` (82.82 kg) metrikasini olib berayotgan edi.
- **Yechim & Arxitektura**:
  - `build_filtered_cross_report_excel`: Tovar turini normalizatsiya qilishda `db.normalize_telegram_type_key` ga o'tkazildi. `x657`, `x637`, `x517` va sof `xabib` alohida-alohida olinadi.
  - `calculate_report_metrics`: Reys inventaridagi har bir xom tovar turi (`raw_inv = db.get_inventory(report_id)`) uchun o'zining mustaqil vazni, $H3$ karobka taqsimoti va $kg\_fix$ deltalari bilan `metrics` ga joylashtiriladi.
  - Agar reysda `X657` mavjud bo'lmasa, `0.00 kg` deb ko'rsatiladi (avvalgidek xabib og'irligi qo'shilmaydi).
  - Agar reysda `X657` (yoki `X637`, `X517`) mavjud bo'lsa, faqat uning sof vazni va unga tegishli karobka og'irligi ko'rsatiladi.
  - `db.get_report_kg_fixes`: `kg_fix` deltalari ham har bir tovar turi bo'yicha (`normalize_telegram_type_key`) alohida saqlanadi.
  - Barcha 22 ta avtomatlashtirilgan testlar muvaffaqiyatli o'tdi.

### X. Filtr va Excel Eksport Oynasida Reys Yaratilgan Vaqtini Ko'rsatish (2026-10-10)
- **Talab & Maqsad**:
  - Foydalanuvchi "Filtr va Excel eksport" oynasida (`#reportsFilterSheet`) qaysi reys qachon ochilganini darhol ko'rish va adashmaslik uchun reys nomlari yonida uning yaratilgan sanasi va vaqti ko'rsatilishi so'raldi.
- **Yechim & Arxitektura**:
  - `webapp/js/app.js` (`openReportsFilter`):
    - Har bir reys uchun `timeText = rep.created_at ? fmtTs(rep.created_at) : ""` hisoblanadi (masalan, `10.10.2026 14:30`).
    - Har bir reys checkbox qatorida `<div class="filter-report-checkbox__info">` konteyneri ichida `<span class="filter-report-checkbox__name">` (reys nomi), `${specialBadges}` (agar maxsus reys nomi bo'lsa) va `<span class="filter-report-checkbox__time">` (yaratilgan sana/vaqt) joylashtirildi.
    - `label.dataset.time = timeText.toLowerCase()` qo'shildi va `#filterReportsSearch` qidiruv maydonida sana bo'yicha ham real vaqtda qidirish imkoniyati ta'minlandi.
  - `webapp/css/styles.css`:
    - `.filter-report-checkbox__info`: `flex: 1; min-width: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 6px;` — keng ekranlarda nom, badge va vaqt bir qatorda chiroyli joylashadi, tor ekranlarda esa vaqt avtomatik tarzda ikkinchi qatorga tushadi, hech qanday matn ezilmaydi.
    - `.filter-report-checkbox__time`: `font-size: 12px; font-weight: 500; color: var(--hint); letter-spacing: 0.01em;`.
    - `.filter-report-checkbox__badge`: `flex: none; margin-left: auto;` bilan o'ng tomonga qat'iy biriktirildi.
  - `webapp/index.html`:
    - Qidiruv placeholderi yangilandi: `"Reys nomi, maxsus nom yoki sana bo'yicha qidirish..."`.
    - Keshni tozalash (cache busting) uchun aktivlar versiyasi `?v=filterdate1` ga ko'tarildi.

### Y. Tezkor Rejimda (Fast Mode) Koeffitsient va Karobka Og'irligini Eslab Qolish hamda Reyslar Sahifasida Refresh Tugmasi (2026-10-11)
- **Talab & Maqsad**:
  - Obshiy ves xizmat formalarida (`top`, `topchiqgan`, `bizda`, `chiqgan`) tezkor rejim (`Fast Mode`) yoniq bo'lganda, har safar rasm olib saqlangandan keyin tanlangan karobka og'irligi (masalan, 1.22 yoki 1.4 yoki boshqa chip) o'chib ketmay, keyingi yozuvlar uchun ham saqlanib qolishi so'raldi.
  - Kargolarga tarqatishda ham xuddi shu qulaylik: tezkor rejimda (`reysFast`) koeffitsient (ayirilmasin, karobka og'irligi yoki 0.94, 1.22 chiplari) va tovar turi keyingi yozuvlar uchun eslab qolinishi.
  - Asosiy reyslar sahifasida (`#/reports`) sahifani butunlay yangilaydigan (reload) `Refresh` tugmasi bo'lishi (navbarda mavzu almashtirish tugmasi yonida).
- **Yechim & Arxitektura**:
  - `webapp/js/app.js`:
    - `resetTop(full)`: `if (full || (!state.topFast && !remember))` tekshiruvi o'rnatildi. Yangi yozuv saqlangandan so'ng (`resetTop(false)`), agar `topFast` (yoki `remember`) yoniq bo'lsa, tanlangan karobka og'irligi (`topCoef`, faol chip va custom qiymat) tozalanmaydi va keyingi kiritishlar uchun saqlanib qoladi.
    - `resetForm(full)`: `if (full || (!remember && !state.reysFast))` tekshiruvi orqali Kargolarga tarqatishda ham tezkor rejim faol bo'lganda tovar turi va koeffitsient (`Ayirilmasin` karobka og'irligi yoki yonidagi chiplar) to'liq saqlanib qoladi.
    - `els.homeRefreshBtn`: Click bo'lganda tebranish (haptic feedback), aylanuvchi animatsiya (`.is-spinning`) va butun sahifani qayta yuklash (`window.location.reload()`) bajariladi.
  - `webapp/index.html`:
    - `homeScreen` navbari ichida `.screen__top-actions` konteyneri yaratilib, `#homeRefreshBtn` (Material Design reload ikonkasi) va `#homeThemeBtn` yonma-yon joylashtirildi.
    - Keshni tozalash (cache-busting) uchun versiyalar `?v=fastmode1` ga oshirildi.
  - `webapp/css/styles.css`:
    - `.screen__top-actions`: `display: flex; align-items: center; gap: 8px;`.
    - `.theme-btn.is-spinning .ic`: `@keyframes spin-refresh` orqali 360° silliq aylanish animatsiyasi berildi.

### Z. Maxsus Reys Hisobot Matnlarini Alohida Qatorlar Bo'yicha Nusxalash Modali va Yakuniy Nuqta Standarti (2026-10-12)
- **Talab & Maqsad**:
  - Maxsus reys nomi (`special_name`) biriktirilgan reyslarda hisobot matnlarini (Word DOCX dagidek) har bir qatorini alohida copy tugmasi bilan modal oynada ochib berish.
  - `(O'zimizga qolgan.)` qatoridan pastdagi barcha kargo ma'lumotlari (`MANDARIN`, `AKB`, `JET`, `XABIB` va h.k.) oxirida qat'iy nuqta (`.`) qo'yilishi (masalan, `MANDARIN (M219) - 179.83 KG.`). Bu qoida DOCX hujjati hamda nusxalanuvchi modal oynada 100% bir xil qo'llanilishi kerak.
  - Shuningdek modal oynada "Barchasini nusxalash" va Word (.docx) faylini to'g'ridan-to'g'ri yuklab olish tugmalari bo'lishi.
- **Yechim & Arxitektura**:
  - `app/excel_export.py`:
    - `get_special_docx_lines(report_id: int)` funksiyasi ajratildi — Word hujjati va API uchun yagona ishonchli manba (single source of truth).
    - `(O'zimizga qolgan.)` dan keyingi barcha kargo qatorlari oxiriga nuqta qo'shildi: `cargo_lines.append(f"{cargo_name}{special_label} - {w:.2f} KG.")`.
    - `build_special_docx(report_id: int)` endi `get_special_docx_lines` dan foydalanadi va shu qatorlarni Word paragraf sifatida yozadi.
  - `app/server.py`:
    - `GET /api/reports/{id}/special-text`: Ushbu reys uchun hisobot matnlarini qatorlar massivi sifatida (`lines: list[str]`) qaytaruvchi yangi JSON endpoint.
    - `GET /api/export/docx-text`: `report_id` query parametri bilan ishlaydigan muqobil endpoint.
  - `webapp/index.html`:
    - 3 nuqta (kebab) menyusida `#reportMoreTextBtn` ("Hisobot matnlari (nusxalash)") qo'shildi.
    - `#specialTextBackdrop` va `#specialTextSheet`: Har bir qator uchun alohida `.special-text-row` va `.special-text-row__copy` tugmasi, tepada "Barchasini nusxalash" (`#specialTextCopyAllBtn`) hamda "DOCX yuklab olish" (`#specialTextDownloadDocxBtn`) tugmalari.
    - Keshni tozalash uchun aktivlar versiyasi `?v=specialtext1` ga oshirildi.
  - `webapp/css/styles.css`:
    - `.sheet--special-text`: Mobil uchun qulay balandlik (88vh), elastik aylantirish (scrolling).
    - `.special-text-row`: Qator tartib raqami, monospace qalin matn, hover effekti va alohida nusxalash tugmasi.
    - `.special-text-row__copy.is-copied`: Yashil rang, nusxalanganlik ikonasi va tebranish effekti.
  - `webapp/js/app.js`:
    - `openSpecialTextModal(rep)`: Modalni ochadi, API dan qatorlarni yuklab oladi va chizadi.
    - Kartadagi maxsus reys nomining o'zi (`.report-item__special-badge`) bosilganda ham shu modal darhol ochiladi.
    - `copyToClipboard(text)`: `navigator.clipboard` va iOS Telegram WebApp fallback (`document.execCommand('copy')`) orqali xavfsiz buferga nusxalash.
    - `anyOverlayOpen`, `syncBackButton`, `onBack`: Telegram Mini App apparat orqaga tugmasi va `body.locked` to'g'ri sinxronlashtirildi.
  - `tests/test_server_api.py`:
    - `/api/reports/{rid}/special-text` endpointi va barcha kargo qatorlari oxirida `.` mavjudligi bo'yicha avtomatlashtirilgan test tekshiruvi qo'shildi. Barcha 22 ta test 100% muvaffaqiyatli o'tmoqda.

### AA. Kargolarga Tarqatishda Yangi "Ombor Holati" Tabi va Karobkalar Soni Ko'rsatkichi (2026-10-12)
- **Talab & Maqsad**:
  - Kargolarga tarqatish ekraniga yangi mustaqil tab qo'shish ("Ombor holati").
  - "Adashgan yuklar" (tab 2) pastida joylashgan barcha tovar turlari ombor qoldig'ini (`#balances`) yangi tabga ko'chirish.
  - Har bir tovar turi bo'yicha nafaqat uning sof og'irligi (`kg`), balki ushbu reys bo'yicha nechtadan karobka (yuk yozuvi) mavjudligini ham ko'rsatish (`4 ta karobka`, `0 ta karobka`).
- **Yechim & Arxitektura**:
  - `app/db.py`:
    - `_box_counts(c, report_id)` va `get_box_counts(report_id)` qo'shildi (`SELECT UPPER(TRIM(tovar_turi)) AS t_type, COUNT(*) AS count FROM activity WHERE report_id = ? AND action = 'reys' AND deleted_at IS NULL GROUP BY UPPER(TRIM(tovar_turi))`).
    - `add_reys`, `edit_reys`, `delete_entry` funksiyalari o'zgarish sodir bo'lganda yangilangan `box_counts` lug'atini qaytaradi.
  - `app/server.py`:
    - `GET /api/inventory`: Endi `{"inventory": inv, "box_counts": counts}` ko'rinishida tovar turlari qoldiqlari bilan birga karobkalar sonini ham qaytaradi.
    - `POST /api/report`, `PUT /api/report/{id}`, `DELETE /api/entry/{id}` yangilangan `box_counts` ni o'z ichiga oladi.
  - `webapp/index.html`:
    - Kargolarga tarqatish navbarida 3-tab: `<button class="tab" role="tab" data-tab="stock">Ombor holati</button>`.
    - `#panel-lost` dan pastdagi `work-card--balances` olib tashlandi (transfer ekrani ixcham va toza bo'ldi).
    - Yangi `#panel-stock` qo'shildi: yuqorisida xulosa kartalari (Jami og'irlik, Jami karobkalar, Mavjud tovarlar), real vaqtda tovar qidirish maydoni (`#stockSearchInput`) va ombor kartalari tarmog'i (`#balances`).
    - Keshni tozalash uchun versiya `?v=ombor2` ga ko'tarildi.
  - `webapp/css/styles.css`:
    - 3 ta tab mobil qurilmalarda sig'ishi uchun `.tab` font-size va padding qiymatlari moslashtirildi (`clamp(12px, 3.2vw, 14px)`).
    - `#panel-lost` ning desktop media query griddagi ortiqcha bo'sh joyi olib tashlandi.
    - `.stock-summary`, `.stock-summary__card`, `.stock-search-wrap`, `.bal-cell--active`, `.bal-cell__boxes`, `.bal-cell__boxes--has` dizayni ishlab chiqildi.
    - **UI Grid va Karta Collision Tuzatishi**: Tor ekranlarda kartalar bir-birining ustiga chiqib ketishi (overflow) butunlay bartaraf etildi. `body.work-open .balances, body.work-open .balances--stock` uchun ustun kengligi `minmax(150px, 1fr)` (mobilda `minmax(130px, 1fr)`) ga oshirildi. `.bal-cell` 96px balandlik va vertikal flex bilan ta'minlandi.
  - `webapp/js/app.js`:
    - `els.panels` ga `stock: $("#panel-stock")` ulandi.
    - `setTab("stock")` va `/report/:id/kargo/stock` marshrutlash qo'llab-quvvatlandi.
    - `renderBalances()`: Karta ichki tuzilishi 3 qavatli toza vertikal tartibga keltirildi: 1-qator tovar nomi (`.bal-cell__name`), 2-qator tabular 20px og'irlik (`.bal-cell__val`), 3-qator pastda `fit-content` karobkalar soni nishoni (`.bal-cell__boxes`, `${count} ta karobka`). Shu tariqa nom uzunligi yoki nishon sig'may qo'shni kartalarni yopib qo'yishi 100% bartaraf etildi.
    - `loadInventory` va outbox sinxronizatsiyasida `box_counts` to'liq qabul qilinadi.
  - `tests/test_server_api.py`:
    - `/api/inventory` da `box_counts` qaytishi va kargo yozilganda uning hisoblagichi 1 ga teng bo'lishi tekshirildi. Barcha 22 ta avtomatlashtirilgan test 100% muvaffaqiyatli o'tdi.

### BB. Bosh Sahifada Fon Sozlamalari (Settings) va 1 Daqiqagacha Video Fon (Loop) (2026-10-12)
- **Talab & Maqsad**:
  - Bosh sahifa navbarida (`#/reports`) reload tugmasi yoniga sozlamalar (settings) tugmasini qo'shish.
  - Bosilganda butun veb-saytning orqa fonini (background) o'zgartirish: 1 daqiqagacha video fon qo'yish (loop rejimida uzluksiz aylanuvchi) yoki rasm fon qo'yish imkoniyatini yaratish.
  - O'qilishi va kontrastini ta'minlash uchun qoraytirish darajasi (dimming) va xiralashtirish (blur) sozlamalari bo'lishi.
- **Yechim & Arxitektura**:
  - `webapp/index.html`:
    - `<body>` boshiga fixed fon konteyneri joylashtirildi: `#appBgWrap` ichida `#appBgVideo`, `#appBgImage` va `#appBgOverlay`.
    - Bosh sahifa navbarida (`#homeScreen .screen__top-actions`) `#homeRefreshBtn` yoniga yangi `#homeSettingsBtn` (⚙️ ikonkasi) qo'shildi.
    - Yangi `#bgSettingsSheet` va `#bgSettingsBackdrop` bottom sheet qo'shildi: jonli mini-prevyu ekranchasi (`#bgPreviewCard`), video yuklash (`#bgPickVideoBtn`), rasm yuklash (`#bgPickImageBtn`), standart fonga qaytarish (`#bgResetBtn`), qoraytirish slayderi (`#bgDimRange`, 10% - 85%) va xiralashtirish slayderi (`#bgBlurRange`, 0px - 20px).
    - Aktivlar versiyasi `?v=custombg1` ga oshirildi.
  - `webapp/css/styles.css`:
    - `body:not(.work-open) .topbar, body:not(.work-open) .content { display: none !important; }`: Foydalanuvchi hisobotlar ro'yxati (`#/reports`) yoki reys menyusida bo'lganda, orqada yotgan kargo ishchi formasi (`.content` va `.topbar`) butunlay renderdan o'chirildi, kartalar ustma-ust tushishi 100% bartaraf etildi.
    - `.app-bg-wrap`: `position: fixed; inset: 0; z-index: -1 !important; pointer-events: none; overflow: hidden;`.
    - `body.has-custom-bg`: Barcha ekranlar (`.screen`) va toolbarlar shaffof qilinib, kartalar (`.work-card`, `.report-item`, `.menu-btn` va h.k.) zamonaviy yarim shaffof shisha (`backdrop-filter: blur(14px); background: color-mix(in srgb, var(--fill) 82%, transparent);`) uslubiga moslashtirildi.
    - Ichki overlay ekranlar (`#entriesScreen`, `#activityScreen`): `color-mix(in srgb, var(--bg) 88%, transparent)` va `backdrop-filter: blur(24px)` bilan mustaqil shisha qoplamasiga ega bo'ldi.
    - Slayderlar, tugmalar va mini mockup prevyu dizayni ishlab chiqildi. Aktivlar versiyasi `?v=custombg2` ga ko'tarildi.
  - `webapp/js/app.js`:
    - Alohida xavfsiz lokal baza: `BG_IDB_NAME = "reys-bg-store", BG_IDB_STORE = "background"`.
    - Video yuklashda `tempVideo.duration` tekshiriladi: agar 60 soniyadan oshsa (`> 60.5s`), o'zbekcha ogohlantirish berilib bekor qilinadi. Hajmi 60 MB gacha cheklanadi.
    - Video uzluksiz `loop`, ovozsiz `muted playsinline` va `autoplay` rejimida ishlaydi, shuningdek mobil brauzerlar uchun `onended` zaxira qayta o'ynatish kodi qo'shildi.
    - Qoraytirish (`--bg-dim`) va xiralashtirish (`--bg-blur`) parametrlari real vaqtda `localStorage` ga saqlanadi va ilova yuklanganda tiklanadi.
    - Barcha navigatsiya hodisalari (`syncBackButton`, `anyOverlayOpen`, `onBack`) bilan to'liq integratsiya qilindi.
  - `tests/test_server_api.py`:
    - Barcha 22 ta avtomatlashtirilgan backend testlari muvaffaqiyatli o'tdi.

### CC. Yuklanganlar (Entries Viewer) 0.1 Soniyada Tezkor Ochilish va Lazy-Loading Sahifalash (2026-10-17)
- **Talab & Muammo**:
  - 136 ta yoki undan ortiq yozuvga ega bo'lgan reyslarda (masalan, M305–M306) "Bizda qoladigan" (va boshqa bo'limlarda) "Yuklanganlar" ochilganda, hisoblagich darhol 136 ta deb ko'rsatsa ham, kartochkalar 30–60 soniya kutib qolgan yoki ekranni qotirib qo'ygan.
  - Sababi: `loadEntries` funksiyasi barcha 136 ta yozuvning rasmlarini (`fetchEntryFiles`) bloklovchi `Promise.all` bilan oldindan yuklab olishga urinardi. 200+ rasm parallel so'ralib, mobil brauzerlarning 6 ta ulanish limitiga tiqilardi.
- **Yechim & Arxitektura**:
  - `app/server.py`:
    - `_identity` funksiyasi Telegram Mini App `init_data` parametrini `request.query_params.get("init_data")` orqali ham qabul qiladigan qilindi. Natijada `<img>` teglari to'g'ridan-to'g'ri `/api/entry/{id}/photo/{idx}?init_data=...` orqali avtorizatsiyadan o'tib, brauzer HTTP keshidan (Cache-Control 24 soat) foydalanadi.
  - `webapp/js/app.js`:
    - **Instant Metadata Load**: `loadEntries(kind)` barcha yozuvlar ro'yxatini olgach, rasmlarni kutmasdan bir zumda (0 millisekundda) `state.entries[kind]` ga o'tkazadi va ekranni chizadi. Natijada yozuvlar ekrani **0.1 soniyada** ochiladi!
    - **To'liq Qidiruv va Filtr**: Barcha 136+ ta yozuv xotirada bo'lganligi sababli, qidiruv (kod, tur, og'irlik) va filtrlar (sana, holat, tovar) barcha yozuvlar bo'yicha bir zumda ishlaydi va natijani sahifalab beradi.
    - **Lazy / On-Demand Rasmlar**: 1-sahifadagi 15 ta kartochka uchun rasmlar `loading="lazy"` va to'g'ridan-to'g'ri URL bilan yuklanadi. Rasm yuklanguncha `.entry-thumb.is-loading` animatsiyasi ishlaydi.
    - **On-Demand Edit & Lightbox**: Tahrirlash (Edit) bosilganda, faqat o'sha yozuvning 1-2 ta rasmi `ensureEntryFiles` orqali yuklanadi. Lightbox esa to'g'ridan-to'g'ri rasm manzili orqali ishlaydi. Sahifa o'zgarganda avtomatik tepaga scroll qilinadi.
  - `webapp/css/styles.css`:
    - `.entry-thumb.is-loading`, `.entry-thumb.is-error` va `.entries__loading` spinner animatsiyasi qo'shildi.
    - Aktivlar versiyasi `?v=fastentries1` ga ko'tarildi.
  - `tests/test_server_api.py`:
    - `api/entries` va query param `init_data` orqali rasm olish to'liq tekshirildi. Barcha 22 ta avtomatlashtirilgan test 100% muvaffaqiyatli o'tdi.

### DD. Bosh Sahifada (#/reports) Arxivni Oyma-oy Papkalar (Monthly Folders) Bo'yicha Tashkil Qilish va Tugmalar Ustma-ust Tushishini Tuzatish (2026-10-17)
> **Qisman eskirgan**: akkordeon ko'rinishi va `reys_open_archive_months` xotirasi FF bo'limida papka to'ri bilan almashtirilgan.
- **Talab & Maqsad**:
  - `#/reports` bosh sahifasida oxirgi 3 ta hisobotdan tashqari barcha eski hisobotlar (4-dan 200 tagacha) ilgari bitta uzun tekis ro'yxat sifatida ochilar edi.
  - Foydalanuvchi talabi: Arxivni yillar va oylar bo'yicha papkalarga (folders) bo'lish, masalan, Sentabr 2026, Avgust 2026 papkalari bo'lishi va ichiga kirilganda o'sha oydagi reyslar turishi.
  - Skrinshotdagi muammo: Papkalar desktopda 2 ustunli tor gridga tushib qolgani sababli "Oktyabr" ochilganda yonidagi "Sentabr" o'ng tomonda tiqilib turib qolgan va ichidagi kartochkalar torayib, `.report-item__actions` dagi "Nom", "Excel" va "O'chirish" tugmalari bir-birining ustiga chiqib ketgan.
- **Yechim & Arxitektura**:
  - `webapp/js/app.js`:
    - `groupReportsByYearMonth(reports)`: Har bir hisobotning `created_at` vaqtidan Yil va Oyni ajratib olib, yangidan eskiga qarab saralangan guruhlarga (masalan: `2026-10`, `2026-09`, `2026-08`) ajratadi.
    - `openArchiveMonths`: Ochiq papkalar holati `localStorage` (`reys_open_archive_months`) ga saqlanadi. Birinchi marta ochilganda foydalanuvchi qulayligi uchun eng oxirgi oy papkasi avtomatik ochiq turadi.
    - `monthFolderItem(group, isOpen)`: Har bir oy uchun interaktiv papka kartochkasi: 📁 / 📂 ikonkasi, `Sentabr 2026` sarlavhasi, `${count} ta reys` nishoni va rotatsion chevron. Papka ichida shu oyga tegishli barcha `reportItem(rep)` kartalari (ochish, tahrirlash, Excel, 3 nuqta menyusi) to'liq ishlaydi.
    - Papkalar ro'yxati `.archive-folders-list` klassiga o'tkazilib, `.report-list` gridiga adashib kirmasligi ta'minlandi.
    - Qidiruv (`#homeSearchInput`): Reys nomi, maxsus nom yoki oy nomi (masalan: "Sentabr", "Avgust") yozilganda, barcha reyslar orasidan bir zumda topiladi.
  - `webapp/css/styles.css`:
    - `.archive-folders-list`: `display: flex !important; flex-direction: column !important; width: 100% !important;` orqali har bir oy papkasi 100% to'liq kenglikda vertikal akkordeon qilib joylashtirildi.
    - `.report-list--archive-month`: Desktopda keng 2 ustunli (`repeat(2, minmax(0, 1fr))`), mobilda 1 ustunli qilib sozlandi.
    - `.report-item__actions`: `display: flex; align-items: center; flex-wrap: wrap;` qilinib, `.report-item__edit, .report-item__xls, .report-item__del` tugmalariga `min-width: max-content; flex-shrink: 0; white-space: nowrap;` berildi. `.report-item__del` ga `margin-left: auto;` qo'shildi. Natijada yozuvlar hech qachon qisilib bir-birining ustiga tushib ketmaydi.
    - Papkalarni yopish (Collapse/Accordion fix): ilgari `openArchiveMonths.size === 0` tekshiruvi sababli barcha papkalar yopilganda oxirgi oy avtomatik qayta ochilib qolayotgan edi. `openArchiveMonthsInitialized` holati kiritildi va papka tugmasi bosilganda DOM da in-place silliq yopiladi/ochiladi.
    - Aktivlar versiyasi `?v=archivefolders3` ga ko'tarildi.
  - `tests/test_server_api.py`:
    - Barcha 22 ta avtomatlashtirilgan backend testlari muvaffaqiyatli o'tdi.

---

### EE. Ko'p Reysli Filtrda TOP va BIZDA Tovar Turlarini To'liq Ajratish (2026-11-08)
- **Talab & Maqsad**:
  - Foydalanuvchi oylik/ko'p reysli hisobot yuklab olish oynasida (`#reportsFilterSheet`) `TOP` tovar turini tanlaganda, Obshiy ves dagi haqiqiy TOP kargo og'irligi (`top_total`) o'rniga "Bizda qoladiganlar" (`bizda_total`) og'irligi yuklanib berayotgani aniqlandi.
  - Shuningdek, saralangan rasmlarni Telegram kanalga yuborishda ham (`POST /api/send-filtered`) `top` tanlanganda adashib `bizda` (O'zimizga qolgan) yozuvlari yuborilayotgan edi.
  - Maqsad: TOP va BIZDA kargolarini hisob-kitobda ham, Excel eksportida ham, Telegram yuborishda ham 100% to'liq ajratish.
- **Yechim & Amalga Oshirilgan Ishlar**:
  - `app/excel_export.py`:
    - `calculate_report_metrics(report_id)` funksiyasida `top_rows` va `top_total = round(sum(round(base + transfer, 4) for _, base, transfer in top_rows), 4)` hisoblandi.
    - `metrics["top"]` ob'ektiga `weight: top_total if top_total > 0 else top_inventory` o'rnatildi.
    - `metrics["bizda"]` ob'ektiga `weight: bizda_total` o'rnatildi.
    - `build_filtered_cross_report_excel`: `target_key == 'top'` bo'lsa `metrics.get('top')`, `target_key == 'bizda'` bo'lsa `metrics.get('bizda')` qat'iy ajratildi.
  - `app/db.py`:
    - `get_report_type_photos`: `target_key == 'top'` bo'lganda faqat `action == 'top'`, `target_key == 'bizda'` bo'lganda esa faqat `action == 'bizda'` yozuvlarining rasmlari olinishi ta'minlandi.
    - `get_matching_type_entries`: `target_key == 'top'` uchun faqat `action == 'top'`, `target_key == 'bizda'` uchun esa faqat `action == 'bizda'` yozuvlari qaytarilishi belgilandi.
  - `webapp/js/app.js`:
    - `openReportsFilter()` da `allTypes()` ro'yxatiga `BIZDA` tovar turi dinamik qo'shildi (`types.push("BIZDA")` va alfavit tartibida saralandi), shunda admin xohlasa "TOP", xohlasa "BIZDA" yuklarini alohida tanlab yuklab olishi mumkin bo'ldi.
  - `webapp/index.html`:
    - Aktivlar versiyasi keshni yangilash uchun `?v=topbizdafix1` ga oshirildi.
  - `tests/test_server_api.py`:
    - `test_cross_report_filtered_export` testida `top` (60.0 kg va 40.0 kg) hamda `bizda` (55.0 kg va 45.0 kg) ma'lumotlari kiritilib, Excel yuklab olishda va Telegram kanalga saralab yuborishda (`POST /api/send-filtered`) har ikkalasi alohida 2 tadan to'g'ri yozuvlarni olishi avtomatlashtirilgan test bilan tasdiqlandi.
    - Barcha 22 ta avtomatlashtirilgan test muvaffaqiyatli o'tdi (`22 passed in 10.74s`).

---

### FF. Oylik Excel va Windows Uslubidagi Arxiv Papkalari (2026-12-02)
> **Qisman eskirgan**: `month=all` HH bo'limida yillik (`month=YYYY`) bilan almashtirilgan.
- **Talab**: oy papkasidan va barcha oylar bo'yicha bitta Excel yuklash; har kargo alohida qatorda, toza ves (C) va karobka plus (E) jami. Arxiv Windows desktopdagi papkalardek ko'rinsin.
- **Backend** (`app/monthly_export.py`, `GET /api/export/monthly?month=YYYY-MM|YYYY`):
  - `report_totals(report_id)` — bitta reysning Umumiy hisobot varag'idagi C va E ustunlari. `calculate_report_metrics` og'irliklariga tayanadi, farqlarni varaqqa moslaydi: X-kod `kg_fix` lari xabibga, bo'sh custom kargo chiqmaydi, H3 = C3/G3 (G3 manfiy bo'lsa ham). Istisno — TOP: varaqda doim 0, shuning uchun Obshiy ves `top_total` idan (`metrics["top"]`) olinadi va JAMI ga kiradi.
  - `build_period_excel` (`_build_month_excel`, `_build_year_excel`); noto'g'ri oy → 400, reys yo'q → 404, limit 10/daqiqa.
  - Oy Toshkent vaqti (UTC+5) bo'yicha; faqat faol reyslar; "oxirgi 3 ta" ham kiradi.
  - `karobka` va nol qatorlar chiqmaydi. DB migratsiyasi yo'q, `build_umumiy_excel` o'zgarmagan.
  - Obshiy vesi hali kiritilmagan reysda MANDARIN (qoldiq formula) manfiy chiqadi — Umumiy hisobotdagidek, oylik jamiga ham shunday kiradi.
- **Frontend**: `monthFolderTile`, `monthFolderView`, `monthlyExcelButton`, `downloadMonthlyExcel`; CSS `.folder-grid`, `.folder-tile`, `.folder-view`, `.archive-xls`. Aktivlar `?v=monthlyexcel1`.
- **Tezlik** (lokal o'lchov, 320 yozuvdan): 47 reys ~1 s, 200 reys ~4 s.
- **Testlar**: `tests/test_monthly_export.py` varaq bilan tenglikni tekshiradi (to'liqsiz reyslar bilan).

---

### GG. Kerakli Karobkalar va Aniq Qidiruv (2026-12-02)
- **Talab**: har reys uchun kerakli karobkalar ro'yxati; Top va Bizda qoladiganda shu kod saqlansa ogohlantirish; Yuklanganlarda badge; "1" qidirilganda 10–19 chiqmasligi uchun aniq qidiruv.
- **Baza**: `needed_boxes(id, report_id, code, created_at, UNIQUE(report_id, code))` — additiv; `_prune` reys bilan birga o'chiradi.
- **API** (`app/server.py`): `GET|POST /api/reports/{id}/needed-boxes`, `PATCH|DELETE .../{box_id}`; 400 bo'sh/uzun kod, 409 takroriy kod yoki 500 limit (limitda hech narsa saqlanmaydi), 404 boshqa reys karobkasi.
- **Frontend**: `boxKey`, `isNeededBox`, `loadNeededBoxes`, `warnIfNeeded`, `neededBoxAlert`, `#neededSheet`, `.entry-status--needed`, `#entriesExactBtn`.
- Ro'yxat reys va Top/Bizda formasi ochilganda yangilanadi; forma ochiq turganda boshqa admin qo'shgan kod forma qayta ochilguncha ko'rinmaydi.
- `db.normalize_box_code` va `boxKey` bir xil qoida — birga o'zgartiriladi.
- **Testlar**: `tests/test_needed_boxes.py`.

---

### HH. Yil Papkalari (2026-12-02)
- **Talab**: yil yopilganda uning oylari bitta yil papkasiga o'tsin (2026, 2027 …); 31-dekabr 23:59 da avtomatik yopilsin; yillik Excel yil papkasida bo'lsin.
- **Backend**: `app/archive_years.py` — `is_over`, `closed_years`, `set_closed`; `POST /api/archive/years/{year}` (400 noto'g'ri tana, 404 reyssiz yil, 409 tugagan yilni ochish). Yopilish `app_settings` da (`archive_year_closed:{yil}` = `1`/`0`), jadval va migratsiya yo'q. Avtomatik yopilish sanadan hisoblanadi, fon vazifasi yo'q.
- `monthly_export.build_period_excel(period)`: `YYYY-MM` — oy, `YYYY` — yil.
- **Frontend**: `archiveRootView`, `yearFolderTile`, `yearFolderView`, `setArchiveYear`, `closedYears`. Ochiq turgan sahifada avtomatik yopilish ro'yxat qayta yuklanganda ko'rinadi.
- "Oxirgi 3 ta" reys yopilgan yilniki bo'lsa ham yuqorida qoladi; Excelga kiradi.
- **Testlar**: `tests/test_archive_years.py`. Aktivlar `?v=archiveyears1`.

---

### II. Solishtirish (2026-12-02)
- **Talab**: har reysda Excel manifestlardagi karobka og'irliklarini (I = kod, J = kg) Top va Bizda yozuvlari jami bilan solishtirish (dastlab alohida tab edi, birlashtirildi: manifestda karobka qaysi bo'limga tegishli ekani yo'q); bir nechta fayldagi bir xil kodlar qo'shiladi (17 + 20 = 37).
- **Backend** (`app/compare.py`): `parse_boxes` (birlashtirilgan J, takroriy sarlavha, matnli son, fayl cheklovlari), `compare`. `db.py`: `compare_files` jadvali (additiv), `box_weights`, `_prune` da tozalash.
- **API**: `GET /api/reports/{id}/compare`, `GET .../compare/excel` (404 — fayl yuklanmagan), `POST` (multipart `file`), `DELETE .../compare/{file_id}`. 400 buzuq/noto'g'ri fayl, 409 takroriy fayl yoki 50 limit, 413 10 MB dan katta, 404 boshqa reys fayli.
- `compare_files.section` eski ma'lumot (`top`/`bizda`), yangilari `all`. Ikkala tabga yuklangan aynan bir fayl `sha256` bo'yicha bir marta sanaladi va birga o'chiriladi.
- **Frontend**: `#compareScreen`, `#compareExcel`, `openCompare`, `uploadCompareFiles`, `renderCompare`; fayllar ketma-ket yuklanadi, xatolar fayl nomi bilan ko'rsatiladi.
- J qiymati har qatorda takrorlangan (birlashtirilmagan) Excel'da og'irlik ko'p marta qo'shiladi — manifestda J karobkada bitta bo'lishi shart.
- Hali serverga tushmagan oflayn yozuvlar hisobga kirmaydi. **Testlar**: `tests/test_compare.py`.

---

## 4. Yangilanishlar Bo'yicha Qat'iy Qoidalar

1. Har qanday yangi endpoint yoki xususiyat qo'shilganda `HANDOFF.md`, `AGENTS.md` va `CLAUDE.md` birgalikda yangilanadi.
2. Har bir o'zgarishdan so'ng `python -m pytest` orqali barcha testlar muvaffaqiyatli o'tishi tekshiriladi (real baza turgan papkada emas, alohida klonda).
3. Hech qachon foydalanuvchi ma'lumotlari yoki eski migratsiyalar o'chirilmasligi lozim (har doim additiv o'zgarishlar).
4. Yangi parametrlar kiritilganda `.env.example` da namunasi ko'rsatilishi va lokal fallback ta'minlanishi shart.

