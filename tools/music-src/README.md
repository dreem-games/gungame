# Исходники фоновой музыки орды

- `horde_battle.mp3` — саундтрек битвы с ордой (`Steel_Against_Bone.mp3` из `tmp/zombie` владельца, длительность ~181.185 с).
- `horde_roar.mp3` — крик орды (`wave_roar.mp3` из `tmp/zombie` владельца, ~6.0 с, тишина по краям).

Сборка в `public/assets/music/` (оба стерео 44 100 Гц Vorbis `-q:a 6`, пик декодированного сигнала ≤ −0.5 dB):

```bash
node scripts/pack_music.mjs
```

- `horde_battle.ogg` — `afade=t=out:st=179.6:d=1.5,volume=0.8`, контроль длительности ±0.2 с от `HORDE_MUSIC_DURATION_MS / 1000` (181.2 с).
- `horde_roar.ogg` — обрезка тишины начала/конца `silenceremove`, `afade=t=out:st=4.5:d=1.2`, `volume=1.2` без лимитера.

Проверка без записи и без `ffmpeg`/`ffprobe`:

```bash
node scripts/pack_music.mjs --check
```

`--check` проверяет только байты файлов: заголовок `OggS`, поля Vorbis identification header (44 100 Гц и 2 канала), размеры, ровно 2 файла без `.wav` а `musicDirBytes` выводит в JSON только информационно (отдельного байтового потолка на папку `music/` нет — бюджет ограничивает только критический путь открытия игры).

Файлы этой папки **не** загружаются в `PreloadScene` — браузер подгружает их в фоне после старта `GameScene` (`src/core/hordeAudioPrefetch.ts`).
