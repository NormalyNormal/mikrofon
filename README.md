# MikroFon

Softphone SIP na macOS, Windows i Linux, wzorowany na MicroSIP.

## Instalacja

Paczki są na stronie [Releases](../../releases/latest).

| System | Plik |
|---|---|
| macOS (Apple Silicon) | `MikroFon-WERSJA-mac-arm64.zip` |
| macOS (Intel) | `MikroFon-WERSJA-mac-x64.zip` |
| Windows 64-bit | `MikroFon-WERSJA-win-x64.exe` |
| Ubuntu, Debian | `MikroFon-WERSJA-linux-amd64.deb` |
| inne dystrybucje | `MikroFon-WERSJA-linux-x86_64.AppImage` |

Na Macu przenieś aplikację do folderu Aplikacje, bo inaczej aktualizacje się nie zainstalują.

Paczki nie mają płatnych certyfikatów Apple i Microsoft. Na obcych komputerach system pokaże ostrzeżenie o nieznanym wydawcy, a macOS po każdej aktualizacji może ponownie zapytać o mikrofon i dostęp do pęku kluczy.

## Aktualizacje OTA

Aplikacja sprawdza `update.json` po starcie i co 4 godziny, pobiera nową wersję i instaluje ją po kliknięciu „Uruchom ponownie” albo przy zamknięciu. Paczka `.deb` pyta przy tym o hasło administratora.

1. Podnieś `version` w `package.json` i uruchom `npm run dist`.
2. Utwórz na GitHubie wydanie `vWERSJA` i dołącz `dist/update.json` oraz wszystkie paczki z `dist/`.

`keys/update-private.pem` podpisuje aktualizacje. Zrób kopię i nikomu go nie dawaj: bez niego nie wydasz aktualizacji, a kto go ma, może podstawić własną. Git go pomija.

## Praca z kodem

Potrzebny jest Node.js 22.12 lub nowszy.

    npm install
    npm start
    npm test           # silnik i aktualizacje, bez okien
    npm run test:app   # otwiera aplikację i przejmuje ekran

Kod: `src/main/sip` (SIP), `src/main/media` (RTP, SRTP, kodeki), `src/renderer` (interfejs), `src/main/updater.js` (OTA).
