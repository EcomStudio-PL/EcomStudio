# GrovShot — stabilność i kontrola wersji silnika (28.11.2026)

Ostatnia aktualizacja stabilizacyjna zaakceptowanego GrovShot. Logika generowania obrazów pozostała bez zmian:
- prompty, plan, karta, referencje, Product Lock, parametry Nano Banana Pro;
- Opus 5.5 Medium, baza wiedzy, cennik.

Dowód: test S20 / S20b (sekcja 6).

## 1. Stan zaakceptowanego silnika (zapisany przed zmianami)

| element | wartość |
|---|---|
| commit | `main` f7f71e2 |
| implementacja | `grovshot-lifestyle-1.1` (`SHOT_ENGINE_VERSION`) |
| ustawienia `app_settings.grovshot_shot` | Opus 5.5 `medium` (karta, plan, prompt); prompt `variant: b`; `references: exact_admin`; limity tekst 5 / obraz 2; budżet tekstu 3 USD; minimalny opis 80 znaków |
| baza wiedzy | aktywna v5, `c3f4ba92-…`, sha `b7e4ee80…40f1` |
| model obrazu | `gemini-3-pro-image` (Nano Banana Pro) |

Sumy SHA-256 plików odpowiadających za jakość są w `lib/grovshot-shot/engine-versions.ts` (`frozen`). Test S20b sprawdza je przy każdym uruchomieniu.

## 2. Incydenty z 27.11.2026 (dane PROD)

Godziny w strefie Europe/Warsaw.

| | run | wynik | przyczyna |
|---|---|---|---|
| A, 22:58 | `bc79345e-cb5c-4c54-a420-d54b8b325ed6` | 1/5, 3 kr. (analiza 2 + 1) | Ujęcia 1–4 zatrzymane **przed** wywołaniem API (`reference_invalid_plan`). Karta (Opus) oznaczyła Z1 jako `inne_produkty`, a tryb Exact References nie dopuszcza takiego zdjęcia jako referencji. Brak promptu, brak kosztu, brak opłaty. |
| B, 23:14 | `3b72829c-ba25-4256-b40c-74617827466c` | 4/5, 6 kr. (2 + 4×1) | Ujęcie 5 to detal z samym Z3, czyli twarde naruszenie planu `detail_without_whole`. Po ponownym planowaniu problem się powtórzył, więc ujęcie zablokowano (`plan_hard_violation`) przed API, bez opłaty. „7 kr.” zakładałoby dostarczenie 5 ujęć. |

**Czego nie potwierdzono jako przyczyny:**
- zamknięcia aplikacji;
- równoległej Miniaturki AI;
- timeoutów, HTTP 429/5xx i safety;
- Storage;
- lease.

Worker zakończył oba zlecenia w około 6 minut.

**Rzeczywista luka po stronie UX:** informacja o brakującym ujęciu istniała tylko w pamięci przeglądarki, więc znikała po odświeżeniu lub zmianie urządzenia. Naprawia to sekcja 4.

## 3. Praca w tle

Mechanizm się nie zmienił i jest zweryfikowany na PROD:
- pg_cron `grovbase-grovshot-worker` co minutę;
- pg_net → `https://grovbase.com/api/grovshot/worker` z tokenem z vault, odpowiedź 200;
- `after()` + łańcuch HMAC `/drive`;
- lease i przejmowanie zleceń.

Nowe elementy (0187):
- **Zlecenia starsze niż 26 h.** Worker prowadzi zlecenia z ostatnich 24 h. Starsze otwarte zlecenia bez aktywnego lease tick zamyka jako `expired` (`grovshot_srv_expire_stale`):
  - dostarczone ujęcia zostają, a kredyty równają się temu, co obciążyły dostawy;
  - zlecenie, w którym obciążenie jest w toku, **nie jest zamykane** — trafia do przeglądu admina (`grovshot_stale_review`, panel Wersje silnika).
- **Driver nigdy nie uruchomi zlecenia na niezmapowanej wersji silnika.** Kończy się ono `failed/engine_unavailable` przed jakimkolwiek wywołaniem i bez opłaty (`run.ts`).

