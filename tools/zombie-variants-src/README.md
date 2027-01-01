# Исходники вариантов зомби, ноги и каски (`tools/zombie-variants-src`)

Здесь лежат **16 готовых PNG** (ровно тех размеров, что итоговые WebP — никаких сырых холстов 2048²/2688×1512 в git), `manifest.json` и этот `README.md`. Сырые исходники `tmp/zombie/zombie_b/` и `tmp/zombie/zombie_c/` нужны только ручному `prepare` и не нужны для `pack` и `--check`. Имена PNG — `<key>.png`, где `<key>` — ключ `load.image` и имя файла WebP в `public/assets/texture/`.

## Состав (16 ключей в порядке `PreloadScene` и `manifest.specs`)

1. **Вариант `b`** (4 живых слоя + 2 позы трупа):
    - `zombie-b-torso` `122×237` (crop `[204,412,643,1245]` пивот `(479.5,1023)`), `zombie-b-head` `120×97` (crop `[332,768,633,512]` пивот `(525,1021)`), `zombie-b-arm-u` `286×77` (`left_arm.png`, `-Y` → слот `armU`, crop `[366,378,1504,406]` пивот `(545,665)`), `zombie-b-arm-l` `295×78` (`right_arm.png`, `+Y` → слот `armL`, crop `[326,1256,1555,413]` пивот `(545,1425)`).
    - `zombie-b-corpse-1` и `zombie-b-corpse-2` `512×288`, `origin = (0.5, 0.5)`, голова по `+X` (ступни по `-X`), `bodyWidthPx` = **471** и **494** (замерено по финальным PNG и WebP с порогом α > 128), `corpseScale = 202.5 / bodyWidthPx`.
    - Источник трупов — лист `Gemini_Generated_Image_bd273f2a14a8fdb3.png` (`2688×1512`), две позы разделены по `x = 1344`.
2. **Вариант `c`** (торс + 3 головы с общим кропом + 2 руки + 2 позы трупа):
    - `zombie-c-torso` `116×237` (crop `[204,418,611,1245]` пивот `(479.5,1023)`).
    - Три головы — **одинаковый crop/origin/размер** (`crop` `[330,770,664,496]`, `126×94`, `origin` одинаковый бит-в-бит):
        - `zombie-c-head-a` — босая голова из `head_a.png`;
        - `zombie-c-head-b` — окровавленное лицо той же головы из `head_b.png`;
        - `zombie-c-head-h` — голова в каске: `head_helmet.png` сначала выровнен на холст `2048×2048` командой `convert ... -crop 1517x1137+271+464 +repage -filter Lanczos -resize 576x432! -background none -gravity NorthWest -extent 2048x2048-344-806`, затем кропится общим `c`-кропом. На живом используется целиком.
    - `zombie-c-arm-u` `314×91` — из `Gemini_Generated_Image_9aa54284b4affc5d (2).png` (`-Y` → `armU`, crop `[215,378,1655,479]` пивот `(545,665)`), `zombie-c-arm-l` `315×89` — из `arm_r.png` (`+Y` → `armL`, crop `[225,1214,1656,468]` пивот `(545,1425)`).
    - `zombie-c-corpse-1` и `zombie-c-corpse-2` `512×288`, `origin = (0.5, 0.5)`, голова `+X` и **босая** (средний G зоны головы 66/63 против ~101 у латунной каски — проверяется программно при сборке, двух шлемов на трупе нет), на лице есть красные пятна крови. `bodyWidthPx` = **494** и **415**, `corpseScale = 202.5 / bodyWidthPx`.
    - Источник трупов — `dead.png` (`2688×1512`), раздел по `x = 1344`. В `sourceCrop` манифеста для трупов записан кроп с запасом 8 px в координатах **исходной страницы 2688×1512** (поэтому `left = x − 8` глобальный, а локально на половине листа вычитается `offset`).
    - Рецепт трупов: кроп `W=X−x+17, H=Y−y+17` с запасом 8 → `-background none -rotate angle -trim +repage -rotate 180 -trim +repage` (`angle` = PCA угол, округлённый до сотых: `−1.33`, `−4.47`, `−7.39`, `−1.28` — при prepare проверяется, что вычисленный угол совпадает!) → `-filter Lanczos -resize rw×rh! -background none -gravity center -extent 512x288`. На итоговой маске остаточный угол главной оси `< 0.1°`, поля ≥ 8 px, голова на `+X`.
