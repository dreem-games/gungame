# Исходники слоёв кибер-зомби босса (`tools/zombie-boss-src`)

5 готовых RGBA PNG (точных размеров итоговых WebP, альфа в каждом) и `manifest.json` с метаданными размещения/масштаба и параметрами походки. Скрипт сборки `scripts/pack_zombie_boss_textures.mjs` упаковывает **только** эти 5 PNG через `cwebp` и **не** обращается к `tmp/zombie_boss` (каталог `tmp/` есть только локально у владельца, в git/CI его нет).

## Исходные арт-файлы и кропы

Исходники владельца — четыре PNG 2048×2048 из локального каталога `tmp/zombie_boss/`:

- торс: `Gemini_Generated_Image_7cc5fe6128c5399e.png`
- голова: `Gemini_Generated_Image_08413ee8f93ae8f5 (1).png`
- рука для стороны `−Y` (верхняя в локальных координатах босса): `Gemini_Generated_Image_08413ee8f93ae8f5 (2).png`
- рука для стороны `+Y` (нижняя): `Gemini_Generated_Image_08413ee8f93ae8f5 (3).png`

**Важно про исходную альфу:** все 4 PNG уже имеют чистый альфа-канал (`alpha = 0` на 77–95% пикселей). Тёплый серый RGB `(140,136,131)` хранится только под полностью прозрачными пикселями `alpha = 0` — это не видимый фон. Поэтому **никакой** заливки серого в альфу, floodfill, `-transparent`, `-alpha off` или глобального порога по альфе (`-threshold`) не применялось — при альфа-пороге теряется мягкий красный ореол свечения глаза.

Получение 4 слоёв из 2048-исходников (все `W` и `H` кратны 5, поэтому `W*0.2` и `H*0.2` — точные целые):

```bash
convert -strip SRC.png -crop WxH+X+Y +repage -filter Lanczos -resize (W*0.2)x(H*0.2)! OUT.png
```

| Файл PNG (`tools/zombie-boss-src/`) | Исходник                                       | Кроп `WxH+X+Y`      | Размер WebP (и PNG) | Ключ слоя в `manifest.layers` | Имя WebP в `public/assets/texture/` | Ключ загрузки на клиенте |
| ----------------------------------- | ---------------------------------------------- | ------------------- | ------------------- | ----------------------------- | ----------------------------------- | ------------------------ |
| `torso.png`                         | `...7cc5fe...png`                              | `915x1585+95+235`   | `183x317`           | `torso`                       | `zombie-boss-torso.webp`            | `zombie-boss-torso`      |
| `head.png`                          | `...(1).png`                                   | `725x490+255+775`   | `145x98`            | `head`                        | `zombie-boss-head.webp`             | `zombie-boss-head`       |
| `arm-u.png`                         | `...(2).png`                                   | `1700x605+190+200`  | `340x121`           | `armUpper`                    | `zombie-boss-arm-u.webp`            | `zombie-boss-arm-u`      |
| `arm-l.png`                         | `...(3).png`                                   | `1705x580+190+1245` | `341x116`           | `armLower`                    | `zombie-boss-arm-l.webp`            | `zombie-boss-arm-l`      |
| `leg.png`                           | сконструирован из текстур торса/рук (см. ниже) | —                   | `192x68`            | `leg`                         | `zombie-boss-leg.webp`              | `zombie-boss-leg`        |

Итого **ровно 5 WebP** (`textureCount = fileCount = 5`). Все WebP собираются командой `cwebp -q 90 -m 6 -sharp_yuv -alpha_q 100 -exact` (альфа lossless). Суммарный вес 5 WebP ≈ **73 КБ** (`72 870` Б) — с большим запасом ниже лимитов критического пути.

## Масштаб, ориентация, origin и pivots

