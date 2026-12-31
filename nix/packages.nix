{ pkgs, commitRev ? "dev" }:

let
  lib = pkgs.lib;
  packageJson = builtins.fromJSON (builtins.readFile ../package.json);
  version = packageJson.version;
  npmDeps = pkgs.importNpmLock { npmRoot = ../.; };
  npmConfigHook = pkgs.importNpmLock.npmConfigHook;

  frontendSource = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../index.html
      ../package.json
      ../package-lock.json
      ../public
      ../scripts/convert_atlas.js
      ../scripts/pack_textures.mjs
      ../scripts/pack_zombie_textures.mjs
      ../scripts/pack_zombie_boss_textures.mjs
      ../scripts/pack_robot_boss_textures.mjs
      ../scripts/pack_zombie_variants_textures.mjs
      ../scripts/pack_grenade_box_textures.mjs
      ../scripts/pack_sfx.mjs
      ../scripts/pack_music.mjs
      ../scripts/check_budgets.mjs
      ../server
      ../shared
      ../src
      ../tests
      ../tools
      ../tsconfig.json
      ../vite.config.mts
      ../playwright.config.ts
    ];
  };

  serverSource = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../package.json
      ../package-lock.json
      ../server
      ../shared
    ];
  };
in
{
  gungame-frontend = pkgs.buildNpmPackage {
    pname = "gungame-frontend";
    inherit version npmDeps npmConfigHook;
    nodejs = pkgs.nodejs_26;
    src = frontendSource;

    npmBuildScript = "build";
    VITE_COMMIT_HASH = commitRev;

    installPhase = ''
      runHook preInstall
      mkdir -p "$out/share/gungame"
      cp -R dist/. "$out/share/gungame/"
      runHook postInstall
    '';
  };

  gungame-server = pkgs.buildNpmPackage {
    pname = "gungame-server";
    inherit version npmDeps npmConfigHook;
    nodejs = pkgs.nodejs_26;
    src = serverSource;

    npmInstallFlags = [ "--omit=dev" ];
    dontNpmBuild = true;
    nativeBuildInputs = [ pkgs.makeWrapper ];

    installPhase = ''
      runHook preInstall

      mkdir -p "$out/lib/gungame" "$out/bin"
      cp -R server shared "$out/lib/gungame/"
      cp package.json "$out/lib/gungame/"
      cp -R node_modules "$out/lib/gungame/"

      makeWrapper ${pkgs.nodejs_26}/bin/node "$out/bin/gungame-server" \
        --add-flags "$out/lib/gungame/server/main.ts"

      runHook postInstall
    '';
  };
}