3. **Общие кадры**:
    - `zombie-leg` `128×40`: процедурная нога (4×4 суперсемплинг), `origin = (0.125, 0.5)` = `(16/128, 20/40)` точно, бедро `(16,20)` (`alpha=255`), `footLength = 66` → центр стопы пиксель `(82,20)` (`alpha=255`), носок до `x≈100`. В Phaser позиция `Image` = мировое бедро, `rotation = legHeading + angle`, равномерный `scale` из походки.
    - `zombie-helmet` `77×70`: процедурный силуэт эллипса купола (центр `(560,1022)` и полуоси `195×175` на выровненном холсте — покрытие альфой `α≥128` внутри эллипса = **100%**), раскрашенный чистой латунной палитрой с кантом и заклёпками (`R > G > B` на каждом пикселе — **ни одного скопированного пикселя лица или глаз**). `origin = (0.5, 0.5)`, `groundScale = 0.5` → наземный размер `38.5×35` мир. px, полётное время `480` мс, подскок до `760` мс (см. модель этапа C).

Живые слои: `displayWidth = cropW × 0.095`, `displayHeight = cropH × 0.095` мир. px (текстурный масштаб кропа `round(crop × 0.19)`), `originX = (pivotX − cropX) / cropW`, `originY = (pivotY − cropY) / cropH` — без округления (`===` между `SPECS`, `manifest.json` и TS-спеками этапа C). Поскольку пивоты канонические (те же, что у варианта `a`), `localX`/`localY` живых слоёв равны `ZOMBIE_PART_LAYOUT` из `src/view/zombieAnim.ts`.

## Выбор поз трупа и индекса позы головы (для этапа C)

- Варианты жизни: `['a', 'b', 'cBare', 'cHelmet']`, индекс `mod(n − 1 + seq, 4)` (`n` — номер из `zombie-N`).
- Цикл `cycle = floor((n − 1 + seq) / 4)`, индекс позы `idx = ((cycle % 2) + 2) % 2` — неотрицательный `mod 2`: поза меняется каждые +4 жизни слота, и обе позы (`-corpse-1` и `-corpse-2`) доступны всем вариантам с трупами.
- У `cBare` голова `zombie-c-head-a` / `zombie-c-head-b` выбирается по `mod(floor(cycle / 2), 2)`, у `cHelmet` — всегда `zombie-c-head-h`. Отдельный летящий спрайт `zombie-helmet` выпускается только при смерти `cHelmet` (у `cBare` и `c` трупа шлема на голове нет).

## Воспроизводимая сборка

Версии инструментов при проверке весов манифеста:

- ImageMagick `convert`: `6.9.12-98 Q16`
- `cwebp`: `1.5.0` (`libsharpyuv: 0.4.1`)

Команды из корня репозитория:

```bash
node scripts/prepare_zombie_variants_sources.mjs   # ручной шаг: пишет только 16 PNG
node scripts/pack_zombie_variants_textures.mjs     # cwebp всех 16 в public/assets/texture/ + запись manifest.json
node scripts/pack_zombie_variants_textures.mjs --check  # pure JS проверка диска и манифеста, без записи и convert/cwebp
```

Профиль `cwebp` для всех 16 файлов: `-q 90 -m 6 -sharp_yuv -alpha_q 100 -exact`. Прежние `pack_zombie_textures.mjs` и `pack_zombie_boss_textures.mjs` не меняются и не конфликтуют с новыми ключами (никакие новые ключи не начинаются с `zombie-boss-` и не совпадают с прежними 6).
