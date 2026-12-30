# IPI Wallet · pilotaż lokalny na Linuksie

Ta wersja służy do prób na własnych kartach programowych. Używa testowego
profilu `ipi-virtual-lab-1` i lokalnego silnika kontraktów. Działa bez
czytnika, połączenia z Finance i opłat. Nie zasilaj testowych adresów.
Paczka nie jest podpisana. Suma kontrolna służy do wykrywania zmian plików.

## Uruchomienie

Użyj zwykłego konta na Linuksie amd64 z glibc 2.34 lub nowszą
(`getconf GNU_LIBC_VERSION`). Potrzebujesz środowiska graficznego,
bibliotek Electron (m.in. GTK 3, NSS, GBM, X11 i ALSA), możliwości zapisu
w profilu i obsługi przestrzeni nazw użytkownika dla izolacji procesów.
Pozostaw zabezpieczenia Electron włączone. Rozpakuj paczkę do osobnego
prywatnego katalogu, w którym można uruchamiać programy.

W katalogu z archiwum i dostarczonym obok plikiem SHA256SUMS wykonaj

```bash
sha256sum --check SHA256SUMS
tar -xzf ipi-pilot-linux-amd64.tar.gz
./ipi-pilot/start.sh
```

W katalogu źródłowym IPI tę samą aplikację uruchamia `./start-ipi-virtual.sh`.
Program zapisuje lokalny stan w profilu `ipi-wallet-virtual-lab`, zwykle
w `~/.config`. Dwa uruchomienia na tym samym koncie używają tego samego
profilu. Do próby wymiany plików użyj dwóch różnych kont lub komputerów.

## Kilka kart tej samej osoby

1. Utwórz dwie karty A i B. Po utworzeniu pierwszej wybierz **Zamknij kartę**,
   aby utworzyć następną. Zachowaj oba pliki `.ipicard` i oddzielne hasła.
2. Otwórz A, wybierz **Vault → Utwórz Vault**. Sprawdź adres i podpisz.
3. Wklej adres B albo wybierz własny plik B. Porównaj cały adres
   z oryginałem. Nazwa i adres w nagłówku pliku nie potwierdzają tożsamości.
   Podpisz zaproszenie kartą A.
4. Na tym samym urządzeniu otwórz B i przejdź do **Vault**. Na drugim
   urządzeniu najpierw użyj **Eksportuj grupę .ipivault** na A,
   przenieś ten plik i wybierz **Wczytaj grupę** na B. Na ekranie
   **Porównaj grupę** porównaj SHA-256 z eksportem na A, adres grupy,
   operacje i rolę swojej karty. **Wróć do grup** anuluje import bez zapisu.
   Jeśli wszystko się zgadza, potwierdź wczytanie. Przy aktualizacji wybierz
   **Dopisz operacje**. Starszy plik pozwoli otworzyć nowszy lokalny zapis.
   Przy rozbieżności zachowaj oba pliki i wstrzymaj podpisy.
5. Wybierz **Dołącz do grupy**. Porównaj adres grupy i pole **Karta
   zapraszająca** z danymi na urządzeniu A. Jeśli się zgadzają, podpisz kartą B.
   Widać dwie aktywne karty. Jeśli A działa na innym urządzeniu, wyeksportuj
   nową wersję z B i wczytaj ją na A.
6. Sprawdź odebranie uprawnień. Po podpisaniu zmiany przez jedną kartę
   druga musi wczytać aktualizację, aby zobaczyć usunięcie. Ostatniej
   karty nie można usunąć. Można tworzyć osobne grupy dla różnych potrzeb.

Licznik pokazuje otwarte zaproszenia wysłane z bieżącej karty. Przy 32
zaproszeniach poczekaj na przyjęcie lub cofnij jedno ze swoich. Historia
grupy mieści 64 operacje. Przy jednej wolnej pozycji można jeszcze przyjąć
lub anulować zaproszenie. Nowe wymaga miejsca na wysłanie i przyjęcie.
Inne operacje też zajmują miejsce. Uzgodnij kolejność między urządzeniami.

Do zapisu plików użyj systemu plików z obsługą dowiązań twardych, np.
ext4. Jeżeli po błędzie plik już istnieje, zachowaj oryginał. Sprawdź kopię
na osobnym profilu przed usunięciem jakichkolwiek danych.

**Każda przyjęta karta ma pełne uprawnienia.** W wersji sieciowej może
również wydać całe wspólne saldo. W laboratorium okno Vault testuje
członkostwo na kontrakcie V2 z symulowanymi danymi o kolekcji. Nie obsługuje
środków. Przenoszenie NFT poniżej odbywa się między kartami osobistymi.
Utworzenie grupy nie przenosi do niej wcześniej posiadanych aktywów.

## NFT, kopie i przenoszenie historii

- **Nowe NFT** tworzy folder z plikiem klucza `private/token.ipi`, grafiką
  PNG, metadanymi i dowodem emisji. Wybierz inne hasło niż do karty.
- **Otwórz NFT → Przekaż NFT** wymaga własnej drugiej karty testowej.
  Sprawdź obie strony i identyfikator. Zatwierdź hasłem nadawcy i NFT.
  Zmiana zapisuje się w historii profilu. Otwórz B i sprawdź ten sam folder.
- **Kopie → Kopia karty** zapisuje zaszyfrowaną kopię tego samego klucza.
  Ma ten sam adres i hasło. Kopia nie zastępuje niezależnej karty zapasowej.
- **Pełna kopia NFT** zapisuje `.ipibackup` z zaszyfrowanym kluczem obiektu,
  grafiką, metadanymi i historią. Wymaga aktualnego właściciela. Traktuj
  cały plik jako prywatny. Szyfrowanie dotyczy klucza. Karta jest osobno.
- **Eksportuj historię NFT** zapisuje `.ipisync` bez kluczy. Możesz to zrobić
  również po przekazaniu NFT. Drugie urządzenie potrzebuje tego samego
  pakietu NFT. Pliki historii ujawniają adresy i powiązania między nimi.
- **Wczytaj kopię lub historię** wyświetla właściciela i liczbę transferów.
  Sprawdź podgląd i potwierdź w ciągu trzech minut. Przy pełnej kopii
  wybierz katalog na nowy folder,
  przy historii wskaż istniejący pakiet. Po imporcie otwórz NFT i sprawdź
  właściciela. Nie nadpisuj starszą kopią aktualnego profilu.

## Granice próby

Synchronizacja wymaga ręcznego przekazywania plików. Uzgadniaj zmiany
kolejno, zawsze od najnowszego stanu. Profil offline może nie wiedzieć,
że inne urządzenie odebrało uprawnienia lub dokonało transferu.
Program odrzuca rozbieżne historie. Zachowaj wtedy oba oryginały
i wstrzymaj podpisy. Po przerwaniu importu sprawdź stan i wczytaj ten
sam plik ponownie. Nie usuwaj profilu w celu rozwiązania konfliktu.

Można zapisać do 64 grup, 64 operacji na grupę łącznie z utworzeniem,
32 oczekujących zaproszeń na zapraszającą kartę i 64 transfery na NFT.
Brak lokalnej historii oznacza, że znana jest tylko pierwotna emisja.
Utrata hasła może oznaczać utratę klucza. Kto ma kopię pliku i hasło,
ma też możliwość użycia klucza. Nie używaj prawdziwych środków.
