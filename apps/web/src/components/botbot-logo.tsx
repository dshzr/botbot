import Image from "next/image";

/** Marca do Botbot: a bolha do bot na frente e a da equipe atrás. */
export function BotbotLogo({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <Image
      src="/botbot.svg"
      alt=""
      width={size}
      height={size}
      unoptimized
      priority
      className={className}
    />
  );
}