- Все слои обращены лицевой стороной в **`+X`** (вперёд босса = `+X`, вниз по экрану = `+Y`; положительный `rotation` в Phaser поворачивает `+X` в сторону `+Y`, т.е. по часовой стрелке на экране). Никакого `setTint` не нужно — цвет запечён в пикселях.
- Единый масштаб исходников в мировые единицы: `k = 0.2` (1 исходный px → `0.2` мировых px). Каждый WebP уменьшен ровно в 5 раз от кропа, поэтому **`scale: 1` у всех 5 слоёв** (`displayWidth = width`, `displayHeight = height`, `setScale(1)` в Phaser, если не указан иной `scaleFactor` у лап в свинге).
- Точка отсчёта босса (boss local `(0,0)`): `A_src = (585, 1024)` в координатах исходного торса. Любая точка исходного торса `(sx, sy)` переводится в boss-local так: `localX = (sx - 585)*0.2`, `localY = (sy - 1024)*0.2`.
- `originX`, `originY` — UV origin Phaser (`setOrigin(originX, originY)`), округлены до 6 знаков. Для `torso` это точка `A_src`: `(585-95)/915 = 490/915 ≈ 0.535519` и `(1024-235)/1585 = 789/1585 ≈ 0.497792` (`pivotX: 0, pivotY: 0`).
- Точное локальное положение текстурного кадра торса в boss local при `bodyAngle = 0` и позиции босса `(0,0)`: `torsoMinLocalX = -98`, `torsoMaxLocalX = 85`, `torsoMinLocalY = -157.8`, `torsoMaxLocalY = 159.2` (силуэт самого торса не прямоугольный — широкие плечи впереди `x ≈ 0..65`, суженная задняя часть с трубами позади). Для удобства также даны `torsoHalfLenX = 91.5`, `torsoHalfSpanY = 158.5`.
- Формула размещения любой части на клиенте (аналог Phaser `Image`):
    - pivot в мире = `bossPos + rotate((pivotX, pivotY), bodyAngle)` (у `torso` `pivot = (0,0)` — центр тела босса, у `head` `pivot = (60,0)` — шея, у рук `pivot` — плечевой шарнир, у лап `pivot` — позиция бедра `hip` из `gait`);
    - `sprite.setPosition(pivotWorld.x, pivotWorld.y)`;
    - `sprite.setOrigin(layer.originX, layer.originY)`;
    - `sprite.setRotation(bodyAngle + partAngleRad)`;
    - `sprite.setScale(layer.scale)` (для лап `layer.scale * liftScale`).
- Порядок слоёв снизу вверх: **левые/правые лапы (ниже торса, под `DEPTHS.heroAndProjectile`) → торс → голова → руки `armUpper` (`−Y`) и `armLower` (`+Y`)** (массив `gait.drawOrder = ['legLeft', 'legRight', 'torso', 'head', 'armUpper', 'armLower']`).

### Плечи, когти, глаз, сопла и двигатель

- **Руки:** `armUpper` (сторона `−Y`) `pivot = (-10, -95.8)`, `origin` на исходном плечевом суставе `(535,545)`; `armLower` (сторона `+Y`) `pivot = (-10.4, 95)`, `origin` на исходном суставе `(533,1499)`. Плечевые накладки рук накладываются на плечевые накладки торса.
    - В локальных координатах руки относительно её shoulder pivot при `partAngle = 0` даны `clawCenterFromPivot` (`clawX, clawY` — то же самое) и `clawTipFromPivot` (кончик когтей), а также `clawOffsetFromBoss = [pivotX + clawX, pivotY + clawY]` для `partAngle = 0`.
    - `tipAngleRad` — угол вектора shoulder pivot → кончик когтей в текстуре руки (`0.06325` у `armUpper`, `-0.05923` у `armLower`). Чтобы когти смотрели строго вперёд вдоль `+X` корпуса: `partAngle = -tipAngleRad` (именно так отрисован rest-превью); при `partAngle = swing` когти слегка сходятся внутрь естественным образом. Вращение руки происходит вокруг shoulder pivot.
- **Голова и глаз:** `head.pivot = (60, 0)` (шея; при этом задние шланги/воротник головы перекрывают передний край грудной клетки торса — голова не «висит» впереди, нос на boss-local `x ≈ +164`).
    - `headEyeLocal = { x: 99.1, y: -16.8 }` — смещение центра красного глаза **относительно pivot головы** (поворачивается вместе с головой: `eyeBossLocal = headPivot + rotate(headEyeLocal, headAngle)`). Контроль по собранному `zombie-boss-head.webp`: фактический центроид ярко-красных пикселей глаза лежит на `(99.34, -16.76)` относительно origin — расхождение `< 0.25` мирового px.
    - `eyeLocalFromBossAtRest` (и алиас `eyeLocal`) `= { x: 159.1, y: -16.8 }` — позиция глаза в boss local при `headAngle = 0`. Поле `layers.head.eyeLocal` дублирует `headEyeLocal` (смещение от pivot головы).
