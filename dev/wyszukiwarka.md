# Wyszukiwarka dźwięków w zakładce SoundPady (2026-11-29)

Prośba właściciela: „w soundpadzie w zakładce soundpady dodaj wyszukiwarkę dźwięków. jeśli nic nie jest wpisane mamy sety
do wyboru ale jak wpisujemy to sety znikają i pojawiają się same dźwięki”.

## Co jest
- Pole „Szukaj dźwięków…” w pasku zakładki SoundPady (w tym samym miejscu, co szukajka w zakładce Soundscape).
- Puste pole: okładki setów jak dotąd. Wpisany tekst: zamiast setów płaska lista pasujących dźwięków ze wszystkich 33 setów
  (1170 dźwięków). Kafelek wyników to ten sam kafelek co na tablicy setu (pętla, „co N”, głośność, pasek postępu), tylko
  o jedną linię wyższy: pod nazwą dźwięku jest nazwa setu.
- Każdy wynik gra „po swojemu”: akcje kafelka biorą set z kafelka (`data-pad-id`), nie z ostatnio otwartego setu.
- Kod: `scripts/sound-search.mjs` (czyste funkcje, bez Foundry), `scripts/soundpad-app.mjs`, `templates/soundpad.hbs`
  (kafelek wyciągnięty do inline partiala `tasTile`, wspólny dla tablicy i wyników), `styles/soundpads.css`, `lang/*.json`.
- Testy: `node --test tests/sound-search.test.mjs` (9 testów, w tym cała biblioteka: każdy dźwięk znajduje się po własnej nazwie).
  Uwaga: `node --test tests/` na Windows/Node 22 nie działa (katalog traktowany jak plik), trzeba podać plik.

## Decyzje TYMCZASOWE (do potwierdzenia przez właściciela)
1. **Dopasowanie**: bez wielkości liter i bez polskich znaków (NFD + ł→l), interpunkcja = spacja. Przeszukiwane: nazwa
   dźwięku, nazwa setu, kategoria (klucz i nazwa po polsku/angielsku, np. „stwory”), tagi jeśli kiedyś będą w danych
   (dziś dane TTA tagów nie mają). Każde wpisane słowo musi gdzieś pasować (AND).
2. **Kolejność**: nazwa zaczyna się od zapytania > któreś słowo nazwy zaczyna się od słowa zapytania > słowa są w nazwie >
   trafienie tylko przez set/kategorię; w grupie alfabetycznie, potem po secie. Duplikaty (ten sam dźwięk w kilku setach)
   zostają, rozróżnia je nazwa setu.
3. **Od 1 znaku**, opóźnienie (debounce) **120 ms**.
4. **Limit 40 wyników** + linijka „Pokazano 40 z N. Wpisz więcej, by zawęzić.” Zamiast wirtualizacji: limit +
   `content-visibility: auto` na kafelkach wyników (niewidoczne kafelki nie liczą stylu/układu).
5. **Klawiatura**: Esc czyści pole (fokus zostaje w polu, wracają sety); drugi Esc na pustym polu zdejmuje fokus
   (okno się nie zamyka). Fokus i kursor zostają w polu przy każdym przerysowaniu.
6. **Trwałość zapytania**: przeżywa przerysowania (np. start/stop pętli, zmiany playlisty), przejście do Soundscape i z
   powrotem, wejście w set i powrót. Zamknięcie okna je czyści (nowe okno = sety), przeładowanie strony też.
7. **Brak wyników**: „Brak pasujących dźwięków.”
8. **Wstępne ładowanie**: indeks (33 pliki JSON setów) ładuje się przy pierwszym fokusie pola; dźwięk z wyników dekoduje
   się przy najechaniu kursorem (tablice setów dalej ładują cały set od razu).
9. Gracze: przycisk SoundPada jest tylko dla MG (bez zmian), więc gracz nie widzi zakładki ani szukajki.

## Pomiary (lane 8, świat invincible, MG, cała biblioteka 1170 dźwięków)
Jedno naciśnięcie klawisza po debounce = przygotowanie + szablon + podmiana DOM + listenery + wymuszony styl/układ:
- 40 wyników („e”, „th”, „door”): mediana 4,9–5,3 ms, p90 5,4–5,7 ms, max 6,1–8,1 ms (pojedyncze przekroczenia 6,06 ms).
- 14 wyników („thunder”): 2,9 ms; 0 wyników: 1,4 ms; powrót do setów: 3,0 ms.
- Przed `content-visibility` i przy limicie 60: ~25–33 ms na klawisz (stąd limit 40 + content-visibility).
- Pierwsze wyszukiwanie (ładowanie 33 JSON-ów): ~29 ms ściany, głównie asynchroniczny fetch; fokus pola ładuje je wcześniej.
- Samo dopasowanie w node: 1,1 ms dla „e” (1119 trafień), <0,1 ms dla typowych zapytań; budowa indeksu 3,7 ms.
- Nie zmierzone: koszt malowania/kompozycji (panel przeglądarki był ukryty).

## Niezweryfikowane
- Moinen's Sound Filters nie było na lane 8 (lane 3 ma, ale jego skrypt odmawia startu z linkami do głównego Data).
  Ścieżka one-shotów (`engine.playOneShot` → `attachGlobal`) nie była zmieniana; nie sprawdzone na żywo.
- Dźwięk nie był słuchany (nagrywarka wycisza audio); granie potwierdzone stanem silnika (pętla aktywna, one-shot z
  postępem, „co 10 s” ustawione i zdjęte, głośność zapisana dla właściwego setu).
- Lane 8: w świecie invincible włączono moduł tabletop-audio-soundpads (był wyłączony).

## Nagranie
`dev/videos/search/search.webm` (VP9, 12 s: sety → wpisywanie „rain” → dźwięki → „Rain on Bamboo” (set Wuxia) gra →
stop → Esc → sety) i `search-strip.jpg` (klatka co 1 s).
