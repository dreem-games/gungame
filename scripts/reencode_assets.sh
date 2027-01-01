#!/usr/bin/env bash
# Перекодирование из git-ревизии (по умолчанию origin/web) 11 OGG (3 выстрела в sound/, 8 фоновых SFX в sfx/) и 3 lossless WebP (explosion, hero, projectiles).
# level1 пересобирается из tools/art-src/, а guns — из tools/guns-src/ (оба не берутся из origin/web).
# Запускается вручную; в CI проверяется только синтаксис (`bash -n`).
set -euo pipefail

for tool in ffmpeg convert identify node cwebp; do
    if ! command -v "${tool}" >/dev/null 2>&1; then
        echo "Required system tool not found: ${tool} (install ffmpeg, ImageMagick, libwebp tools and Node.js)" >&2
        exit 1
    fi
done

src_ref="${1:-origin/web}"
work_dir="$(mktemp -d)"
cleanup() {
    rm -rf "${work_dir}"
}
trap cleanup EXIT

crit_sounds=(rifle_shot_sound smg_shot_sound shotgun_shot_sound)
for name in "${crit_sounds[@]}"; do
    git show "${src_ref}:public/assets/sound/${name}.wav" > "${work_dir}/${name}.wav"
    ffmpeg -loglevel error -y -i "${work_dir}/${name}.wav" -c:a libvorbis -q:a 5 "public/assets/sound/${name}.ogg"
    test -s "public/assets/sound/${name}.ogg"
done

bg_sounds=(reload empty_gun_shot barrel_explosion death damage_1 damage_2 dash_1 dash_2)
mkdir -p public/assets/sfx
for name in "${bg_sounds[@]}"; do
    git show "${src_ref}:public/assets/sound/${name}.wav" > "${work_dir}/${name}.wav"
    ffmpeg -loglevel error -y -i "${work_dir}/${name}.wav" -c:a libvorbis -q:a 5 "public/assets/sfx/${name}.ogg"
    test -s "public/assets/sfx/${name}.ogg"
done

textures=(explosion hero projectiles) # guns пересобирается ниже из локальных tools/guns-src/*.png
for name in "${textures[@]}"; do
    git show "${src_ref}:public/assets/texture/${name}.png" > "${work_dir}/${name}.png"
    convert "${work_dir}/${name}.png" -define webp:lossless=true -define webp:exact=true "public/assets/texture/${name}.webp"
    src_dims="$(identify -format '%w %h' "${work_dir}/${name}.png")"
    out_dims="$(identify -format '%w %h' "public/assets/texture/${name}.webp")"
    if [[ "${src_dims}" != "${out_dims}" ]]; then
        echo "Texture dimensions changed for ${name}: ${src_dims} != ${out_dims}" >&2
        exit 1
    fi
    convert "${work_dir}/${name}.png" rgba:- > "${work_dir}/${name}.src.rgba"
    convert "public/assets/texture/${name}.webp" rgba:- > "${work_dir}/${name}.out.rgba"
    cmp "${work_dir}/${name}.src.rgba" "${work_dir}/${name}.out.rgba"
done

# Иконки guns — высокодетальные боковые рендеры (512 px ширина, исходники tools/guns-src/*.png).
cp tools/guns-src/rifle.png "${work_dir}/rifle.png"
cp tools/guns-src/smg.png "${work_dir}/smg.png"
cp tools/guns-src/shotgun.png "${work_dir}/shotgun.png"
convert -size 1024x1024 xc:none "${work_dir}/canvas.png"
cat > tools/atlases/ui/guns.atlas <<'EOF'
guns.webp
size: 1024, 1024
format: RGBA8888
filter: Linear, Linear
repeat: none
EOF

place_icon() {
    local key="$1" px="$2" py="$3"
    local wh nw nh
    wh="$(identify -format '%w %h' "${work_dir}/${key}.png")"
    read -r nw nh <<< "${wh}"
    convert "${work_dir}/canvas.png" "${work_dir}/${key}.png" -geometry "+${px}+${py}" -composite "${work_dir}/next.png"
    mv "${work_dir}/next.png" "${work_dir}/canvas.png"
    cat >> tools/atlases/ui/guns.atlas <<EOF
${key}
  rotate: false
  xy: ${px}, ${py}
  size: ${nw}, ${nh}
  orig: ${nw}, ${nh}
  offset: 0, 0
  index: -1
EOF
}

place_icon rifle 1 1
smg_y=$(( 1 + $(identify -format '%h' "${work_dir}/rifle.png") + 8 ))
place_icon smg 1 "${smg_y}"
shotgun_y=$(( smg_y + $(identify -format '%h' "${work_dir}/smg.png") + 8 ))
place_icon shotgun 1 "${shotgun_y}"

convert "${work_dir}/canvas.png" -define webp:lossless=true -define webp:exact=true public/assets/ui/guns.webp
convert "${work_dir}/canvas.png" rgba:- > "${work_dir}/guns.src.rgba"
convert public/assets/ui/guns.webp rgba:- > "${work_dir}/guns.out.rgba"
cmp "${work_dir}/guns.src.rgba" "${work_dir}/guns.out.rgba"

guns_bytes="$(wc -c < public/assets/ui/guns.webp | tr -d ' ')"
if (( guns_bytes > 128 * 1024 )); then
    echo "guns.webp exceeds 128 KiB budget: ${guns_bytes} bytes" >&2
    exit 1
fi
node scripts/convert_atlas.js guns

for name in "${textures[@]}"; do
    atlas="tools/atlases/texture/${name}.atlas"
    sed '1s/\.png$/\.webp/' "${atlas}" > "${work_dir}/atlas.tmp"
    mv "${work_dir}/atlas.tmp" "${atlas}"
done
hero_atlas="tools/atlases/texture/hero.atlas"
sed 's/^size: 256, 256$/size: 256, 443/' "${hero_atlas}" > "${work_dir}/atlas.tmp"
mv "${work_dir}/atlas.tmp" "${hero_atlas}"

node scripts/pack_textures.mjs

echo "Re-encoded 11 OGG sounds (3 to public/assets/sound, 8 to public/assets/sfx) and 3 lossless WebP textures from ${src_ref}, plus level1 from tools/art-src and guns from tools/guns-src (guns.webp: ${guns_bytes} bytes)."
