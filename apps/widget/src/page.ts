import { mountPage } from "./launcher.ts";
import { scriptConfig, whenBody } from "./script.ts";

// Página `/c/<slug>`: a conversa em tela cheia (mesmo código do widget).
const config = scriptConfig();
if (config) {
  whenBody(() => {
    let target = document.getElementById("botbot-chat");
    if (!target) {
      // Sem o contêiner: ocupa a janela toda.
      target = document.createElement("div");
      target.style.cssText = "position:fixed;inset:0";
      document.body.append(target);
    }
    mountPage({ ...config, target });
  });
}