- **Двигатель и сопла (boss local, точки для спавна частиц):**
    - `engineLocal = { x: -1.86, y: -1.94 }` — центр тёмного жерла двигателя (исходник `(575.7, 1014.3)`; на WebP пиксель `(96,155)` тёмный `(32,21,20,255)` внутри порта).
    - `exhaustLeftLocal = { x: -94.4, y: -49 }` — верхний (`−Y`) патрубок глушителя, срез исходника `(113, 779)`.
    - `exhaustRightLocal = { x: -95.4, y: 49.6 }` — нижний (`+Y`) патрубок глушителя, срез исходника `(108, 1272)`.
    - Обе точки сопел лежат на срезах задних труб (`x ≈ -95`); дым должен спавниться в этих точках (повернутых на `bodyAngle` вокруг центра босса) и сноситься назад вдоль локального `−X` босса. Позиция сопел/глаза/двигателя при повороте корпуса на клиенте: `bossPos + rotate(localPoint, bodyAngle)` (для глаза — с учётом `headAngle`).

## Лапа (`leg.png` → `zombie-boss-leg.webp`)

В `hero` атласе нет кадров ног, поэтому гидравлическая бронированная лапа собрана программно (чистый JS, supersampling 3× с премультиплицированным даунсемплом до `192×68`):

- текстуры тёмного оружейного металла/брони берутся **только из интерьерных пикселей `alpha >= 250`** (соседи 3×3 тоже `alpha >= 250`, чтобы исключить просачивание фона с краёв) с двухпроходным сглаживанием 5×5 по валидным пикселям и последующим тёплым металлическим клампом цвета (макс. разброс каналов `≤ 30`, без зелёного/цианового/пурпурного сдвига) — итоговая лапа не содержит хроматических неоновых бликов/шума (в собранном WebP `alpha > 100` пикселей с зелёным/пурпурным/неоновым оттенком **0**, `max(R,G,B)-min(R,G,B) ≤ 31`);
- сверху нарисованы: сочленение шарнира бедра с болтами и гайкой, два гидроцилиндра с хромированными штоками, рёбристые шланги и слабый акцент бледно-серой омертвевшей плоти (перекликается с плотными обрубками рук торса и гидравликой рук), фасетчатая пластина бедра с бликами кромок и заклёпками, восьмиугольный шарнир колена с боковыми цапфами, голень с вентиляционными щелями, тёмная щиколотка и тяжёлая бронированная лапа с **3 тёмно-стальными когтями**, направленными в `+X`;
- вокруг всего силуэта — тёмная обводка ~1.6 px `rgba(15,16,18,0.92)` (альфа `235`), чтобы лапы читались на тёмной земле при выносе из-под корпуса; цвета запечены, `setTint` не нужен;
- силуэт симметричен относительно линии `бедро → центр лапы` (локальная ось `y = 34` в текстуре `192×68`), поэтому **одна текстура лапы используется для обеих лап без `flipY`** (`legShared: true`).
- `origin` лапы — центр бедренного шарнира: в пикселях текстуры `(26, 34)` → `originX = 26/192 = 0.135417`, `originY = 0.5`.
- `footLength = 138` — расстояние от hip pivot до центра лапы (`boot center`) вдоль локального `+X` при `scale = 1` и `rotation = 0` (центр лапы в текстуре на `x = 26 + 138 = 164`); `footTipLocal = [138, 0]`.
- `bootHalfW = 20`, `bootHalfH = 12` — полуразмеры модельного прямоугольника лапы/когтей вокруг `boot center` в мировых px (`footLengthTip = footLength + bootHalfW = 158` — расстояние от бедра до кончиков когтей, `legLengthWorld = 158`).

## Модель походки (`manifest.gait` и `manifest.gaitCheck`)

Зафиксированная визуально одобренная модель **Variant B** с **истинным нулевым 2D-скольжением в фазе опоры** (и продольного, и поперечного): у лапы фиксированный hip pivot `(hipX, side*hipAbsY)` в boss local, где **`hipX = -44`, `hipAbsY = 28`**, `side = -1` для левой/верхней (`−Y`) лапы и `side = +1` для правой/нижней (`+Y`) лапы. Во время опоры латеральное смещение `fy` относительно бедра **постоянно**, а сгиб/разгиб колена моделируется масштабированием спрайта вокруг hip pivot (`scaleFactor`).

