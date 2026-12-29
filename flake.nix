{
  description = "GunGame frontend, multiplayer server and NixOS service module";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs =
    { self, nixpkgs }:
    let
      lib = nixpkgs.lib;
      packageSystems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      formatterSystems = packageSystems ++ [
        "aarch64-darwin"
      ];
      forAllPackageSystems = lib.genAttrs packageSystems;
      packagesFor =
        system:
        import ./nix/packages.nix {
          pkgs = nixpkgs.legacyPackages.${system};
          commitRev = self.shortRev or (self.dirtyShortRev or "dev");
        };
    in
    {
      packages = forAllPackageSystems (
        system:
        let
          packages = packagesFor system;
        in
        packages
        // {
          default = packages.gungame-server;
        }
      );

      checks = forAllPackageSystems (
        system:
        let
          packages = packagesFor system;
          pkgs = nixpkgs.legacyPackages.${system};
          nixos = lib.nixosSystem {
            inherit system;
            modules = [
              self.nixosModules.gungame
              {
                services.gungame.enable = true;
                system.stateVersion = "24.11";
              }
            ];
          };
          svc = nixos.config.systemd.services.gungame-server;
          execStart = svc.serviceConfig.ExecStart;
        in
        packages
        // {
          nixos-module =
            assert execStart == "${packages.gungame-server}/bin/gungame-server";
            assert svc.serviceConfig.WorkingDirectory == "${packages.gungame-server}/lib/gungame";
            assert svc.environment.NODE_ENV == "production";
            assert svc.serviceConfig.Restart == "on-failure";
            pkgs.runCommand "gungame-nixos-module-check" { } "touch $out";
        }
      );

      formatter = lib.genAttrs formatterSystems (
        system: nixpkgs.legacyPackages.${system}.nixfmt-tree
      );

      nixosModules = {
        default = self.nixosModules.gungame;
        gungame =
          { pkgs, ... }:
          {
            imports = [ (import ./nix/modules/gungame.nix) ];
            services.gungame.package = lib.mkDefault self.packages.${pkgs.stdenv.hostPlatform.system}.gungame-server;
          };
      };
    };
}
