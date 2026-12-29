# Исходники новых звуков (`tools/sfx-src`)

В каталоге лежит **11 WAV** (`48 кГц`, `mono`, `pcm_s16le`).

Пять WAV-файлов предоставлены владельцем из каталога `tmp/audio/` (48 кГц, mono, `pcm_s16le`) и скопированы сюда с понятными именами:

- `flesh_hit.wav` ← `tmp/audio/dirt.wav` — плотный удар по персонажу/зомби (попадание по плоти).
- `metal_hit.wav` ← `tmp/audio/metal.wav` — звон металла (попадание по роботу/боссу, бочкам, танкам и станку `weaponBench`).
- `wood_hit.wav` ← `tmp/audio/wood.wav` — сухой деревянный стук (попадание по ящикам и деревянным стенам).
- `zombie_scream.wav` ← `tmp/audio/zombie.wav` — живой крик зомби (аггро и смерть; срез замаха для рыка).
- `concrete_hit.wav` ← `tmp/audio/brick.wav` — удар по бетону/кирпичу при остановке пули (`border`; бункеры `bunker` звучат металлом `impact_metal`).

Шесть WAV зомби-босса взяты из `tmp/zombie_boss/` владельца (48 кГц, mono, `pcm_s16le`):

- `boss_step.wav` ← `tmp/zombie_boss/Landing.wav` (исходник stereo → mono `pan=mono|c0=0.5*c0+0.5*c1` на этапе кодирования) — тяжёлое приземление/отталкивание гидравлической лапы: звук шага при беге и отталкивания при старте рывка/броска. Срез `atrim=start=0.046:end=0.152`, `afade` 2 мс / 34 мс, `volume=1.8dB` (~106 мс, пик −1.9 dB на 10–20 мс).
- `boss_dodge.wav` ← `tmp/zombie_boss/Dodge.wav` (48 кГц mono) — боковой рывок/уклонение зомби-босса (`boss_dodge`). Срез `atrim=start=0.305:end=0.56`, `atempo=1.3`, `afade` 4 мс / 65 мс, `volume=7dB` + `alimiter=limit=0.88:level=false` (~204 мс, пик −1.6 dB, слышен с первых 10 мс).
- `boss_roar.wav` ← `tmp/zombie_boss/Roar.wav` (48 кГц mono, 3.5 с, скопирован байт в байт без изменений; исходный пик −6.2 dB) — рёв зомби-босса. На этапе кодирования берётся срез `atrim=start=0.035:end=2.96` (без долгой паузы в начале — мгновенная атака рыка), `afade` 6 мс на входе и 305 мс на выходе (`st=2.62`), `volume=3.5dB`, `alimiter=limit=0.88:level=false`, `aresample=44100` (~2.925 с, пик около −2.9 dB).

### Бесшовные петли сердца зомби-босса (`boss_heart_*`)

Три исходника из `tmp/zombie_boss/engine/` нарезаются с нулевого отсчёта (`s0 = 0`) в **бесшовные петли с equal-power кроссфейдом** длиной `X = 2880` отсчётов (**60 мс** при `48 000` Гц):

- `boss_heart_ok.wav` ← `tmp/zombie_boss/engine/HeartOk.wav` — сердце фазы 1 (`ok`, нормальный ритм): `M = 193540` → длина петли `outLen = M − X = 190660` отсчётов (`3.972083` с), пик ≈ −1.06 dB.
- `boss_heart_high.wav` ← `tmp/zombie_boss/engine/HeartHiegh.wav` (имя исходника владельца именно `HeartHiegh.wav`) — учащённое сердце фаз 2–3 (`high`, racing heart): `M = 192216` → `outLen = 189336` отсчётов (`3.9445` с), пик ≈ −1.78 dB.
- `boss_heart_fire.wav` ← `tmp/zombie_boss/engine/HeartFire.wav` — горящее сердце фазы 4 (`fire`, burning heart): `M = 385680` → `outLen = 382800` отсчётов (`7.975` с), пик ≈ −0.85 dB.

