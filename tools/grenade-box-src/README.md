# grenade-box

Исходник кадра ящика пополнения запаса гранат (`grenadeBox`) для отдельной текстуры `public/assets/texture/grenade-box.webp`.

- Исходный файл владельца: `tmp/grenades_box.png` (`tmp/` в `.gitignore`, в репозиторий не коммитится; 2304×1728 RGBA).
- Силуэтная альфа-bbox: `2030×1369+137+180` (ориентир: `convert tmp/grenades_box.png -alpha extract -threshold 50% -format '%@' info:` даёт `2029x1367+137+181` — кроп с запасом покрывает её целиком).
- Кроп `2128×1444+88+143` (ровно пропорция `28:19` с небольшим полем со всех сторон, ничего не обрезает) уменьшается до `560×380` (пропорция `28:19` точная, 1 мир px = 0.2 текс px при мировом размере ящика `112×76`).

## Воспроизведение из `tmp/grenades_box.png`

```bash
convert -strip tmp/grenades_box.png -crop 2128x1444+88+143 +repage -resize 560x380! PNG32:tools/grenade-box-src/grenade-box.png
node scripts/pack_grenade_box_textures.mjs
```

Упаковка WebP выполняется только `scripts/pack_grenade_box_textures.mjs` (`cwebp -q 90 -m 6 -sharp_yuv -alpha_q 100 -exact`, результат `560×380`, 45 518 Б). Проверка без записи и внешних утилит:

```bash
node scripts/pack_grenade_box_textures.mjs --check
```
