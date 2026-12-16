import type { ReactNode } from "react";
import { BotbotLogo } from "@/components/botbot-logo";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function AuthCard({
  title,
  description,
  children,
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="glass w-full max-w-sm rounded-(--radius-sheet) bg-transparent py-7">
      <CardHeader className="justify-items-center text-center">
        <BotbotLogo size={56} className="mb-2 size-14" />
        <CardTitle className="text-title font-bold">{title}</CardTitle>
        <CardDescription className="text-body">{description}</CardDescription>
      </CardHeader>
      <CardContent className="px-6">{children}</CardContent>
    </Card>
  );
}
