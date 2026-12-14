import { cn } from "cn";
import { initials } from "@/lib/attendants";

// Gradientes das cores do sistema; o mesmo nome sempre cai na mesma cor.
const GRADIENTS = [
  "from-[#5ac8fa] to-[#007aff]",
  "from-[#7d7aff] to-[#5856d6]",
  "from-[#da8fff] to-[#af52de]",
  "from-[#4cd964] to-[#28a745]",
  "from-[#ffb340] to-[#ff9500]",
  "from-[#ff6482] to-[#ff2d55]",
];

function hash(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return h;
}

/** Avatar circular: a foto (URL) ou as iniciais sobre um gradiente. */
export function AttendantAvatar({
  name,
  avatarUrl,
  className,
}: {
  name: string;
  avatarUrl: string | null;
  className?: string;
}) {
  if (avatarUrl) {
    return (
      // URL externa qualquer, escolhida pelo dono: <img> simples, sem otimização do Next.
      // biome-ignore lint/performance/noImgElement: domínio arbitrário, sem next/image.
      <img
        src={avatarUrl}
        alt=""
        referrerPolicy="no-referrer"
        className={cn("size-9 shrink-0 rounded-full bg-muted object-cover", className)}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-full bg-linear-to-b text-[15px] font-semibold text-white select-none",
        GRADIENTS[hash(name) % GRADIENTS.length],
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}