## 4. Nieudane ujęcia: kafel, ponowienie, rozliczenie

**Status serwerowy.** `grovshot_shot_states` zwraca teraz `not_delivered` również dla ujęcia zakończonego zlecenia, które nie ma wiersza rozliczenia (wcześniej wisiało jako `queued`).

**Powiadomienia.** `grovshot_failed_shots(ws)` → `GET /api/grovshot/failed-shots`.
- Obejmują własne, zakończone zlecenia lifestyle z ostatnich 30 dni.
- Kafel pokazuje się dla każdego ujęcia, którego **ostatnia próba** niczego nie dostarczyła.
- Zlecenie zakończone przed planem daje jeden kafel `shot 0`.
- Kafel znika, gdy ponowienie dostarczy zdjęcie albo gdy klient je odrzuci (`grovshot_failed_shot_dismiss`, tabela `grovshot_shot_dismissals`). Odrzucenie ukrywa tylko powiadomienie, a zlecenie, zdjęcia i diagnostyka zostają.
- Stan jest na serwerze, więc kafel przetrwa odświeżenie i jest widoczny na innym urządzeniu.

**Kafel** (`components/genv3/grovshot-failed.tsx`):
- ma proporcje zamówionego zdjęcia i styl istniejącego kafla błędu;
- działa w PL/EN/DE, na telefonie, tablecie i desktopie (w niskich kaflach zapytania kontenerowe chowają opis przyczyny);
- tekst rozliczenia pochodzi z księgi: „nie pobrano” albo „zwrócono” (tylko gdy było obciążenie i zwrot);
- pokazuje wyłącznie kod przyczyny, bez surowych błędów.

**„Spróbuj ponownie”** (`startShotRegen(..., { retry: true })`):
- generuje **tylko** brakujące ujęcie;
- używa zapisanego promptu i referencji źródłowego zlecenia (kopiowanych z jego kroków) oraz jego formatu, rozdzielczości, modelu, bazy wiedzy, wersji silnika i release'u;
- nie uruchamia ponownie analizy, karty, planu ani pisania promptu;
- kosztuje stawkę pojedynczego ujęcia, bez analizy; cena jest widoczna w potwierdzeniu, a pobierana dopiero po dostarczeniu;
- jest idempotentne między kliknięciami i urządzeniami: klucz wynika z ostatniej nieudanej próby, a trwające ponowienie zwraca ten sam run;
- dla dostarczonego ujęcia zwraca `already_delivered`.

**Odmowa bez tworzenia czegokolwiek** (`shot_not_retryable`):
- ujęcie bez promptu, zablokowane przed generowaniem (incydenty A i B) — kafel uczciwie proponuje nowe zlecenie;
- odmowa safety — filtr dostawcy jest respektowany;
- zmienione referencje.

## 5. Kontrola wersji silnika (Admin → GrovShot → Wersje silnika)

**Pojęcia:**
- **Implementacja** to kod. `lib/grovshot-shot/engine-versions.ts` zawiera jawną mapę `engine_version → implementacja` (`replays`) i sumy SHA-256 plików jakości (`frozen`).
- **Wersja (release)** to wiersz `grovshot_engine_versions`. Jest **niezmiennym** snapshotem (blokuje to trigger), który zawiera:
  - ustawienia i konkretną wersję bazy wiedzy (id + sha);
  - modele i wariant promptu;
  - tryb referencji, kompatybilność i `config_sha256`.

**Statusy:** Produkcyjna (nowe zlecenia klientów), Testowa (nowe zlecenia adminów — klient nigdy jej nie dostanie, decyduje SQL po roli), Archiwalna.

