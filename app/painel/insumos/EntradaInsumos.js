"use client";

import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import { lerNumero } from "@/lib/numeros";
import { registrarEntradaInsumos, desfazerEntradaInsumos } from "./actions";

const formatoMoeda = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});
const formatoNumero = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3 });
const formatoData = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "UTC",
});

const NOMES_UNIDADE = { kg: "kg", g: "g", l: "litros", ml: "ml", un: "unidades" };

const campo =
  "mt-1 w-full rounded-lg border border-[#dcdfd2] bg-white px-3 py-2 text-base text-[#1c2a1f] outline-none focus:border-[#1f6f3e] focus:ring-1 focus:ring-[#1f6f3e]";

function hojeLocal() {
  // Data de hoje no fuso da loja (o "hoje" do servidor é UTC).
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Fortaleza",
  }).format(new Date());
}

const linhaVazia = (chave) => ({
  chave,
  ingredienteId: "",
  quantidade: "",
  valor: "",
});

export default function EntradaInsumos({
  ingredientes,
  fornecedores,
  historico,
  erroHistorico,
}) {
  const router = useRouter();
  const [data, setData] = useState(hojeLocal);
  const [fornecedor, setFornecedor] = useState("");
  const [numeroNota, setNumeroNota] = useState("");
  const [observacao, setObservacao] = useState("");
  // A 1ª linha tem chave fixa (igual no servidor e no navegador).
  const [linhas, setLinhas] = useState(() => [linhaVazia(1)]);
  const proximaChaveRef = useRef(2);
  const novaLinha = () => linhaVazia(proximaChaveRef.current++);
  const [mensagem, setMensagem] = useState(null);
  const [pending, startTransition] = useTransition();
  const enviandoRef = useRef(false);
  const [desfazendo, setDesfazendo] = useState(null); // id da entrada

  const porId = useMemo(
    () => new Map(ingredientes.map((i) => [String(i.id), i])),
    [ingredientes]
  );

  const totalPago = linhas.reduce((s, l) => {
    const v = lerNumero(l.valor);
    return s + (Number.isFinite(v) ? v : 0);
  }, 0);

  function mudarLinha(chave, campoNome, valor) {
    setMensagem(null);
    setLinhas((atual) =>
      atual.map((l) => (l.chave === chave ? { ...l, [campoNome]: valor } : l))
    );
  }

  function salvar(evento) {
    evento.preventDefault();
    if (enviandoRef.current || pending) return;
    enviandoRef.current = true;
    setMensagem(null);
    const enviado = { data, fornecedor, numeroNota, observacao, itens: linhas };
    startTransition(async () => {
      try {
        const resultado = await registrarEntradaInsumos(enviado);
        if (resultado?.erro) {
          setMensagem({ tipo: "erro", texto: resultado.erro });
          return;
        }
        const qtd = linhas.filter((l) => l.ingredienteId).length;
        setMensagem({
          tipo: "sucesso",
          texto: `✓ Entrada registrada: ${qtd} ${qtd === 1 ? "insumo" : "insumos"}${
            totalPago > 0 ? `, ${formatoMoeda.format(totalPago)}` : ""
          }. O estoque já foi atualizado.`,
        });
        setLinhas([novaLinha()]);
        setNumeroNota("");
        setObservacao("");
        router.refresh();
      } catch (err) {
        setMensagem({
          tipo: "erro",
          texto:
            "Não foi possível registrar agora (verifique a internet): " +
            (err?.message ?? String(err)),
        });
      } finally {
        enviandoRef.current = false;
      }
    });
  }

  function desfazer(entrada) {
    if (enviandoRef.current || pending) return;
    if (desfazendo !== entrada.id) {
      setDesfazendo(entrada.id);
      return;
    }
    enviandoRef.current = true;
    setMensagem(null);
    startTransition(async () => {
      try {
        const resultado = await desfazerEntradaInsumos({
          entradaId: entrada.id,
          descricao: `de ${formatoData.format(new Date(entrada.data))}${
            entrada.fornecedor ? ` (${entrada.fornecedor})` : ""
          }`,
        });
        if (resultado?.erro) {
          setMensagem({ tipo: "erro", texto: resultado.erro });
          return;
        }
        setDesfazendo(null);
        setMensagem({
          tipo: "sucesso",
          texto: "Entrada desfeita: as quantidades saíram do estoque.",
        });
        router.refresh();
      } catch (err) {
        setMensagem({
          tipo: "erro",
          texto: "Não foi possível desfazer agora: " + (err?.message ?? String(err)),
        });
      } finally {
        enviandoRef.current = false;
      }
    });
  }

  if (!ingredientes.length) {
    return (
      <p className="mt-6 rounded-xl border border-[#dcdfd2] bg-white p-4 text-sm text-[#5b6b5c]">
        Nenhum insumo cadastrado ainda. Cadastre os insumos (farinha, queijo,
        óleo...) na tela Estoque e volte aqui para lançar as entradas.
      </p>
    );
  }

  return (
    <div className="mt-6 space-y-8">
      <form
        onSubmit={salvar}
        className="rounded-2xl border border-[#dcdfd2] bg-white p-4 shadow-sm sm:p-5"
      >
        <h2 className="text-sm font-bold uppercase tracking-wide text-[#1c2a1f]">
          Nova entrada
        </h2>

        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="entrada-data" className="block text-sm font-medium text-[#1c2a1f]">
              Data
            </label>
            <input
              id="entrada-data"
              type="date"
              required
              value={data}
              max={hojeLocal()}
              onChange={(e) => setData(e.target.value)}
              className={campo}
            />
          </div>
          <div>
            <label htmlFor="entrada-fornecedor" className="block text-sm font-medium text-[#1c2a1f]">
              Fornecedor
            </label>
            <input
              id="entrada-fornecedor"
              type="text"
              list="lista-fornecedores"
              value={fornecedor}
              onChange={(e) => setFornecedor(e.target.value)}
              className={campo}
              placeholder="Ex: Atacadão"
              maxLength={120}
            />
            <datalist id="lista-fornecedores">
              {fornecedores.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </div>
          <div>
            <label htmlFor="entrada-nota" className="block text-sm font-medium text-[#1c2a1f]">
              Nº da nota <span className="font-normal text-[#8b968a]">(opcional)</span>
            </label>
            <input
              id="entrada-nota"
              type="text"
              value={numeroNota}
              onChange={(e) => setNumeroNota(e.target.value)}
              className={campo}
              maxLength={60}
            />
          </div>
        </div>

        <div className="mt-5 space-y-3">
          {linhas.map((linha, indice) => {
            const insumo = porId.get(String(linha.ingredienteId));
            const quantidade = lerNumero(linha.quantidade);
            const valor = lerNumero(linha.valor);
            const custoUnit =
              Number.isFinite(quantidade) && quantidade > 0 && Number.isFinite(valor)
                ? valor / quantidade
                : null;
            return (
              <div
                key={linha.chave}
                className="rounded-xl border border-[#eceae0] bg-[#fbfaf6] p-3"
              >
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold uppercase tracking-wide text-[#5b6b5c]">
                    Insumo {indice + 1}
                  </p>
                  {linhas.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setLinhas((atual) => atual.filter((l) => l.chave !== linha.chave))
                      }
                      className="text-xs font-medium text-[#b3432f] hover:underline"
                    >
                      Remover
                    </button>
                  )}
                </div>
                <div className="mt-1 grid gap-3 sm:grid-cols-[2fr_1fr_1fr]">
                  <div>
                    <label
                      htmlFor={`insumo-${linha.chave}`}
                      className="block text-sm font-medium text-[#1c2a1f]"
                    >
                      Qual insumo
                    </label>
                    <select
                      id={`insumo-${linha.chave}`}
                      value={linha.ingredienteId}
                      onChange={(e) => mudarLinha(linha.chave, "ingredienteId", e.target.value)}
                      className={campo}
                    >
                      <option value="">Selecione...</option>
                      {ingredientes.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.nome} ({i.unidade})
                        </option>
                      ))}
                    </select>
                    {insumo && (
                      <p className="mt-1 text-xs text-[#8b968a]">
                        Em estoque: {formatoNumero.format(insumo.quantidadeAtual)}{" "}
                        {insumo.unidade}
                        {insumo.custoUnitario !== null &&
                          ` · custo atual ${formatoMoeda.format(insumo.custoUnitario)}/${insumo.unidade}`}
                      </p>
                    )}
                  </div>
                  <div>
                    <label
                      htmlFor={`quantidade-${linha.chave}`}
                      className="block text-sm font-medium text-[#1c2a1f]"
                    >
                      Quantidade{insumo ? ` (${NOMES_UNIDADE[insumo.unidade] ?? insumo.unidade})` : ""}
                    </label>
                    <input
                      id={`quantidade-${linha.chave}`}
                      type="text"
                      inputMode="decimal"
                      value={linha.quantidade}
                      onChange={(e) => mudarLinha(linha.chave, "quantidade", e.target.value)}
                      className={campo}
                      placeholder="Ex: 5"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`valor-${linha.chave}`}
                      className="block text-sm font-medium text-[#1c2a1f]"
                    >
                      Valor pago (R$)
                    </label>
                    <input
                      id={`valor-${linha.chave}`}
                      type="text"
                      inputMode="decimal"
                      value={linha.valor}
                      onChange={(e) => mudarLinha(linha.chave, "valor", e.target.value)}
                      className={campo}
                      placeholder="Ex: 32,50"
                    />
                    {custoUnit !== null && insumo && (
                      <p className="mt-1 text-xs font-semibold text-[#1f6f3e]">
                        = {formatoMoeda.format(custoUnit)} por {insumo.unidade}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setLinhas((atual) => [...atual, novaLinha()])}
          className="mt-3 rounded-lg border border-dashed border-[#1f6f3e] px-4 py-2 text-sm font-semibold text-[#1f6f3e] hover:bg-[#f6f4ee]"
        >
          + Adicionar outro insumo
        </button>

        <div className="mt-4">
          <label htmlFor="entrada-obs" className="block text-sm font-medium text-[#1c2a1f]">
            Observação <span className="font-normal text-[#8b968a]">(opcional)</span>
          </label>
          <input
            id="entrada-obs"
            type="text"
            value={observacao}
            onChange={(e) => setObservacao(e.target.value)}
            className={campo}
            maxLength={300}
            placeholder="Ex: pago no Pix, entrega às 10h"
          />
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-[#eceae0] pt-3">
          <span className="text-sm text-[#5b6b5c]">Total pago</span>
          <span className="text-xl font-extrabold text-[#1c2a1f]">
            {formatoMoeda.format(totalPago)}
          </span>
        </div>
        <p className="mt-1 text-xs text-[#8b968a]">
          Sem o valor pago, o estoque sobe mas o custo do insumo não muda.
        </p>

        {mensagem && (
          <div
            role="alert"
            className={
              "mt-3 rounded-lg p-3 text-sm font-medium " +
              (mensagem.tipo === "erro"
                ? "bg-[#fbeae6] text-[#8a3320]"
                : "bg-[#e7f2ea] text-[#1f6f3e]")
            }
          >
            {mensagem.texto}
          </div>
        )}

        <button
          type="submit"
          disabled={pending}
          className="mt-4 w-full rounded-lg bg-[#1f6f3e] px-4 py-3 text-lg font-bold text-white transition hover:bg-[#195c33] disabled:opacity-60"
        >
          {pending ? "Registrando..." : "Registrar entrada"}
        </button>
      </form>

      <section>
        <h2 className="text-sm font-bold uppercase tracking-wide text-[#1c2a1f]">
          Últimas entradas
        </h2>
        {erroHistorico && (
          <p className="mt-2 rounded-lg bg-[#fbeae6] p-3 text-sm text-[#8a3320]">
            {erroHistorico}
          </p>
        )}
        {!historico.length && !erroHistorico ? (
          <p className="mt-2 text-sm text-[#8b968a]">Nenhuma entrada registrada ainda.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {historico.map((e) => (
              <li
                key={e.id}
                className={
                  "rounded-xl border bg-white p-4 " +
                  (e.desfeita ? "border-[#eceae0] opacity-60" : "border-[#dcdfd2]")
                }
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-base font-bold text-[#1c2a1f]">
                    {formatoData.format(new Date(e.data))}
                    {e.fornecedor ? ` · ${e.fornecedor}` : ""}
                    {e.numeroNota ? (
                      <span className="font-normal text-[#5b6b5c]"> · nota {e.numeroNota}</span>
                    ) : null}
                  </p>
                  <p className="text-base font-extrabold text-[#1c2a1f]">
                    {e.desfeita ? (
                      <span className="text-sm font-bold text-[#b3432f]">Desfeita</span>
                    ) : (
                      formatoMoeda.format(e.valorTotal)
                    )}
                  </p>
                </div>
                <ul className="mt-1 text-sm text-[#5b6b5c]">
                  {e.itens.map((i) => (
                    <li key={i.id}>
                      {formatoNumero.format(i.quantidade)} {i.unidade} de {i.nome}
                      {i.valor !== null ? ` — ${formatoMoeda.format(i.valor)}` : ""}
                    </li>
                  ))}
                </ul>
                {e.observacao && (
                  <p className="mt-1 text-xs text-[#8b968a]">{e.observacao}</p>
                )}
                <div className="mt-2 flex items-center justify-between gap-2">
                  <p className="text-xs text-[#8b968a]">
                    {e.quem ? `Lançada por ${e.quem}` : ""}
                  </p>
                  {!e.desfeita &&
                    (desfazendo === e.id ? (
                      <span className="flex gap-3">
                        <button
                          type="button"
                          onClick={() => setDesfazendo(null)}
                          className="text-xs font-semibold text-[#5b6b5c] hover:underline"
                        >
                          Manter
                        </button>
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => desfazer(e)}
                          className="text-xs font-bold text-[#b3432f] hover:underline disabled:opacity-50"
                        >
                          Confirmar: tirar do estoque
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => desfazer(e)}
                        className="text-xs font-medium text-[#b3432f] hover:underline"
                      >
                        Desfazer entrada
                      </button>
                    ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
