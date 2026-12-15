import type { Metadata } from "next";
import { ConnectorsView } from "./connectors-view";

export const metadata: Metadata = { title: "Conectores" };

export default function ConectoresPage() {
  return <ConnectorsView />;
}
