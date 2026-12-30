# Исходники новых звуков (`tools/sfx-src`)

В каталоге лежит **13 WAV** (`48 кГц`, `mono`, `pcm_s16le`).

Два WAV робот-босса взяты из `tmp/robot_boss/` владельца и скопированы побайтово (`cp`):

- `robot_step.wav` ← `tmp/robot_boss/RobotStep.wav` (249 678 Б) — шаг робота. На этапе кодирования берётся срез `atrim=start=0.512:end=0.802` (0.29 с, 44 100 Гц mono), `afade` 2 мс на входе и 140 мс на выходе (`st=0.15`), `volume=1dB`, `alimiter=limit=0.8:level=false` (~7 594 Б, пик −2.5 dB, удар на +20..+60 мс, RMS +240 мс −30.5 dB).
- `robot_turn.wav` ← `tmp/robot_boss/android-turn.wav` (288 044 Б) — стационарный сервопривод поворота (петля `robot_turn`, управляемая клиентом по модулю угловой скорости торса). Бесшовный цикл 1.5 с через `-af` с метками: окно `0.1..1.5` с, склейка хвоста `1.5..1.6` с с началом `0..0.1` с через `acrossfade=d=0.1:c1=qsin:c2=qsin` (ровно 66 150 отсчётов = 1.500 с при 44 100 Гц, ~12 316 Б, пик −9.7 dBFS, без `volume` усиления и без `afade` на краях).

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

Скрипт режет тишину, добавляет короткие `afade` против щелчков и резкого обрыва, сжимает срез рыка замаха до `ZOMBIE_WINDUP_MS` через `atempo` (240 мс с затуханием последних 80 мс), поднимает тихую среднюю часть бетона upward-компрессором с лимитером пика, применяет проверенные фильтры `boss_step`/`boss_dodge`/`boss_roar`/`robot_step`/`robot_turn` и кодирует в `public/assets/sfx/` **14 файлов** из `SFX_SPECS` (13 WAV: `zombie_growl`, `zombie_scream` из одного WAV, 4 `impact_*`, 6 `boss_*` и 2 `robot_*`) в **44 100 Гц mono** `libvorbis` **`-q:a 6`** (высокое качество по требованию владельца — полный частотный диапазон без ужатия в 16 кбит/с). Функция `packSfx(rootDir, keys?)` поддерживает выборочную сборку по списку ключей `keys` (по умолчанию собирает все 14), но всегда проверяет итоговый набор всех 25 `.ogg` (`checkPackedSfx`).

Для трёх петель сердца (`boss_heart_ok`, `boss_heart_high`, `boss_heart_fire`) при кодировании **намеренно не применяются `afade`** (`volume=1.0` / `volume=-0.5dB` + `aresample=44100`): плавные края на файле-петле давали бы слышимую дыру при каждом повторе цикла, а бесшовный 60 мс equal-power кроссфейд уже запечён в самих исходных WAV. Потолок размера каждого `.ogg` в `packSfx`/`checkPackedSfx` — `spec.maxBytes ?? MAX_OGG_BYTES` (`MAX_OGG_BYTES` = 40 000 Б по умолчанию для старых ключей; у новых `boss_roar` = 90 000, `boss_heart_ok`/`boss_heart_high` = 150 000, `boss_heart_fire` = 240 000 Б).

После сборки скрипт проверяет декодированный пик каждого собранного `.ogg` (`volumedetect` ≤ −0.5 dB), удаляет старые синтезированные `zombie_bite.ogg` и `zombie_hurt.ogg` из `sfx/`. Размеры `soundDirBytes` и `sfxDirBytes` выводятся `scripts/check_budgets.mjs` только информационно (отдельных потолков папок нет; ограничен только общий критический путь предзагрузки `criticalPreloadBytes`, куда входят `texture/`, `ui/`, `font/` и `sound/` с тремя выстрелами).

**Раскладка аудио в `public/assets/`** (25 `.ogg` суммарно, музыка — отдельно в `public/assets/music/`):

- `public/assets/sound/` — ровно **3 критических выстрела** (`rifle_shot_sound.ogg`, `smg_shot_sound.ogg`, `shotgun_shot_sound.ogg`, суммарно 44 670 Б), загружаются блокирующим `PreloadScene` и остаются в критическом бюджете.
- `public/assets/sfx/` — ровно **22 фоновых SFX** `.ogg` (для 14 из `SFX_SPECS` формат 44 100 Гц mono, для 8 базовых сохранены исходные параметры Vorbis): 8 базовых некритических из `reencode_assets.sh` (`reload`, `empty_gun_shot`, `barrel_explosion`, `death`, `damage_1`, `damage_2`, `dash_1`, `dash_2`) + 14 файлов из `SFX_SPECS`. Подгружаются фоном после старта `GameScene` (`createSfxAudioPrefetch` для WebAudio, общая очередь `this.load.audio` для HTML5 Audio). Все `.ogg` кроме 3 выстрелов в `sound/` лежат в `public/assets/sfx/`.

Проверка без записи файлов и без вызова `ffmpeg` (работает только чтением уже собранных файлов, в том числе при `PATH=""`):

```bash
node scripts/pack_sfx.mjs --check
```

`--check` проверяет точные наборы **3 `.ogg`** в `public/assets/sound/` и **22 `.ogg`** в `public/assets/sfx/` (и отсутствие `.wav` и удалённых `zombie_bite`/`zombie_hurt` в обеих папках), читает Vorbis identification header прямо из байтов и проверяет у всех 14 файлов из `SFX_SPECS` `sampleRate = 44100` и `channels = 1` (и `OggS`/разумный размер с учётом `spec.maxBytes`, по умолчанию `MAX_OGG_BYTES` = 40 000 Б; у `boss_roar` = 90 000, `boss_heart_ok`/`boss_heart_high` = 150 000, `boss_heart_fire` = 240 000 Б), а для 3 выстрелов и 8 базовых файлов `sfx/` — `OggS`, разумный размер и допустимые параметры Vorbis (стерео `barrel_explosion` и `22 050 Гц` `empty_gun_shot` допустимы — эти 20 файлов перенесены `git mv` без перекодирования).

14 звуков из `SFX_SPECS` не перекодируются `scripts/reencode_assets.sh` — тот скрипт обновляет только 11 базовых звуков из `origin/web` (3 в `public/assets/sound/` и 8 в `public/assets/sfx/`).
