import Link from "next/link";
import { FiChevronLeft as ChevronLeft } from "react-icons/fi";

/** "‹ Configurações" acima do título, como a navegação do iOS. */
export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="-ml-1.5 mb-3 inline-flex items-center gap-0.5 text-headline text-primary hover:opacity-80"
    >
      <ChevronLeft className="size-5" strokeWidth={2.4} />
      {label}
    </Link>
  );
}
