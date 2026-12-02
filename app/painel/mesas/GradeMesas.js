"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { abrirMesa, definirQuantidadeMesas } from "./actions";

const formatoMoeda = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

function tempoAberta(iso, agora) {
  const minutos = Math.max(0, Math.floor((agora - new Date(iso).getTime()) / 60000));
  if (minutos < 1) return "agora";
  if (minutos < 60) return `há ${minutos} min`;
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  return `há ${horas}h${resto ? String(resto).padStart(2, "0") : ""}`;
}

export default function GradeMesas({
  mesas,
  quantidadeAtual,
  souMaster,
  abrirInicial,
  erroInicial,
  sucessoInicial,
}) {
  const router = useRouter();
  const [abrindo, setAbrindo] = useState(() =>
    abrirInicial && mesas.some((m) => m.numero === abrirInicial && !m.pedido)
      ? abrirInicial
      : null
  );
  const [cliente, setCliente] = useState("");
  const [erro, setErro] = useState(null);
  const [pending, startTransition] = useTransition();
  const enviandoRef = useRef(false);
  const [agora, setAgora] = useState(() => Date.now());

  // O relógio de "há X min" anda sozinho; os dados das mesas são
  // atualizados quando a tela volta a ficar visível (outra pessoa pode ter
  // aberto ou fechado uma mesa enquanto isso).
  useEffect(() => {
    const relogio = setInterval(() => setAgora(Date.now()), 30000);
    function aoVoltar() {
      if (document.visibilityState === "visible") {
        setAgora(Date.now());
        router.refresh();
      }
    }
    document.addEventListener("visibilitychange", aoVoltar);
    return () => {
      clearInterval(relogio);
      document.removeEventListener("visibilitychange", aoVoltar);
    };
  }, [router]);

  useEffect(() => {
    if (!abrindo) return;
    function aoTeclar(evento) {
      if (evento.key === "Escape") fecharJanela();
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [abrindo]);

  function fecharJanela() {
    setAbrindo(null);
    setCliente("");
    setErro(null);
  }

  function confirmarAbertura(evento) {
    evento.preventDefault();
    if (enviandoRef.current || pending) return;
    if (!cliente.trim()) {
      setErro("Digite o nome do cliente.");
      return;
    }
    enviandoRef.current = true;
    setErro(null);
    const numero = abrindo;
    startTransition(async () => {
      try {
        const resultado = await abrirMesa({ numero, cliente });
        if (resultado?.erro) {
          setErro(resultado.erro);
          return;
        }
        router.push(`/painel/mesas/${numero}`);
      } catch (err) {
        setErro(
          "Não foi possível abrir agora (verifique a internet): " +
            (err?.message ?? String(err))
        );
      } finally {
        enviandoRef.current = false;
      }
    });
  }

  const ocupadas = mesas.filter((m) => m.pedido);
  const totalEmAberto = ocupadas.reduce((s, m) => s + m.pedido.subtotal, 0);

  return (
    <div className="mt-5">
      {erroInicial && (
        <div role="alert" className="mb-4 rounded-xl bg-[#fbeae6] p-3 text-sm text-[#8a3320]">
          {erroInicial}
        </div>
      )}
      {sucessoInicial && (
        <div className="mb-4 rounded-xl bg-[#e7f2ea] p-3 text-sm font-medium text-[#1f6f3e]">
          {sucessoInicial}
        </div>
      )}

      {mesas.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[#5b6b5c]">
          <span>
            <strong className="text-[#1c2a1f]">{ocupadas.length}</strong> de{" "}
            {mesas.length} {mesas.length === 1 ? "mesa ocupada" : "mesas ocupadas"}
          </span>
          {ocupadas.length > 0 && (
            <span>
              <strong className="text-[#1c2a1f]">{formatoMoeda.format(totalEmAberto)}</strong>{" "}
              em contas abertas
            </span>
          )}
        </div>
      )}

      {mesas.length === 0 ? (
        <p className="rounded-xl border border-[#dcdfd2] bg-white p-4 text-sm text-[#5b6b5c]">
          {souMaster
            ? "Nenhuma mesa cadastrada ainda. Diga abaixo quantas mesas a Kina Kana tem."
            : "Nenhuma mesa cadastrada ainda. Peça ao master para cadastrar as mesas."}
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {mesas.map((mesa) =>
            mesa.pedido ? (
              <Link
                key={mesa.numero}
                href={`/painel/mesas/${mesa.numero}`}
                className="flex min-h-36 flex-col rounded-2xl border-2 border-[#f5a524] bg-[#fdf3e0] p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md"
              >
                <span className="text-2xl font-extrabold text-[#1c2a1f]">
                  Mesa {mesa.numero}
                </span>
                <span className="mt-1 truncate text-base font-semibold text-[#7a5b16]">
                  {mesa.pedido.cliente || "Sem nome"}
                </span>
                <span className="mt-auto pt-3 text-xl font-extrabold text-[#1c2a1f]">
                  {formatoMoeda.format(mesa.pedido.subtotal)}
                </span>
                <span className="text-xs text-[#7a5b16]">
                  {mesa.pedido.quantidadeItens === 0
                    ? "nenhum item"
                    : `${mesa.pedido.quantidadeItens} ${
                        mesa.pedido.quantidadeItens === 1 ? "lançamento" : "lançamentos"
                      }`}{" "}
                  · aberta {tempoAberta(mesa.pedido.abertoEm, agora)}
                </span>
              </Link>
            ) : (
              <button
                key={mesa.numero}
                type="button"
                onClick={() => {
                  setAbrindo(mesa.numero);
                  setCliente("");
                  setErro(null);
                }}
                className="flex min-h-36 flex-col rounded-2xl border-2 border-[#cfe3d5] bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-[#1f6f3e] hover:shadow-md"
              >
                <span className="text-2xl font-extrabold text-[#1c2a1f]">
                  Mesa {mesa.numero}
                </span>
                <span className="mt-1 inline-flex w-fit items-center gap-1.5 rounded-full bg-[#e7f2ea] px-2.5 py-0.5 text-xs font-bold text-[#1f6f3e]">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[#1f6f3e]" />
                  Livre
                </span>
                <span className="mt-auto pt-3 text-sm font-semibold text-[#1f6f3e]">
                  Toque para abrir
                </span>
              </button>
            )
          )}
        </div>
      )}

      {souMaster && (
        <details
          className="mt-6 rounded-xl border border-[#dcdfd2] bg-white p-4"
          open={mesas.length === 0}
        >
          <summary className="cursor-pointer text-sm font-semibold text-[#1c2a1f]">
            ⚙️ Quantidade de mesas
          </summary>
          <form action={definirQuantidadeMesas} className="mt-3 flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="quantidade-mesas" className="block text-xs font-medium text-[#1c2a1f]">
                Quantas mesas a Kina Kana tem
              </label>
              <input
                id="quantidade-mesas"
                name="quantidade"
                type="number"
                min="1"
                max="100"
                defaultValue={quantidadeAtual || 10}
                className="mt-1 w-28 rounded-lg border border-[#dcdfd2] px-3 py-2 text-base text-[#1c2a1f] outline-none focus:border-[#1f6f3e] focus:ring-1 focus:ring-[#1f6f3e]"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-[#1f6f3e] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#195c33]"
            >
              Salvar
            </button>
            <p className="w-full text-xs text-[#8b968a]">
              As mesas ficam numeradas de 1 até esse número. Só dá para diminuir
              se as mesas que vão sair estiverem livres.
            </p>
          </form>
        </details>
      )}

      {abrindo && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="titulo-abrir-mesa"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
          onClick={(e) => {
            if (e.target === e.currentTarget && !pending) fecharJanela();
          }}
        >
          <form
            onSubmit={confirmarAbertura}
            className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl"
          >
            <p
              id="titulo-abrir-mesa"
              className="text-2xl font-extrabold text-[#1c2a1f]"
            >
              Abrir Mesa {abrindo}
            </p>
            <label
              htmlFor="nome-cliente"
              className="mt-4 block text-sm font-medium text-[#1c2a1f]"
            >
              Nome do cliente
            </label>
            <input
              id="nome-cliente"
              type="text"
              autoFocus
              autoComplete="off"
              maxLength={60}
              value={cliente}
              onChange={(e) => {
                setCliente(e.target.value);
                setErro(null);
              }}
              className="mt-1 w-full rounded-lg border border-[#dcdfd2] px-3 py-2.5 text-base text-[#1c2a1f] outline-none focus:border-[#1f6f3e] focus:ring-1 focus:ring-[#1f6f3e]"
              placeholder="Ex: João"
            />
            {erro && (
              <p role="alert" className="mt-2 rounded-lg bg-[#fbeae6] p-2 text-sm text-[#8a3320]">
                {erro}
              </p>
            )}
            <button
              type="submit"
              disabled={pending}
              className="mt-4 w-full rounded-xl bg-[#1f6f3e] px-4 py-3 text-lg font-bold text-white transition hover:bg-[#195c33] disabled:opacity-60"
            >
              {pending ? "Abrindo..." : "Abrir mesa"}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={fecharJanela}
              className="mt-2 w-full rounded-xl border border-[#dcdfd2] px-4 py-2.5 text-sm font-semibold text-[#1c2a1f] hover:bg-[#f6f4ee]"
            >
              Voltar
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
