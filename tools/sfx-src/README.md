# Исходники новых звуков (`tools/sfx-src`)

Пять WAV-файлов предоставлены владельцем из каталога `tmp/audio/` (48 кГц, mono, `pcm_s16le`) и скопированы сюда с понятными именами:

- `flesh_hit.wav` ← `tmp/audio/dirt.wav` — плотный удар по персонажу/зомби (попадание по плоти).
- `metal_hit.wav` ← `tmp/audio/metal.wav` — звон металла (попадание по роботу/боссу, бочкам, танкам и станку `weaponBench`).
- `wood_hit.wav` ← `tmp/audio/wood.wav` — сухой деревянный стук (попадание по ящикам и деревянным стенам).
- `zombie_scream.wav` ← `tmp/audio/zombie.wav` — живой крик зомби (аггро и смерть; срез замаха для рыка).
- `concrete_hit.wav` ← `tmp/audio/brick.wav` — удар по бетону/кирпичу при остановке пули (`border`; бункеры `bunker` звучат металлом `impact_metal`).

## Пересборка `.ogg`

Из корня репозитория (Node 26 и `ffmpeg` с `libvorbis`):

```bash
node scripts/pack_sfx.mjs
```

Скрипт режет тишину, добавляет короткие `afade` против щелчков и резкого обрыва, сжимает срез рыка замаха до `ZOMBIE_WINDUP_MS` через `atempo` (240 мс с затуханием последних 80 мс), поднимает тихую среднюю часть бетона upward-компрессором с лимитером пика и кодирует в `public/assets/sound/` 6 файлов (`zombie_growl.ogg`, `zombie_scream.ogg`, `impact_flesh.ogg`, `impact_metal.ogg`, `impact_wood.ogg`, `impact_concrete.ogg`) в **44 100 Гц mono** `libvorbis` **`-q:a 6`** (высокое качество по требованию владельца — полный частотный диапазон без ужатия в 16 кбит/с). После сборки скрипт проверяет декодированный пик каждого `.ogg` (`volumedetect` ≤ −0.5 dB), удаляет старые синтезированные `zombie_bite.ogg` и `zombie_hurt.ogg` а суммарный размер каталога `soundDirBytes` выводит только информационно (отдельного потолка папки `sound/` нет; ограничен только общий критический путь предзагрузки `criticalPreloadBytes` в `scripts/check_budgets.mjs`).

Проверка без записи файлов и без вызова `ffmpeg` (работает только чтением уже собранных файлов):

```bash
node scripts/pack_sfx.mjs --check
```

`--check` дополнительно читает Vorbis identification header прямо из байтов (без `ffmpeg`) и проверяет у всех 6 новых файлов `sampleRate = 44100` и `channels = 1`.

Эти 6 звуков не перекодируются `scripts/reencode_assets.sh` — тот скрипт обновляет только 11 базовых звуков из `origin/web`.
