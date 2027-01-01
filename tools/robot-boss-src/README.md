# Исходники слоёв робот-босса (`tools/robot-boss-src`)

Здесь лежат **8 готовых PNG** (уже обрезанных и уменьшенных до размеров итоговых WebP, без сырых 2048×2048 холстов в git), `manifest.json` и этот `README.md`. `tmp/robot_boss` нужен только ручному скрипту подготовки исходников и **не нужен** для `pack_*` и `--check`.

## Состав и рецепт

Все слои исходного холста `2048×2048` из `tmp/robot_boss/` имеют общий центр корпуса (body origin) `(613.5, 1020.5)`. Масштаб упаковки `sourceScale = 0.18`: итоговый WebP имеет **1 WebP px = 1 мировой px** (в Phaser `scale = 1` у частей корпуса/головы/рук).

| PNG             | Источник в `tmp/robot_boss/`                        | `sourceCrop` `[x,y,w,h]` на холсте | Пивот на холсте   | WebP `W×H` | `originX, originY`    | `originX, originY` (формула)    | Примечание                                                      |
| --------------- | --------------------------------------------------- | ---------------------------------- | ----------------- | ---------- | --------------------- | ------------------------------- | --------------------------------------------------------------- |
| `torso-ok.png`  | `body_ok.png`                                       | `[72,552,882,944]`                 | `(613.5, 1020.5)` | `159×170`  | `0.613946, 0.496292`  | `(613.5−x)/882, (1020.5−y)/944` | здоровый корпус                                                 |
| `torso-dmg.png` | `body_damaged.png`                                  | тот же                             | тот же            | `159×170`  | тот же                | тот же                          | повреждённый корпус (`hp ≤ 60`)                                 |
| `head.png`      | `head.png`                                          | `[285,740,568,568]`                | `(569, 1024.5)`   | `102×102`  | `0.5, 0.50088`        | точные дроби                    | `pivotLocal = (-8.01, 0.72)` мир. px от центра корпуса          |
| `arm-l-ok.png`  | `l_arm_or.png` (так названа `ok` рука в исходниках) | `[366,354,1544,390]`               | `(536, 562.5)`    | `278×70`   | `0.110104, 0.534615`  | точные дроби                    | левая рука (`-Y`), плечо `(-13.95, -82.44)`                     |
| `arm-l-dmg.png` | `l_arm_damaged.png`                                 | тот же общий crop                  | тот же            | `278×70`   | тот же                | тот же                          | переключение `setTexture` без сдвига ствола                     |
| `arm-r-ok.png`  | `r_arm_ok.png`                                      | `[367,1274,1544,421]`              | `(536, 1478.5)`   | `278×76`   | `0.109456, 0.485748`  | точные дроби                    | правая рука (`+Y`), плечо `(-13.95, +82.44)`                    |
| `arm-r-dmg.png` | `r_arm_damaged.png`                                 | тот же общий crop                  | тот же            | `278×76`   | тот же                | тот же                          | общий crop/origin с `arm-r-ok`                                  |
| `leg.png`       | процедурный SDF                                     | рисуется сразу `128×72`            | бедро `(16, 36)`  | `128×72`   | `0.125, 0.5` (точные) | `16/128, 36/72`                 | `footLength = 88` (центр стопы `(104, 36)`), общий для двух ног |

В `manifest.json` и `ROBOT_BOSS_TEXTURE_SPECS` (`scripts/pack_robot_boss_textures.mjs`) `originX`/`originY` записаны без округления как `(pivot − cropStart) / cropSize` (`JSON.stringify` double), поэтому TS и JSON совпадают побитово (`===`). Там же хранятся `pivotLocal` (смещение плеч/головы от центра корпуса в мировых px), `RB_EYE_LOCAL` = `{ x: 30.34, y: 0.89 }` (центр оптики относительно пивота головы) и `RB_BACKPACK` (`fireGlowLocal`, `arcLocal`, 3 `flameLocals` и 2 `smokeNozzlesLocal` на спине корпуса, локальные мировые px от центра корпуса).

Слои ног в Phaser: позиция `Image` = мировое бедро `hipWorld`, поворот `legHeading + leg.angle`, равномерный `scale` (глубина `DEPTHS.heroLegs` = 1.8, `.name` = `bossLegL`/`bossLegR`).

## Воспроизводимая сборка

Версии инструментов, на которых проверены веса файлов в манифесте:

- ImageMagick `convert`: `6.9.12-98 Q16` (`Version: ImageMagick 6.9.12-98 Q16 x86_64 18038`)
- `cwebp`: `1.5.0` (`libsharpyuv: 0.4.1`)

Команды из корня репозитория:

```bash
# 1. Ручная подготовка 8 PNG из tmp/robot_boss (convert с -crop ... -filter Lanczos -resize WxH! PNG32:... и SDF leg.png):
node scripts/prepare_robot_boss_sources.mjs
# 2. Упаковка WebP в public/assets/texture/ и запись manifest.json:
node scripts/pack_robot_boss_textures.mjs
# 3. Проверка без записи и без внешних программ (pure JS, работает и при PATH=""):
node scripts/pack_robot_boss_textures.mjs --check
```

`pack_robot_boss_textures.mjs` кодирует все 8 PNG профилем `cwebp -q 90 -m 6 -sharp_yuv -alpha_q 100 -exact` во временный каталог, проверяет размеры, альфу, поля и веса (`bytes`), и только после этого пишет WebP в `public/assets/texture/` и `manifest.json`.