Точная формула построения `out` длины `outLen = M − X` из целочисленных отсчётов `src` исходника (для побайтово воспроизводимого файла):

```text
для u ∈ [0, X):
    t = u / X
    out[u] = clamp(round(cos(0.5 * π * t) * src[M - X + u] + sin(0.5 * π * t) * src[u]), -32768, 32767)
для u ∈ [X, outLen):
    out[u] = src[u]
```

Запись — стандартный 44-байтовый заголовок RIFF/WAVE (`fmt ` PCM = 1, `channels` = 1, `sampleRate` = 48 000, `byteRate` = 96 000, `blockAlign` = 2, `bitsPerSample` = 16, чанк `data` размером `outLen * 2`). Стык цикла `out[outLen - 1] → out[0]` — это идут подряд исходные отсчёты `src[M - X - 1] → src[M - X]`, поэтому никакого щелчка или провала на стыке нет.

## Пересборка `.ogg`

Из корня репозитория (Node 26 и `ffmpeg` с `libvorbis`):

```bash
node scripts/pack_sfx.mjs
```

Скрипт режет тишину, добавляет короткие `afade` против щелчков и резкого обрыва, сжимает срез рыка замаха до `ZOMBIE_WINDUP_MS` через `atempo` (240 мс с затуханием последних 80 мс), поднимает тихую среднюю часть бетона upward-компрессором с лимитером пика, применяет проверенные фильтры `boss_step`/`boss_dodge`/`boss_roar` и кодирует в `public/assets/sound/` **12 файлов** (`zombie_growl.ogg`, `zombie_scream.ogg`, `impact_flesh.ogg`, `impact_metal.ogg`, `impact_wood.ogg`, `impact_concrete.ogg`, `boss_step.ogg`, `boss_dodge.ogg`, `boss_roar.ogg`, `boss_heart_ok.ogg`, `boss_heart_high.ogg`, `boss_heart_fire.ogg`) в **44 100 Гц mono** `libvorbis` **`-q:a 6`** (высокое качество по требованию владельца — полный частотный диапазон без ужатия в 16 кбит/с).

Для трёх петель сердца (`boss_heart_ok`, `boss_heart_high`, `boss_heart_fire`) при кодировании **намеренно не применяются `afade`** (`volume=1.0` / `volume=-0.5dB` + `aresample=44100`): плавные края на файле-петле давали бы слышимую дыру при каждом повторе цикла, а бесшовный 60 мс equal-power кроссфейд уже запечён в самих исходных WAV. Потолок размера каждого `.ogg` в `packSfx`/`checkPackedSfx` — `spec.maxBytes ?? MAX_OGG_BYTES` (`MAX_OGG_BYTES` = 40 000 Б по умолчанию для старых ключей; у новых `boss_roar` = 90 000, `boss_heart_ok`/`boss_heart_high` = 150 000, `boss_heart_fire` = 240 000 Б).

После сборки скрипт проверяет декодированный пик каждого `.ogg` (`volumedetect` ≤ −0.5 dB), удаляет старые синтезированные `zombie_bite.ogg` и `zombie_hurt.ogg`, а суммарный размер каталога `soundDirBytes` выводится только информационно (отдельного потолка папки `sound/` нет; ограничен только общий критический путь предзагрузки `criticalPreloadBytes` в `scripts/check_budgets.mjs`). Вместе с 11 базовыми звуками из `reencode_assets.sh` в `public/assets/sound/` ровно **23** `.ogg`.

Проверка без записи файлов и без вызова `ffmpeg` (работает только чтением уже собранных файлов):

```bash
node scripts/pack_sfx.mjs --check
```

`--check` дополнительно читает Vorbis identification header прямо из байтов (без `ffmpeg`) и проверяет у всех 12 собираемых скриптом файлов `sampleRate = 44100` и `channels = 1` (и `OggS`/разумный размер с учётом `spec.maxBytes`), а также общее число ровно **23** `.ogg` в `public/assets/sound/`.

Эти 12 звуков не перекодируются `scripts/reencode_assets.sh` — тот скрипт обновляет только 11 базовых звуков из `origin/web`.
