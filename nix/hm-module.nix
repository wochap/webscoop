# Home-manager module: programs.webscoop.
{ self }:
{ config, lib, pkgs, ... }:
let
  cfg = config.programs.webscoop;
  inherit (lib) mkEnableOption mkOption mkIf types;
  system = pkgs.stdenv.hostPlatform.system;
  json = pkgs.formats.json { };

  binOnly =
    if cfg.shellCompletions.enable then cfg.package
    else pkgs.symlinkJoin {
      name = "webscoop-bin-only";
      paths = [ cfg.package ];
      postBuild = "find $out -mindepth 1 -maxdepth 1 ! -name bin -exec rm -rf {} +";
    };

  # Every job of the daemon inherits the submitting command's environment,
  # so wrapping the binary covers the daemon too.
  cliPackage =
    if cfg.environment == { } then binOnly
    else pkgs.symlinkJoin {
      name = "webscoop-wrapped";
      paths = [ binOnly ];
      nativeBuildInputs = [ pkgs.makeWrapper ];
      postBuild = ''
        for bin in $out/bin/webscoop $out/bin/webscoop-native-host; do
          if [ -e "$bin" ]; then
            wrapProgram "$bin" ${lib.concatStringsSep " " (
              lib.mapAttrsToList (k: v: "--set ${lib.escapeShellArg k} ${lib.escapeShellArg v}") cfg.environment
            )}
          fi
        done
      '';
    };

  nativeHostPath = "${cliPackage}/bin/webscoop-native-host";

  firefoxManifest = json.generate "dev.wochap.webscoop-firefox.json" {
    name = "dev.wochap.webscoop";
    description = "webscoop native messaging bridge";
    path = nativeHostPath;
    type = "stdio";
    allowed_extensions = [ cfg.nativeMessaging.firefoxExtensionId ];
  };

  chromiumManifest = json.generate "dev.wochap.webscoop-chromium.json" {
    name = "dev.wochap.webscoop";
    description = "webscoop native messaging bridge";
    path = nativeHostPath;
    type = "stdio";
    allowed_origins = [ "chrome-extension://${cfg.nativeMessaging.chromiumExtensionId}/" ];
  };

  # Drop nulls, then attribute sets left empty, so webscoop applies its defaults.
  clean =
    v:
    if builtins.isAttrs v then
      lib.filterAttrs (_: x: x != null && x != { }) (lib.mapAttrs (_: clean) v)
    else if builtins.isList v then map clean v
    else v;
  settings = clean cfg.settings;

  nullable = type: description: mkOption {
    type = types.nullOr type;
    default = null;
    inherit description;
  };
in
{
  options.programs.webscoop = {
    enable = mkEnableOption "webscoop, a scraper recorder and runner";
    package = mkOption {
      type = types.package;
      default = self.packages.${system}.webscoop;
      description = "Package providing bin/webscoop.";
    };
    shellCompletions.enable = mkOption {
      type = types.bool;
      default = true;
      description = "Install the zsh completion.";
    };
    environment = mkOption {
      type = types.attrsOf types.str;
      default = { };
      example = { NODE_EXTRA_CA_CERTS = "/etc/ssl/local-ca.pem"; };
      description = "Variables set for every webscoop invocation by wrapping the binary.";
    };
    settings = mkOption {
      type = types.submodule {
        freeformType = json.type;
        options.daemon = {
          concurrency = {
            total = nullable types.ints.positive "Maximum jobs the daemon runs at once.";
            perRecipe = nullable types.ints.positive "Maximum jobs per recipe.";
            recipes = nullable (types.attrsOf types.ints.positive) "Per-recipe job limits, by recipe name.";
          };
          idleMs = nullable types.ints.unsigned "Milliseconds an idle browser stays open (default 600000); 0 closes it after its last job.";
          idleTabTimeoutMs = nullable types.ints.positive "Milliseconds an idle interactive or extension tab stays open before reaping (default 1800000).";
        };
      };
      default = { };
      description = "Written as JSON to $XDG_CONFIG_HOME/webscoop/config.json; option paths match JSON paths.";
    };
    nativeMessaging = {
      firefox = mkEnableOption "Firefox native messaging host manifest (dev.wochap.webscoop)";
      chrome = mkEnableOption "Google Chrome native messaging host manifest (dev.wochap.webscoop)";
      chromium = mkEnableOption "Chromium native messaging host manifest (dev.wochap.webscoop)";
      brave = mkEnableOption "Brave native messaging host manifest (dev.wochap.webscoop)";
      firefoxExtensionId = mkOption {
        type = types.str;
        default = "webscoop@wochap.dev";
        description = "Firefox add-on ID allowed to connect to dev.wochap.webscoop.";
      };
      chromiumExtensionId = mkOption {
        type = types.str;
        default = "himoeofibadflbelefkadfgnjjampomb";
        description = "Chromium extension ID allowed to connect to dev.wochap.webscoop.";
      };
    };
  };

  config = mkIf cfg.enable {
    assertions = [
      {
        assertion = !(cfg.environment ? WEBSCOOP_HOME) || settings == { };
        message = "programs.webscoop.settings is written to $XDG_CONFIG_HOME/webscoop/config.json, but programs.webscoop.environment.WEBSCOOP_HOME makes webscoop read $WEBSCOOP_HOME/config.json instead; unset one of them.";
      }
    ];

    home.packages = [ cliPackage ];

    home.file.".mozilla/native-messaging-hosts/dev.wochap.webscoop.json" = mkIf cfg.nativeMessaging.firefox {
      source = firefoxManifest;
    };

    xdg.configFile = {
      "webscoop/config.json" = mkIf (settings != { }) {
        source = json.generate "webscoop-config.json" settings;
      };
      "google-chrome/NativeMessagingHosts/dev.wochap.webscoop.json" = mkIf cfg.nativeMessaging.chrome {
        source = chromiumManifest;
      };
      "chromium/NativeMessagingHosts/dev.wochap.webscoop.json" = mkIf cfg.nativeMessaging.chromium {
        source = chromiumManifest;
      };
      "BraveSoftware/Brave-Browser/NativeMessagingHosts/dev.wochap.webscoop.json" = mkIf cfg.nativeMessaging.brave {
        source = chromiumManifest;
      };
    };
  };
}