Точная формула для параметров гаита `{ strideHalf, fxOffset, fyStance, splayBoost, liftScaleAmp }`:

- нормализация фазы `u = ((uRaw % 1) + 1) % 1` в `[0, 1)`; `phaseCycles += dGroundPx / stridePeriodPx`, `stridePeriodPx = 4*strideHalf`; при движении левая лапа (`side = -1`) использует `u`, правая (`side = +1`) — `(u + 0.5) % 1`; на месте `phaseCycles` замораживается;
- **опора (stance), `u < 0.5`:**
  `fx = fxOffset + strideHalf - 4*strideHalf*u` (линейно `fxOffset + strideHalf → fxOffset - strideHalf`),
  `fy = side*fyStance` (**постоянно** — ноль бокового движения стопы по земле), `liftPop = 1`;
- **перенос (swing), `u >= 0.5`, `w = (u - 0.5)/0.5`, `smooth = w²(3 - 2w)`, `s = Math.sin(Math.PI*w)`, `s2 = s*s` (`sin²(πw)`):**
  `fx = fxOffset - strideHalf + smooth*(2*strideHalf)` (непрерывно с опорой на обоих концах `w=0` и `w→1`),
  `fy = side*(fyStance + splayBoost*s2)`,
  `liftPop = 1 + liftScaleAmp*s2` (**`liftPop = 1 + liftScaleAmp*sin²(πw)`** — и `fy`, и `liftPop` используют множитель `sin²(πw)`, который равен `0` и имеет **нулевую производную** на `w = 0` и `w → 1` → полная C1-плавность отрыва/приземления из опоры; пик `s2 = 1` на `w = 0.5`);
- общее для обеих фаз:
  `reach = Math.hypot(fx, fy)`, `angleRad = Math.atan2(fy, fx)`,
  `scaleFactor = (reach / footLength) * liftPop`.
- отрисовка (важно: масштаб вокруг hip origin):
  `sprite.position = bossPos + rotate((hipX, side*hipAbsY), bodyAngle)`,
  `sprite.origin = (leg.originX, leg.originY)`, `sprite.rotation = bodyAngle + angleRad`,
  `sprite.scale = leg.scale * scaleFactor`. Рендеренный центр лапы в boss local = `(hipX, side*hipAbsY) + rotate((footLength*leg.scale*scaleFactor, 0), angleRad)` — в опоре (`leg.scale = 1`, `liftPop = 1`) это ровно `(hipX + fx, side*hipAbsY + side*fyStance)` с ошибкой `< 1e-12` px (измерено `3.18e-14` для walk и `5.12e-14` для run).
- **Истинный 2D non-slip:** в опоре `fy` константа, `fx` имеет наклон `-4*strideHalf` по `u`, а фаза идёт со скоростью `dGroundPx / stridePeriodPx` при `stridePeriodPx = 4*strideHalf` → `Δfx = -dGroundPx`, `Δfy = 0`. Мировое смещение поставленной лапы за кадр = `R(θ)*(D - D, 0)` = **`(0, 0)` в 2D**. Проверено численно на 500 последовательных кадрах 60 Гц (`dt = 1/60`, скорости `walk` = 350 px/s, `run` = 820 px/s, курсы `0` и `1.1` рад, обе лапы, пары соседних кадров внутри опоры `u < 0.5` с `u >= prevU`): максимум полного 2D смещения лапы — **walk `6.431e-13` px** (944 пары кадров), **run `1.438e-12` px** (928 пар кадров), на три порядка ниже порога `1e-9`. Поле `stanceNonSlipMax2DErrorPx` хранит измеренное значение, а `--check` заново прогоняет эту симуляцию чистым JS и требует `< 1e-9` и для сохранённого, и для пересчитанного значения.

Зафиксированные параметры Variant B (`walk` и `run`); `meanExposedFraction` — каноническая доля площади модельного бокса лапы (полуразмеры `bootHalfW*scaleFactor`, `bootHalfH*scaleFactor` вокруг фактического рендеренного центра лапы) вне непрозрачных пикселей торса (`alpha > 128`), усреднённая по обеим лапам за 200 фаз:

