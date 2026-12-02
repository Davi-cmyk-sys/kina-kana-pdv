import { FORMAS_VALIDAS } from "@/lib/formasPagamento";

// Usado pela venda rápida e pelo fechamento de mesa: as duas montam o
// pagamento do mesmo jeito.
export const centavos = (valor) => Math.round(Number(valor) * 100) / 100;

// Pagamento em 1 ou 2 formas. Com 2, vale o valor digitado para a 1ª forma
// e a 2ª fica com o restante — calculado aqui no servidor, a partir do
// total que o próprio servidor calculou, para a soma bater sempre.
export function montarPartesPagamento(pagamento, total) {
  const formas = Array.isArray(pagamento?.formas)
    ? pagamento.formas
    : pagamento?.forma
    ? [{ forma: pagamento.forma }]
    : [];

  if (formas.length < 1 || formas.length > 2) {
    return { erro: "Escolha uma ou duas formas de pagamento." };
  }
  if (formas.some((f) => !FORMAS_VALIDAS.includes(f?.forma))) {
    return { erro: "Escolha a forma de pagamento." };
  }
  if (formas.length === 2 && formas[0].forma === formas[1].forma) {
    return { erro: "As duas formas de pagamento precisam ser diferentes." };
  }

  if (formas.length === 1) {
    return { partes: [{ forma: formas[0].forma, valor: centavos(total) }] };
  }

  const primeira = centavos(formas[0].valor);
  if (!Number.isFinite(primeira) || primeira <= 0 || primeira >= total) {
    return {
      erro: "Na divisão, o valor da 1ª forma precisa ser maior que zero e menor que o total.",
    };
  }
  return {
    partes: [
      { forma: formas[0].forma, valor: primeira },
      { forma: formas[1].forma, valor: centavos(total - primeira) },
    ],
  };
}


// Troco só sobre a parte paga em dinheiro.
export function calcularTroco(partes, recebidoInformado) {
  const parteDinheiro = partes.find((p) => p.forma === "dinheiro")?.valor ?? 0;
  const recebido =
    Number(String(recebidoInformado ?? "").replace(",", ".")) || 0;
  return parteDinheiro > 0 && recebido > parteDinheiro
    ? centavos(recebido - parteDinheiro)
    : 0;
}
