"use client";

import { FiMoon as Moon, FiSun as Sun } from "react-icons/fi";
import { useEffect, useState } from "react";

type Theme = "light" | "dark";

/** Roda antes da página aparecer, para não piscar o tema errado. */
export const themeScript = `(function(){try{var t=localStorage.getItem("tema");if(!t)t=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";if(t==="light")document.documentElement.classList.add("light")}catch(e){}})()`;

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme | null>(null);

  useEffect(() => {
    setTheme(document.documentElement.classList.contains("light") ? "light" : "dark");
  }, []);

  function toggle() {
    const next: Theme = theme === "light" ? "dark" : "light";
    document.documentElement.classList.toggle("light", next === "light");
    try {
      localStorage.setItem("tema", next);
    } catch {}
    setTheme(next);
  }

  const label = theme === "light" ? "Usar tema escuro" : "Usar tema claro";

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      className="grid size-9 place-items-center rounded-xl border border-white/10 text-white/70 transition hover:border-white/25 hover:text-white"
    >
      {theme === "light" ? <Moon className="size-4" /> : <Sun className="size-4" />}
    </button>
  );
}