**Akcje i reguły:**
- „Utwórz wersję testową” robi snapshot bieżących ustawień i aktywnej bazy wiedzy.
- „Opublikuj” wymaga wpisania numeru wersji.
- „Przywróć” (rollback) to ponowna publikacja wcześniejszej wersji.
- Historia trafia do `grovshot_engine_version_events` i `log_activity`.
- Zlecenie przypina `input.release` i kończy się na swojej wersji.
- Regeneracje i Exact Replay zachowują wersję i dane źródła.
- Wersja bez implementacji w danym wdrożeniu jest blokowana (`engine_unavailable`), bez opłaty i bez cichego fallbacku.
- Zmiana ustawień lub aktywacja KB **nie** trafia już do klientów automatycznie. Panel pokazuje ostrzeżenie o rozjeździe, a zmiana wchodzi przez utworzenie i publikację nowej wersji.

**v1** to wiersz utworzony migracją z rzeczywistej konfiguracji PROD w chwili jej uruchomienia: `grovshot-lifestyle-1.1`, KB v5.

**Zasada rozwoju:** nowy silnik to **nowa implementacja**:
- nowe pliki modułu i nowy wpis w rejestrze z własnymi `replays`;
- następnie wersja Testowa → publikacja;
- pliki `frozen` implementacji 1.1 się nie zmieniają (pilnuje tego S20b).

## 6. Testy

**Symulacje (mocki, bez płatnych wywołań):**

`npm run test:grovshot2` — 309/309, w tym nowa sekcja **S**:
- S1, S2 — klient znika po przyjęciu, worker kończy zlecenie;
- S3, S4 — Miniaturka i Retusz równolegle;
- S5 — dwóch członków zespołu;
- S6, S7 — 1/5 i 4/5 nieudanych;
- S8 — timeout, 429, 5xx, safety, Storage;
- S9, S10 — utrata drivera i wygaśnięcie lease bez podwójnej opłaty;
- S11 — zamknięty słownik powiadomień;
- S12 — ponowienie tylko brakującego ujęcia: ten sam prompt, te same referencje, stawka pojedyncza;
- S13 — kliknięcia z dwóch urządzeń;
- S15–S17, S19 — wersje: testowa, publikacja, rollback, zlecenie w toku, brak dostępu klienta;
- S18 — regeneracja zachowuje wersję, nieznana wersja jest odrzucana przez start i przez driver;
- S20 — odcisk promptów i referencji identyczny z `main` f7f71e2 (`4fc931c6…`); S20b — pliki jakości bajt w bajt.

`npm run test:grovshot-stability:sql` — 71 kontroli na prawdziwym Postgresie:
- obejmują T11, T13, T14, T15, T16, T17 i T19 oraz uprawnienia, RLS i stale sweep;
- kontrole kontrolne pokazują błąd na kodzie z 0162 i 0163.

**Dowód działania testów:** po wyłączeniu poprawek padają:
- S8d, S12d, S12e, S13c;
- S15b, S17;
- S18, S18c, S18d.

**Pozostałe zestawy:**
- zielone: grovshot-fix, grovshot-shot, grovshot-form, grovshot-promptb, grovshot1:planner, thumbnail, thumbnailparity, retouchforensic, genv3, gallerytools (+sql), credits, ledger (+sql), inflight:sql, grovshot2:sql/worker/knowledge, grovshot-kb:sql, i18n:scopes;
- typecheck i build przechodzą;
- `test:inflight` ma 2 błędy, które występują identycznie na `main` (nie są regresją).

**Produkcja:** bez płatnych kampanii testowych (wymagają zgody).

## 7. Wycofanie

1. **Kod.** Przywrócić poprzedni deploy na Vercel (Instant Rollback) albo `git revert` merge'a. Stary kod działa z migracją 0187, bo jest ona addytywna.
2. **Baza** (opcjonalnie, po wycofaniu kodu). Kroki z nagłówka `0187_grovshot_versions_failed_shots.sql`:
   - przywrócić `grovshot_worker_tick` (0163), `grovshot_shot_states` i `grovshot_run_status` (0162);
   - usunąć nowe funkcje i tabele.

   Żadne zlecenie ani rozliczenie nie jest modyfikowane.
3. **Rollback wersji silnika** bez wycofywania kodu: Admin → Wersje silnika → „Przywróć tę wersję”.
