import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function AuthCard({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: LucideIcon;
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="glass w-full max-w-sm rounded-(--radius-sheet) bg-transparent py-7">
      <CardHeader className="justify-items-center text-center">
        <span className="app-icon mb-2 size-14 rounded-[16px]">
          <Icon className="size-7" strokeWidth={2.4} />
        </span>
        <CardTitle className="text-title font-bold">{title}</CardTitle>
        <CardDescription className="text-body">{description}</CardDescription>
      </CardHeader>
      <CardContent className="px-6">{children}</CardContent>
    </Card>
  );
}
