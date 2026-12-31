# Фикстуры пиксельных масок unit-тестов

`hero-torso-frame.png` — lossless RGBA-кадр `hero` (`212×152`, `xy: 522, 384`, `offset: 0, 0`), извлечённый из `public/assets/texture/hero.webp` командой:
`convert public/assets/texture/hero.webp -crop 212x152+522+384 +repage -alpha on -depth 8 -define png:color-type=6 tests/unit/client/fixtures/hero-torso-frame.png`
`hero.webp` пакуется lossless (`scripts/reencode_assets.sh`), поэтому пиксели идентичны кропу `522,384` атласа `hero`; тест `heroLegGait.test.ts` при каждом запуске проверяет координаты и размер кропа в `tools/atlases/texture/hero.atlas` и `public/assets/texture/hero.json` (при переносе кадра в атласе фикстуру нужно пересоздать этой же командой).
