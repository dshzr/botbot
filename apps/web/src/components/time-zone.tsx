"use client";

import { createContext, useContext } from "react";
import { DEFAULT_TIME_ZONE } from "@/lib/attendants";

const TimeZoneContext = createContext<string>(DEFAULT_TIME_ZONE);

/** Fuso do workspace (de `/api/me`, lido no layout do painel) para formatar datas. */
export function TimeZoneProvider({
  timeZone,
  children,
}: {
  timeZone: string | null | undefined;
  children: React.ReactNode;
}) {
  return (
    <TimeZoneContext.Provider value={timeZone || DEFAULT_TIME_ZONE}>
      {children}
    </TimeZoneContext.Provider>
  );
}

export function useTimeZone(): string {
  return useContext(TimeZoneContext);
}
