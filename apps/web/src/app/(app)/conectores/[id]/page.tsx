import type { Metadata } from "next";
import { ConnectorEditor } from "./connector-editor";

export const metadata: Metadata = { title: "Conector" };

/** `/conectores/novo?tipo=http|mcp` cria; `/conectores/<id>` edita. */
export default async function ConectorPage(props: PageProps<"/conectores/[id]">) {
  const { id } = await props.params;
  const search = await props.searchParams;
  const kind = search.tipo === "mcp" ? "mcp" : "http";
  return id === "novo" ? (
    <ConnectorEditor key={`novo-${kind}`} id={null} newKind={kind} />
  ) : (
    <ConnectorEditor key={id} id={id} newKind={kind} />
  );
}
