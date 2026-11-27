# `nix flake check` gate: home-manager evaluations of the module.
{ self, pkgs, home-manager }:
let
  home = { username = "test"; homeDirectory = "/home/test"; stateVersion = "25.05"; };
  hmConfig = programs: home-manager.lib.homeManagerConfiguration {
    inherit pkgs;
    modules = [
      self.homeManagerModules.webscoop
      { inherit home; programs.webscoop = programs; }
    ];
  };

  full = hmConfig {
    enable = true;
    environment.FOO = "bar";
    settings = {
      browser.driver = "patchright";
      daemon.concurrency = { total = 3; perRecipe = 1; };
    };
  };
  empty = hmConfig { enable = true; };
  nativeHosts = hmConfig {
    enable = true;
    environment.FOO = "bar";
    nativeMessaging = {
      firefox = true;
      chrome = true;
      chromium = true;
      brave = true;
    };
  };
in
{
  hm-module-eval = pkgs.runCommand "hm-module-eval" { nativeBuildInputs = [ pkgs.jq ]; } ''
    gen=${full.activationPackage}
    cfg=$gen/home-files/.config/webscoop/config.json
    jq -e '.daemon.concurrency.total == 3' $cfg
    jq -e '.daemon.concurrency.perRecipe == 1' $cfg
    jq -e '.daemon.concurrency | has("recipes") | not' $cfg
    jq -e '.daemon | has("idleMs") | not' $cfg
    jq -e '.browser.driver == "patchright"' $cfg
    grep -q FOO $gen/home-path/bin/webscoop
    grep -q FOO $gen/home-path/bin/webscoop-native-host
    touch $out
  '';

  hm-module-empty-settings = pkgs.runCommand "hm-module-empty-settings" { } ''
    gen=${empty.activationPackage}
    test ! -e $gen/home-files/.config/webscoop/config.json
    test ! -e $gen/home-files/.mozilla/native-messaging-hosts/dev.wochap.webscoop.json
    test ! -e $gen/home-files/.config/google-chrome/NativeMessagingHosts/dev.wochap.webscoop.json
    test -x $gen/home-path/bin/webscoop
    test -x $gen/home-path/bin/webscoop-native-host
    touch $out
  '';

  hm-module-native-messaging = pkgs.runCommand "hm-module-native-messaging" { nativeBuildInputs = [ pkgs.jq ]; } ''
    gen=${nativeHosts.activationPackage}
    ff=$gen/home-files/.mozilla/native-messaging-hosts/dev.wochap.webscoop.json
    chrome=$gen/home-files/.config/google-chrome/NativeMessagingHosts/dev.wochap.webscoop.json
    chromium=$gen/home-files/.config/chromium/NativeMessagingHosts/dev.wochap.webscoop.json
    brave=$gen/home-files/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts/dev.wochap.webscoop.json

    jq -e '.name == "dev.wochap.webscoop"' $ff
    jq -e '.type == "stdio"' $ff
    jq -e '.path | endswith("/bin/webscoop-native-host")' $ff
    jq -e '.allowed_extensions == ["webscoop@wochap.dev"]' $ff

    for f in $chrome $chromium $brave; do
      jq -e '.name == "dev.wochap.webscoop"' $f
      jq -e '.type == "stdio"' $f
      jq -e '.path | endswith("/bin/webscoop-native-host")' $f
      jq -e '.allowed_origins == ["chrome-extension://himoeofibadflbelefkadfgnjjampomb/"]' $f
    done

    grep -q FOO $gen/home-path/bin/webscoop-native-host
    touch $out
  '';
}
