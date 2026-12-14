import { AttendantAvatar } from "@/components/attendant-avatar";
import { Badge } from "@/components/ui/badge";
import { ListGroup, SectionHeader } from "./shared";

export type Owner = { id: string; name: string; email: string };

/** Acesso: na v1 só o dono edita e testa (`access.ownerOnly`); a equipe vem depois. */
export function AccessSection({ owner }: { owner: Owner }) {
  return (
    <>
      <SectionHeader title="Acesso">Quem pode editar e testar este atendente.</SectionHeader>
      <ListGroup
        label="Pessoas"
        footer="Por enquanto só o dono do workspace mexe nos atendentes. Quando houver equipe, você escolhe aqui quem mais pode."
      >
        <div className="flex items-center gap-4 px-5 py-3.5">
          <AttendantAvatar name={owner.name} avatarUrl={null} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-headline font-medium">{owner.name}</p>
            <p className="truncate text-footnote text-muted-foreground">{owner.email}</p>
          </div>
          <Badge>Dono</Badge>
        </div>
      </ListGroup>
    </>
  );
}
