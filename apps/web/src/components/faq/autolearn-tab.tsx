import { FiStar as Sparkles } from "react-icons/fi";
import { EmptyState } from "@/components/empty-state";

/**
 * O AutoLearn (aprender com as conversas) não entra na v1: a aba aparece desabilitada em
 * `FaqDetail`. Este painel nunca é mostrado; fica como ponto de entrada futuro.
 */
export function AutolearnTab() {
  return (
    <div hidden role="tabpanel" aria-label="AutoLearn">
      <EmptyState icon={Sparkles} title="AutoLearn · Em breve">
        O atendente vai sugerir novas respostas a partir das conversas.
      </EmptyState>
    </div>
  );
}