| Параметр                                                                              | `walk` (зафиксировано)                                                                           | `run` (зафиксировано)                                                                                                                                                     |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `strideHalf`                                                                          | `52` (∈ `[45, 60]`)                                                                              | `95` (∈ `[85, 110]`)                                                                                                                                                      |
| `fxOffset`                                                                            | `50`                                                                                             | `-25`                                                                                                                                                                     |
| `fyStance`                                                                            | `110`                                                                                            | `112`                                                                                                                                                                     |
| `splayBoost`                                                                          | `12`                                                                                             | `60`                                                                                                                                                                      |
| `liftScaleAmp`                                                                        | `0.03`                                                                                           | `0.09`                                                                                                                                                                    |
| `stridePeriodPx` (`= 4*strideHalf`)                                                   | **`208`**                                                                                        | **`380`** (`2*strideHalf = 190` px земли за шаг)                                                                                                                          |
| `meanExposedFraction` (boot-rect метрика)                                             | `0.51595` (∈ `(0.05, 0.6)`; вне прямоугольника торса всего `0.081` — лапы прячутся под корпусом) | `0.86968` (> 0.5)                                                                                                                                                         |
| `maxMeanExposedFraction` (max средней двух лап по 200 фазам)                          | `0.57199`                                                                                        | `1`                                                                                                                                                                       |
| `stanceScaleFactorRange` (диапазон `scaleFactor` в опоре)                             | `[0.79710, 1.08705]` (∈ `[0.78, 1.14]`)                                                          | `[0.81159, 1.18947]` (∈ `[0.80, 1.21]`)                                                                                                                                   |
| `footCenterBounds` `{ minX, maxX, minAbsY, maxAbsY }` (рендеренные центры за 200 фаз) | `minX -46, maxX 58, minAbsY 138, maxAbsY 153.66`                                                 | **`maxX = 26 ≤ 30`** (инвариант «лапы НЕ заходят в зону рук»), `minX = -164` (размах по X **190 ≥ 180** px), `minAbsY 140, maxAbsY 215.48` (широко выходят вбок за торс!) |
| `minBootYSeparationPx` (мин. разнос центров L/R лап по Y — столкновений нет)          | `276` (≥ 200)                                                                                    | `280` (≥ 200)                                                                                                                                                             |
| `legMinusYAngleRangeRad` (диапазон угла `−Y` лапы)                                    | `[-1.58898, -0.82312]`                                                                           | `[-2.39066, -1.01220]` (∈ `[-2.5, -0.95]`)                                                                                                                                |
| `stanceNonSlipMax2DErrorPx`                                                           | `6.4311e-13` (< 1e-9)                                                                            | `1.4380e-12` (< 1e-9)                                                                                                                                                     |

- `gait.walk.footCenterBounds` и `gait.run.footCenterBounds` (и дубли в `gaitCheck.walkFootBounds` / `runFootBounds`) хранят числа полной точности без преждевременного округления и пересчитываются чистым JS в `--check` за 200 фаз (допуск `0.05`). Там же в `gait.walk/run` есть `meanExposedFractionVsTorsoRect`, `maxSingleLegExposedFraction`, `legMinusYAngleRangeRad`, `slipTest*` параметры теста скольжения и `stanceMaxRenderedVsTargetErrorPx` (`< 1e-13` px).
- Поза стояния на месте — симметричная на середине опоры `walk` при **`restPhaseU = 0.25`** (`fx = fxOffsetWalk = 50`, `fy = side*fyStanceWalk = ±110`, `liftPop = 1`): `legBaseAngleAbsRad = |atan2(110, 50)| = 1.14416883` рад (≈ 65.55°), `restScaleFactor = hypot(50, 110)/138 = 0.87558304`, углы ног `angleRad = side*legBaseAngleAbsRad` (`−1.14417` для `−Y`, `+1.14417` для `+Y`), `scaleFactor = restScaleFactor` у обеих, `bootCenterLocal` = `[6, −138]` и `[6, +138]` (`hipX + fx = -44 + 50 = 6`). `restExposedFractionVsTorsoAlpha = 0.26660` (boot-rect метрика).

## Сборка и проверка

Из корня репозитория (нужны только 5 PNG и `manifest.json` из этой папки; для сборки — `cwebp` и `convert` ImageMagick):

```bash
node scripts/pack_zombie_boss_textures.mjs
node scripts/pack_zombie_boss_textures.mjs --check
```

