"use client";

import { useEffect, useRef } from "react";

/**
 * Contêiner da conversa da página pública. O `page.js` da API entra só depois que o React
 * hidratou a página: com a tag `<script>` no HTML, ele às vezes montava antes da hidratação, o
 * React acusava diferença e recriava a árvore, apagando a conversa.
 */
export function ChatMount({ src, publicKey }: { src: string; publicKey: string }) {
  // Uma vez só, mesmo com o efeito rodando duas vezes no modo estrito do dev: o script, depois de
  // inserido, roda mesmo se for removido, e montaria a conversa em dobro.
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    const script = document.createElement("script");
    script.async = true;
    script.src = src;
    script.dataset.botbotInbox = publicKey;
    document.body.append(script);
  }, [src, publicKey]);
  return <div id="botbot-chat" className="min-h-0 flex-1" />;
}