- При сборке скрипт проверяет IHDR размеры исходных PNG, кодирует их `cwebp` (`-q 90 -m 6 -sharp_yuv -alpha_q 100 -exact`) и декодирует собранный WebP через `convert` для проверки альфы: все 4 угла имеют `alpha == 0`, непустой `alpha > 128` bbox целиком внутри кадра с положительными полями со всех сторон, средняя альфа внешней полосы 1 px `< 0.5%` и 2 px `< 2%` (отсекает непрозрачную рамку фона; узкий пиксельный запас у срезов кропов и ореола учтён).
- При сборке дополнительно для `leg` проверяется декодированный собранный WebP: печатается и проверяется на `0` число пикселей `alpha > 100` с зелёным (`G > R+35 && G > B+20`), пурпурным (`B > R+40 && R > G+10`) или сильным неоновым (`max-min > 95` с доминированием `G`/`B`, а также любым разбросом `max-min > 60`) оттенком.

`manifest.previewPoses` хранит точные позы для превью (числа полной точности без округления): для `rest` стоит симметричная стойка при `phaseU = restPhaseU = 0.25` (`angleRad = side*legBaseAngleAbsRad`, `scaleFactor = restScaleFactor`), а для `walk` и `stride` базовая фаза `phaseU = u = 0` и **противофазные** лапы: `side: -1` (`legLeft`, бедро `(hipX, -hipAbsY)`) имеет `phaseU = 0`, а `side: 1` (`legRight`, бедро `(hipX, +hipAbsY)`) — `phaseU = (u + 0.5) % 1 = 0.5`; `angleRad`, `scaleFactor`, `bootCenterLocal` каждой записи вычислены по формуле Variant B (`liftPop` через `s2`) именно для её `phaseU` и `side` (`scaleFactor` уже включает `liftPop`, поэтому клиенту достаточно `sprite.scale = leg.scale * leg.scaleFactor` вокруг hip origin). При `phaseU = 0` в `walk` лапа L на переднем конце опоры (`bootCenterX = 58`), лапа R на старте свинга (`bootCenterX = -46`, `|ΔX| = 104` px); в `stride` (параметры `run`) лапа L впереди (`bootCenterX = 26`), лапа R сзади (`bootCenterX = -164`, `|ΔX| = 2*strideHalf = 190` px).

- `--check` работает **полностью без внешних утилит** (`convert`/`cwebp`/`ffmpeg` не вызываются) и **ничего не записывает**: проверяет IHDR всех 5 PNG, заголовки `webpSize` и наличие альфы в заголовках WebP (`webpHasAlpha`), точный набор из 5 файлов `zombie-boss-*.webp` и 5 PNG, а также согласованность `manifest.json` с Variant B: размеры WebP/PNG, `origin` в `[0,1]`, `scale > 0`, привязки лап `layers.leg` к `gait` (`hipX -44`, `hipAbsY 28`), `stridePeriodPx === 4*strideHalf` и `=== 208` (walk) / `=== 380` (run), пересчёт `footCenterBounds`/`legMinusYAngleRangeRad`/`minBootYSeparationPx` за 200 фаз и `stanceScaleFactorRange` (совпадение и рамки), `walk.meanExposedFraction` в `(0.05, 0.6)` и `walk` `strideHalf` `[45,60]`/`scaleFactor` `[0.78,1.14]`/`minBootYSeparation >= 200`, `run` `meanExposedFraction > 0.5`, `strideHalf` `[85,110]`, `scaleFactor` `[0.80,1.21]`, **`footCenterBounds.maxX <= 30`**, размах по X `>= 180`, `minBootYSeparation >= 200`, `legMinusYAngleRangeRad` внутри `[-2.5, -0.95]`, параметры `rest` и `restExposedFractionVsTorsoAlpha`, инварианты стойки `d(fy) === 0`, `liftPop = 1`, наклон `fx` и совпадение рендеренной позиции с `(fx, fy)` `< 1e-9`, а также **повторную чистую 2D-симуляцию скольжения** (`< 1e-9` и для сохранённого `stanceNonSlipMax2DErrorPx`, и для пересчитанного `maxSlip`). Для `previewPoses` проверяется противофазность `0.5 mod 1` у `walk`/`stride`, совпадение каждой записи с формулой по её `phaseU`/`side` (допуск `1e-9`), `restScaleFactor`/`legBaseAngleAbsRad` в `rest` и `|ΔX| >= 100` в `stride`.
