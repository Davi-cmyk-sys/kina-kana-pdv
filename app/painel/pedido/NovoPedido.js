"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { criarPedido } from "./actions";
import {
  lancarItensMesa,
  removerItemMesa,
  fecharMesa,
  cancelarMesa,
} from "../mesas/actions";
import { formatarRecibo, imprimirLinhas } from "@/lib/impressora";
import { FORMAS_PAGAMENTO, nomeDaForma } from "@/lib/formasPagamento";
import { normalizarNome } from "@/lib/nomes";

function reciboEmTexto(linhas) {
  return linhas.map((l) => l.texto).join("\n");
}

const formatoMoeda = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

const campoClasse =
  "mt-1 w-full rounded-lg border border-[#dcdfd2] px-3 py-2 text-sm text-[#1c2a1f] outline-none focus:border-[#1f6f3e] focus:ring-1 focus:ring-[#1f6f3e]";

function temFotoReal(imagem) {
  return typeof imagem === "string" && imagem.startsWith("http");
}

// Foto grande no topo do cartão do produto/combo; sem foto, mostra o emoji
// no mesmo tamanho para os cartões ficarem alinhados.
function FotoDoCartao({ imagem, nome, emojiPadrao }) {
  if (temFotoReal(imagem)) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={imagem}
        alt={nome}
        className="aspect-[4/3] w-full rounded-lg object-cover"
      />
    );
  }
  return (
    <span className="flex aspect-[4/3] w-full items-center justify-center rounded-lg bg-[#f6f4ee] text-5xl">
      {imagem || emojiPadrao}
    </span>
  );
}

function subtotalDoItem(item) {
  const totalAdicionais = item.adicionaisSelecionados.reduce(
    (soma, a) => soma + a.preco,
    0
  );
  return item.preco * item.quantidade + totalAdicionais;
}

// Itens do recibo a partir do carrinho (venda rápida) ou do que já foi
// lançado na mesa.
function itensDoRecibo(itens) {
  return itens.map((item) =>
    item.precoUnitario !== undefined
      ? {
          nome: item.nome,
          quantidade: item.quantidade,
          precoTotal: item.precoUnitario * item.quantidade,
          escolhas: item.escolhas,
          adicionais: item.adicionais,
        }
      : {
          nome: item.nome,
          quantidade: item.quantidade,
          precoTotal: item.preco * item.quantidade,
          escolhas: item.escolhas?.map((e) => e.produtoNome).filter(Boolean),
          adicionais: item.adicionaisSelecionados,
        }
  );
}

// "mesa" só vem preenchido na tela de uma mesa aberta: aí o carrinho vira
// "novos itens" (lançados na mesa) e a cobrança é sobre o que já está na mesa.
export default function NovoPedido({
  categorias,
  produtos,
  combos,
  adicionais,
  mesa = null,
}) {
  const router = useRouter();
  const modoMesa = Boolean(mesa);
  const abas = useMemo(() => {
    const listaAbas = categorias.map((c) => ({
      chave: String(c.id),
      rotulo: `${c.icone ? c.icone + " " : ""}${c.nome}`,
    }));
    if (combos.length) {
      listaAbas.push({ chave: "combos", rotulo: "🍱 Combos" });
    }
    return listaAbas;
  }, [categorias, combos]);

  const [abaAtiva, setAbaAtiva] = useState(abas[0]?.chave ?? null);
  const [carrinho, setCarrinho] = useState([]);
  const [resolvendoCombo, setResolvendoCombo] = useState(null); // { combo, respostas }
  const [mensagem, setMensagem] = useState(null);
  const [pending, startTransition] = useTransition();
  const [ultimoRecibo, setUltimoRecibo] = useState(null);
  const [imprimindo, setImprimindo] = useState(false);

  // ---------- desconto ----------
  // Agora é livre: qualquer vendedor aplica direto, sem senha de
  // gerente. O master recebe um aviso sempre que um pedido sai com
  // desconto (ver app/painel/pedido/actions.js).
  const [descontoValorTexto, setDescontoValorTexto] = useState("");
  const [descontoMotivo, setDescontoMotivo] = useState("");
  const [descontoAplicado, setDescontoAplicado] = useState(null); // {valor, motivo}
  const [erroDesconto, setErroDesconto] = useState(null);

  // ---------- pagamento ----------
  const [formaPagamento, setFormaPagamento] = useState("dinheiro");
  const [recebidoTexto, setRecebidoTexto] = useState("");
  // Pagamento dividido em 2 formas: digita o valor da 1ª, a 2ª fica com o
  // restante.
  const [dividir, setDividir] = useState(false);
  const [segundaForma, setSegundaForma] = useState("pix_maquineta");
  const [valorPrimeiraTexto, setValorPrimeiraTexto] = useState("");

  // ---------- confirmação do pedido ----------
  // Depois de finalizar, abre uma janela no meio da tela com o número do
  // pedido e o troco (antes a mensagem ficava lá embaixo, fora da vista).
  const [confirmacao, setConfirmacao] = useState(null);
  const [avisoImpressao, setAvisoImpressao] = useState(null);
  // Trava contra dois toques seguidos no "Finalizar" (pedido duplicado).
  const enviandoRef = useRef(false);
  const carrinhoRef = useRef(null);
  const buscaRef = useRef(null);
  const [carrinhoVisivel, setCarrinhoVisivel] = useState(false);

  // ---------- só na mesa ----------
  const [fechandoConta, setFechandoConta] = useState(false);
  const [confirmandoRemocao, setConfirmandoRemocao] = useState(null); // id do item
  const [cancelandoMesa, setCancelandoMesa] = useState(false);
  const [motivoCancelamento, setMotivoCancelamento] = useState("");

  // ---------- busca por código ou nome ----------
  const [busca, setBusca] = useState("");
  const termoBusca = normalizarNome(busca);
  const resultadosBusca = useMemo(() => {
    if (!termoBusca) return [];
    return produtos.filter(
      (p) =>
        (p.codigo ?? "").toLowerCase().startsWith(termoBusca) ||
        normalizarNome(p.nome).includes(termoBusca)
    );
  }, [produtos, termoBusca]);

  function aoTeclarNaBusca(evento) {
    if (evento.key !== "Enter") return;
    evento.preventDefault();
    // Código exato (ex: 0002) ou um único resultado: já põe no carrinho.
    const exato = produtos.find(
      (p) => (p.codigo ?? "").toLowerCase() === termoBusca
    );
    const escolhido =
      exato ?? (resultadosBusca.length === 1 ? resultadosBusca[0] : null);
    if (escolhido) {
      adicionarProduto(escolhido);
      setBusca("");
    }
  }

  const produtosDaCategoria = useMemo(
    () =>
      abaAtiva && abaAtiva !== "combos"
        ? produtos.filter((p) => p.categoria_id === Number(abaAtiva))
        : [],
    [produtos, abaAtiva]
  );

  const produtosNaTela = termoBusca ? resultadosBusca : produtosDaCategoria;

  function adicionarProduto(produto) {
    setMensagem(null);
    const chave = `produto-${produto.id}`;
    setCarrinho((atual) => {
      const existente = atual.find((i) => i.chave === chave);
      if (existente) {
        return atual.map((i) =>
          i.chave === chave ? { ...i, quantidade: i.quantidade + 1 } : i
        );
      }
      return [
        ...atual,
        {
          chave,
          tipo: "produto",
          produtoId: produto.id,
          nome: produto.nome,
          preco: produto.preco,
          quantidade: 1,
          adicionaisSelecionados: [],
        },
      ];
    });
  }

  function clicarCombo(combo) {
    setMensagem(null);
    const precisaEscolha = combo.itens.some((i) => i.categoriaId);
    if (!precisaEscolha) {
      adicionarComboAoCarrinho(combo, []);
      return;
    }
    setResolvendoCombo({ combo, respostas: {} });
  }

  function adicionarComboAoCarrinho(combo, escolhas) {
    setCarrinho((atual) => [
      ...atual,
      {
        chave: `combo-${combo.id}-${Date.now()}-${Math.random()}`,
        tipo: "combo",
        comboId: combo.id,
        nome: combo.nome,
        preco: combo.preco,
        quantidade: 1,
        adicionaisSelecionados: [],
        escolhas,
      },
    ]);
  }

  function confirmarEscolhasCombo() {
    const { combo, respostas } = resolvendoCombo;
    const escolhas = combo.itens
      .filter((i) => i.categoriaId)
      .map((i) => {
        const produtoId = Number(respostas[i.id]);
        const produto = produtos.find((p) => p.id === produtoId);
        return {
          itemComboId: i.id,
          categoriaId: i.categoriaId,
          categoriaNome: i.categoriaNome,
          produtoId,
          produtoNome: produto?.nome ?? null,
        };
      });
    adicionarComboAoCarrinho(combo, escolhas);
    setResolvendoCombo(null);
  }

  const faltamEscolhas =
    resolvendoCombo &&
    resolvendoCombo.combo.itens
      .filter((i) => i.categoriaId)
      .some((i) => !resolvendoCombo.respostas[i.id]);

  function alterarQuantidade(chave, delta) {
    setCarrinho((atual) =>
      atual
        .map((i) =>
          i.chave === chave ? { ...i, quantidade: i.quantidade + delta } : i
        )
        .filter((i) => i.quantidade > 0)
    );
  }

  function alternarAdicional(chave, adicional) {
    setCarrinho((atual) =>
      atual.map((i) => {
        if (i.chave !== chave) return i;
        const jaTem = i.adicionaisSelecionados.some(
          (a) => a.id === adicional.id
        );
        return {
          ...i,
          adicionaisSelecionados: jaTem
            ? i.adicionaisSelecionados.filter((a) => a.id !== adicional.id)
            : [
                ...i.adicionaisSelecionados,
                {
                  id: adicional.id,
                  nome: adicional.nome,
                  preco: adicional.preco,
                },
              ],
        };
      })
    );
  }

  const subtotalGeral = carrinho.reduce(
    (soma, item) => soma + subtotalDoItem(item),
    0
  );
  // Na mesa, a cobrança é sobre o que já foi lançado (o carrinho são só os
  // itens novos, que ainda vão ser lançados).
  const baseCobranca = modoMesa ? mesa.subtotal : subtotalGeral;
  const total = Math.max(baseCobranca - (descontoAplicado?.valor ?? 0), 0);
  const mostrarCobranca = !modoMesa || (fechandoConta && !carrinho.length);

  function aplicarDesconto() {
    setErroDesconto(null);
    const valor = Number(descontoValorTexto.replace(",", "."));
    if (!valor || valor <= 0) {
      setErroDesconto("Digite um valor de desconto maior que zero.");
      return;
    }
    if (valor > baseCobranca) {
      setErroDesconto("O desconto não pode ser maior que o subtotal.");
      return;
    }
    setDescontoAplicado({ valor, motivo: descontoMotivo });
  }

  function removerDesconto() {
    setDescontoAplicado(null);
    setDescontoValorTexto("");
    setDescontoMotivo("");
    setErroDesconto(null);
  }

  const centavos = (valor) => Math.round(valor * 100) / 100;
  const valorPrimeira = Number(valorPrimeiraTexto.replace(",", "."));
  const partesPagamento = dividir
    ? [
        { forma: formaPagamento, valor: centavos(valorPrimeira) },
        { forma: segundaForma, valor: centavos(total - valorPrimeira) },
      ]
    : [{ forma: formaPagamento, valor: total }];
  const erroDivisao = !dividir
    ? null
    : !valorPrimeiraTexto.trim() || Number.isNaN(valorPrimeira) || valorPrimeira <= 0
    ? `Digite quanto vai ser pago em ${nomeDaForma(formaPagamento)}.`
    : valorPrimeira >= total
    ? "Esse valor já cobre o total. Para dividir, digite um valor menor que o total."
    : null;

  // Troco só sobre a parte paga em dinheiro.
  const parteDinheiro =
    partesPagamento.find((p) => p.forma === "dinheiro")?.valor ?? 0;
  const recebido = Number(recebidoTexto.replace(",", "."));
  const trocoPrevisto =
    parteDinheiro > 0 && recebido > parteDinheiro ? recebido - parteDinheiro : 0;

  function outraForma(diferenteDe) {
    return FORMAS_PAGAMENTO.find((f) => f.valor !== diferenteDe).valor;
  }

  function escolherForma(valor) {
    setFormaPagamento(valor);
    setMensagem(null);
    if (valor === segundaForma) {
      setSegundaForma(outraForma(valor));
    }
  }

  function ligarDivisao() {
    setDividir(true);
    setValorPrimeiraTexto("");
    setMensagem(null);
    if (segundaForma === formaPagamento) {
      setSegundaForma(outraForma(formaPagamento));
    }
  }

  function desligarDivisao() {
    setDividir(false);
    setValorPrimeiraTexto("");
    setMensagem(null);
  }

  const quantidadeItens = carrinho.reduce((soma, i) => soma + i.quantidade, 0);

  // Barra do carrinho no celular: some quando o próprio carrinho está na tela.
  useEffect(() => {
    const alvo = carrinhoRef.current;
    if (!alvo || typeof IntersectionObserver === "undefined") return;
    const observador = new IntersectionObserver(
      ([entrada]) => setCarrinhoVisivel(entrada.isIntersecting),
      { threshold: 0.15 }
    );
    observador.observe(alvo);
    return () => observador.disconnect();
  }, []);

  // Esc fecha a confirmação (igual a tocar em "Novo pedido").
  useEffect(() => {
    if (!confirmacao) return;
    function aoTeclar(evento) {
      if (evento.key === "Escape") novoPedido();
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [confirmacao]);

  function lancarNaMesa() {
    if (enviandoRef.current || pending || !carrinho.length || !modoMesa) return;
    enviandoRef.current = true;
    setMensagem(null);
    const itensEnviados = carrinho;
    const unidades = itensEnviados.reduce((s, i) => s + i.quantidade, 0);
    startTransition(async () => {
      try {
        const resultado = await lancarItensMesa({
          pedidoId: mesa.pedidoId,
          numeroMesa: mesa.numero,
          itens: itensEnviados,
        });
        if (resultado?.erro) {
          setMensagem({ tipo: "erro", texto: resultado.erro });
          return;
        }
        setCarrinho([]);
        setFechandoConta(false);
        setMensagem({
          tipo: "sucesso",
          texto: `✓ ${unidades} ${unidades === 1 ? "item lançado" : "itens lançados"} na Mesa ${mesa.numero}.`,
        });
      } catch (err) {
        setMensagem({
          tipo: "erro",
          texto:
            "Não foi possível lançar agora (verifique a internet) e tente de novo: " +
            (err?.message ?? String(err)),
        });
      } finally {
        enviandoRef.current = false;
      }
    });
  }

  function removerDaMesa(item) {
    if (enviandoRef.current || pending) return;
    if (confirmandoRemocao !== item.id) {
      setConfirmandoRemocao(item.id);
      return;
    }
    enviandoRef.current = true;
    setMensagem(null);
    startTransition(async () => {
      try {
        const resultado = await removerItemMesa({
          itemId: item.id,
          numeroMesa: mesa.numero,
        });
        if (resultado?.erro) {
          setMensagem({ tipo: "erro", texto: resultado.erro });
          return;
        }
        setConfirmandoRemocao(null);
        removerDesconto();
        setMensagem({ tipo: "sucesso", texto: `${item.nome} removido da mesa.` });
      } catch (err) {
        setMensagem({
          tipo: "erro",
          texto: "Não foi possível remover agora: " + (err?.message ?? String(err)),
        });
      } finally {
        enviandoRef.current = false;
      }
    });
  }

  function confirmarCancelamentoMesa() {
    if (enviandoRef.current || pending) return;
    if (mesa.itens.length > 0 && !motivoCancelamento.trim()) {
      setMensagem({ tipo: "erro", texto: "Diga o motivo do cancelamento." });
      return;
    }
    enviandoRef.current = true;
    setMensagem(null);
    startTransition(async () => {
      try {
        const resultado = await cancelarMesa({
          pedidoId: mesa.pedidoId,
          numeroMesa: mesa.numero,
          motivo: motivoCancelamento,
        });
        if (resultado?.erro) {
          setMensagem({ tipo: "erro", texto: resultado.erro });
          return;
        }
        router.push(
          "/painel/mesas?sucesso=" +
            encodeURIComponent(`Mesa ${mesa.numero} cancelada.`)
        );
      } catch (err) {
        setMensagem({
          tipo: "erro",
          texto: "Não foi possível cancelar agora: " + (err?.message ?? String(err)),
        });
      } finally {
        enviandoRef.current = false;
      }
    });
  }

  async function imprimirContaDaMesa() {
    if (!modoMesa) return;
    setImprimindo(true);
    setMensagem(null);
    try {
      await imprimirLinhas(
        formatarRecibo({
          numeroSenha: mesa.numeroSenha,
          dataHora: new Date().toISOString(),
          itens: itensDoRecibo(mesa.itens),
          subtotal: mesa.subtotal,
          desconto: 0,
          total: mesa.subtotal,
          mesa: { numero: mesa.numero, cliente: mesa.cliente },
          contaParcial: true,
        })
      );
      setMensagem({ tipo: "sucesso", texto: "Conta enviada para a impressora." });
    } catch (err) {
      setMensagem({
        tipo: "erro",
        texto: "Erro ao imprimir: " + (err?.message ?? String(err)),
      });
    } finally {
      setImprimindo(false);
    }
  }

  function finalizar() {
    if (enviandoRef.current || pending) return;
    if (modoMesa ? carrinho.length > 0 || !mesa.itens.length : !carrinho.length) {
      return;
    }
    if (erroDivisao) {
      setMensagem({ tipo: "erro", texto: erroDivisao });
      return;
    }
    enviandoRef.current = true;
    setMensagem(null);

    const itensEnviados = modoMesa ? mesa.itens : carrinho;
    const descontoEnviado = descontoAplicado;
    const partesEnviadas = partesPagamento;
    const subtotalEnviado = baseCobranca;
    const totalEnviado = total;
    const pagamentoEnviado = {
      formas: partesEnviadas.map((p) => ({ forma: p.forma, valor: p.valor })),
      recebido: recebidoTexto || null,
    };

    startTransition(async () => {
      try {
        const resultado = modoMesa
          ? await fecharMesa({
              pedidoId: mesa.pedidoId,
              desconto: descontoEnviado,
              pagamento: pagamentoEnviado,
            })
          : await criarPedido({
              itens: itensEnviados,
              desconto: descontoEnviado,
              pagamento: pagamentoEnviado,
            });
        if (resultado?.erro) {
          setMensagem({ tipo: "erro", texto: resultado.erro });
          return;
        }
        const recibo = {
          numeroSenha: resultado.numeroSenha,
          dataHora: new Date().toISOString(),
          itens: itensDoRecibo(itensEnviados),
          subtotal: resultado.subtotal ?? subtotalEnviado,
          desconto: descontoEnviado?.valor ?? 0,
          total: resultado.total ?? totalEnviado,
          formaPagamento: partesEnviadas[0].forma,
          pagamentos: resultado.pagamentos ?? partesEnviadas,
          troco: resultado.troco ?? 0,
          mesa: modoMesa ? { numero: mesa.numero, cliente: mesa.cliente } : undefined,
        };
        setUltimoRecibo(recibo);
        setAvisoImpressao(null);
        setConfirmacao(recibo);
        setCarrinho([]);
        removerDesconto();
        setRecebidoTexto("");
        setDividir(false);
        setValorPrimeiraTexto("");
      } catch (err) {
        setMensagem({
          tipo: "erro",
          texto:
            "Não foi possível finalizar agora (verifique a internet) e tente de novo: " +
            (err?.message ?? String(err)),
        });
      } finally {
        enviandoRef.current = false;
      }
    });
  }

  function novoPedido() {
    if (modoMesa) {
      router.push("/painel/mesas");
      return;
    }
    setConfirmacao(null);
    setAvisoImpressao(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
    buscaRef.current?.focus({ preventScroll: true });
  }

  async function imprimirComprovante() {
    if (!ultimoRecibo) return;
    setImprimindo(true);
    setAvisoImpressao(null);
    try {
      await imprimirLinhas(formatarRecibo(ultimoRecibo));
      setAvisoImpressao({ tipo: "sucesso", texto: "Comprovante enviado para a impressora." });
    } catch (err) {
      setAvisoImpressao({
        tipo: "erro",
        texto: "Erro ao imprimir: " + (err?.message ?? String(err)),
      });
    } finally {
      setImprimindo(false);
    }
  }

  return (
    <div className="mt-6 grid gap-6 pb-24 lg:grid-cols-[1fr_340px] lg:pb-0">
      {/* Categorias, produtos e combos */}
      <div>
        {!abas.length ? (
          <p className="rounded-xl border border-[#dcdfd2] bg-white p-4 text-sm text-[#8b968a]">
            Nenhuma categoria cadastrada ainda. Cadastre o cardápio primeiro
            em "Cardápio (categorias e produtos)".
          </p>
        ) : (
          <>
            <input
              ref={buscaRef}
              type="search"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              onKeyDown={aoTeclarNaBusca}
              className="mb-3 w-full rounded-lg border border-[#dcdfd2] bg-white px-3 py-2.5 text-base text-[#1c2a1f] outline-none focus:border-[#1f6f3e] focus:ring-1 focus:ring-[#1f6f3e]"
              placeholder="Buscar por código ou nome (ex: 0002) e Enter"
              aria-label="Buscar produto por código ou nome"
            />
            <div className="flex flex-wrap gap-2">
              {abas.map((aba) => (
                <button
                  key={aba.chave}
                  type="button"
                  onClick={() => {
                    setAbaAtiva(aba.chave);
                    setBusca("");
                  }}
                  className={
                    "rounded-full px-4 py-2 text-sm font-semibold transition " +
                    (abaAtiva === aba.chave
                      ? "bg-[#1f6f3e] text-white"
                      : "bg-white text-[#1c2a1f] border border-[#dcdfd2] hover:bg-[#f6f4ee]")
                  }
                >
                  {aba.rotulo}
                </button>
              ))}
            </div>

            {abaAtiva === "combos" && !termoBusca ? (
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {combos.map((combo) => (
                  <button
                    key={combo.id}
                    type="button"
                    onClick={() => clicarCombo(combo)}
                    className="flex flex-col items-start rounded-xl border border-[#dcdfd2] bg-white p-3 text-left transition hover:border-[#1f6f3e] hover:shadow-sm"
                  >
                    <FotoDoCartao
                      imagem={combo.imagem}
                      nome={combo.nome}
                      emojiPadrao="🍱"
                    />
                    <span className="mt-2 text-base font-bold leading-tight text-[#1c2a1f]">
                      {combo.nome}
                    </span>
                    <span className="mt-1 text-base font-bold text-[#1f6f3e]">
                      {formatoMoeda.format(combo.preco)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {!produtosNaTela.length ? (
                  <p className="col-span-full text-sm text-[#8b968a]">
                    {termoBusca
                      ? "Nenhum produto com esse código ou nome."
                      : "Nenhum produto nessa categoria."}
                  </p>
                ) : (
                  produtosNaTela.map((produto) => (
                    <button
                      key={produto.id}
                      type="button"
                      onClick={() => adicionarProduto(produto)}
                      className="flex flex-col items-start rounded-xl border border-[#dcdfd2] bg-white p-3 text-left transition hover:border-[#1f6f3e] hover:shadow-sm"
                    >
                      <FotoDoCartao
                        imagem={produto.imagem}
                        nome={produto.nome}
                        emojiPadrao="🍽️"
                      />
                      <span className="mt-2 font-mono text-xs font-semibold text-[#5b6b5c]">
                        {produto.codigo}
                      </span>
                      <span className="text-base font-bold leading-tight text-[#1c2a1f]">
                        {produto.nome}
                      </span>
                      {produto.descricao && (
                        <span className="mt-0.5 text-sm leading-tight text-[#5b6b5c]">
                          {produto.descricao}
                        </span>
                      )}
                      <span className="mt-1 text-base font-bold text-[#1f6f3e]">
                        {formatoMoeda.format(produto.preco)}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}

            {/* Resolver escolhas de um combo */}
            {resolvendoCombo && (
              <div className="mt-4 rounded-xl border-2 border-[#1f6f3e] bg-[#f6f4ee] p-4">
                <p className="text-sm font-bold text-[#1c2a1f]">
                  Escolhas do combo "{resolvendoCombo.combo.nome}"
                </p>
                <div className="mt-2 space-y-2">
                  {resolvendoCombo.combo.itens
                    .filter((i) => i.categoriaId)
                    .map((item) => (
                      <div key={item.id}>
                        <label className="block text-xs font-medium text-[#1c2a1f]">
                          {item.rotulo ||
                            `Escolha em "${item.categoriaIcone ? item.categoriaIcone + " " : ""}${item.categoriaNome}"`}
                        </label>
                        <select
                          className={campoClasse}
                          value={resolvendoCombo.respostas[item.id] ?? ""}
                          onChange={(e) =>
                            setResolvendoCombo((atual) => ({
                              ...atual,
                              respostas: {
                                ...atual.respostas,
                                [item.id]: e.target.value,
                              },
                            }))
                          }
                        >
                          <option value="">Selecione...</option>
                          {produtos
                            .filter((p) => p.categoria_id === item.categoriaId)
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.nome}
                              </option>
                            ))}
                        </select>
                      </div>
                    ))}
                </div>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    disabled={faltamEscolhas}
                    onClick={confirmarEscolhasCombo}
                    className="rounded-lg bg-[#1f6f3e] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#195c33] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Adicionar ao carrinho
                  </button>
                  <button
                    type="button"
                    onClick={() => setResolvendoCombo(null)}
                    className="rounded-lg border border-[#dcdfd2] px-4 py-2 text-sm font-semibold text-[#1c2a1f] hover:bg-white"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Carrinho */}
      <div
        ref={carrinhoRef}
        className="h-fit scroll-mt-32 rounded-2xl border border-[#dcdfd2] bg-white p-4 shadow-sm lg:sticky lg:top-6"
      >
        <h2 className="text-sm font-bold uppercase tracking-wide text-[#1c2a1f]">
          {modoMesa ? `Mesa ${mesa.numero} · ${mesa.cliente}` : "Pedido atual"}
        </h2>

        {modoMesa && (
          <div className="mt-3 rounded-xl bg-[#fdf3e0] p-3">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wide text-[#7a5b16]">
                Já na mesa
              </p>
              <p className="text-base font-extrabold text-[#1c2a1f]">
                {formatoMoeda.format(mesa.subtotal)}
              </p>
            </div>
            {!mesa.itens.length ? (
              <p className="mt-1 text-sm text-[#7a5b16]">
                Nada lançado ainda.
              </p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {mesa.itens.map((item) => (
                  <li key={item.id} className="text-sm text-[#1c2a1f]">
                    <div className="flex items-start justify-between gap-2">
                      <span className="flex-1">
                        <strong>{item.quantidade}×</strong> {item.nome}
                        {item.escolhas?.length > 0 && (
                          <span className="block text-xs text-[#7a5b16]">
                            {item.escolhas.join(", ")}
                          </span>
                        )}
                        {item.adicionais?.length > 0 && (
                          <span className="block text-xs text-[#7a5b16]">
                            + {item.adicionais.map((a) => a.nome).join(", ")}
                          </span>
                        )}
                      </span>
                      <span className="whitespace-nowrap font-semibold">
                        {formatoMoeda.format(item.subtotal)}
                      </span>
                    </div>
                    {!fechandoConta && (
                      <div className="mt-0.5 flex justify-end gap-2">
                        {confirmandoRemocao === item.id ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setConfirmandoRemocao(null)}
                              className="text-xs font-semibold text-[#5b6b5c] hover:underline"
                            >
                              Manter
                            </button>
                            <button
                              type="button"
                              disabled={pending}
                              onClick={() => removerDaMesa(item)}
                              className="text-xs font-bold text-[#b3432f] hover:underline disabled:opacity-50"
                            >
                              Confirmar remoção
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => removerDaMesa(item)}
                            className="text-xs font-medium text-[#b3432f] hover:underline"
                          >
                            Remover
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {modoMesa && (
          <p className="mt-4 text-xs font-bold uppercase tracking-wide text-[#1c2a1f]">
            Novos itens
          </p>
        )}

        {!modoMesa && ultimoRecibo && !confirmacao && (
          <button
            type="button"
            onClick={() => setConfirmacao(ultimoRecibo)}
            className="mt-2 w-full rounded-lg bg-[#e7f2ea] px-3 py-2 text-left text-xs font-semibold text-[#1f6f3e] transition hover:bg-[#d8eadd]"
          >
            ✓ Último pedido: nº {ultimoRecibo.numeroSenha} — ver / imprimir
          </button>
        )}

        {!carrinho.length ? (
          <p className={modoMesa ? "mt-1 text-sm text-[#8b968a]" : "mt-3 text-sm text-[#8b968a]"}>
            {modoMesa
              ? "Toque nos produtos para lançar mais itens nesta mesa."
              : "Clique em um produto ou combo para adicionar aqui."}
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            {carrinho.map((item) => (
              <div
                key={item.chave}
                className="border-b border-[#eceae0] pb-2 text-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex-1">
                    <p className="text-base font-bold text-[#1c2a1f]">
                      {item.nome}
                    </p>
                    {item.escolhas?.length > 0 && (
                      <p className="text-xs text-[#8b968a]">
                        {item.escolhas.map((e) => e.produtoNome).join(", ")}
                      </p>
                    )}
                    <p className="text-sm text-[#8b968a]">
                      {formatoMoeda.format(item.preco)} cada
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => alterarQuantidade(item.chave, -1)}
                      className="h-7 w-7 rounded-full border border-[#dcdfd2] text-base text-[#1c2a1f] hover:bg-[#f6f4ee]"
                    >
                      −
                    </button>
                    <span className="w-6 text-center text-base font-bold text-[#1c2a1f]">
                      {item.quantidade}
                    </span>
                    <button
                      type="button"
                      onClick={() => alterarQuantidade(item.chave, 1)}
                      className="h-7 w-7 rounded-full border border-[#dcdfd2] text-base text-[#1c2a1f] hover:bg-[#f6f4ee]"
                    >
                      +
                    </button>
                  </div>
                </div>

                {adicionais.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {adicionais.map((a) => {
                      const selecionado = item.adicionaisSelecionados.some(
                        (x) => x.id === a.id
                      );
                      return (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => alternarAdicional(item.chave, a)}
                          className={
                            "rounded-full border px-2 py-0.5 text-xs transition " +
                            (selecionado
                              ? "border-[#1f6f3e] bg-[#e7f2ea] text-[#1f6f3e] font-semibold"
                              : "border-[#dcdfd2] text-[#5b6b5c] hover:bg-[#f6f4ee]")
                          }
                        >
                          {a.nome} +{formatoMoeda.format(a.preco)}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {mostrarCobranca && (
          <>
        {/* Desconto — livre, sem senha de gerente. O master é avisado
            depois de qualquer pedido com desconto. */}
        <details className="mt-4 rounded-lg border border-[#dcdfd2] p-3">
          <summary className="cursor-pointer text-xs font-semibold text-[#1c2a1f]">
            Desconto {descontoAplicado ? "✓ aplicado" : ""}
          </summary>

          {descontoAplicado ? (
            <div className="mt-2 space-y-2">
              <p className="text-xs text-[#1f6f3e]">
                Desconto de {formatoMoeda.format(descontoAplicado.valor)}{" "}
                aplicado.
                {descontoAplicado.motivo ? ` Motivo: ${descontoAplicado.motivo}.` : ""}
              </p>
              <button
                type="button"
                onClick={removerDesconto}
                className="text-xs font-medium text-[#b3432f] hover:underline"
              >
                Remover desconto
              </button>
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              {erroDesconto && (
                <div className="rounded-lg bg-[#fbeae6] p-2 text-xs text-[#8a3320]">
                  {erroDesconto}
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-[#1c2a1f]">
                  Valor do desconto (R$)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={descontoValorTexto}
                  onChange={(e) => setDescontoValorTexto(e.target.value)}
                  className={campoClasse}
                  placeholder="5,00"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#1c2a1f]">
                  Motivo (opcional)
                </label>
                <input
                  type="text"
                  value={descontoMotivo}
                  onChange={(e) => setDescontoMotivo(e.target.value)}
                  className={campoClasse}
                  placeholder="Ex: cliente fidelidade"
                />
              </div>
              <p className="text-xs text-[#8b968a]">
                O master recebe um aviso de todo pedido com desconto.
              </p>
              <button
                type="button"
                onClick={aplicarDesconto}
                className="w-full rounded-lg border border-[#1f6f3e] px-3 py-1.5 text-xs font-semibold text-[#1f6f3e] transition hover:bg-[#f6f4ee]"
              >
                Aplicar desconto
              </button>
            </div>
          )}
        </details>

        <div className="mt-4 space-y-1 text-sm">
          <div className="flex items-center justify-between text-[#5b6b5c]">
            <span>Subtotal</span>
            <span>{formatoMoeda.format(baseCobranca)}</span>
          </div>
          {descontoAplicado && (
            <div className="flex items-center justify-between text-[#b3432f]">
              <span>Desconto</span>
              <span>− {formatoMoeda.format(descontoAplicado.valor)}</span>
            </div>
          )}
          <div className="flex items-center justify-between text-lg font-bold text-[#1c2a1f]">
            <span>Total</span>
            <span>{formatoMoeda.format(total)}</span>
          </div>
        </div>

        {/* Pagamento — uma forma ou dividido em duas */}
        <div className="mt-4 rounded-lg border border-[#dcdfd2] p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-[#1c2a1f]">
              {dividir ? "1ª forma de pagamento" : "Forma de pagamento"}
            </p>
            {!dividir ? (
              <button
                type="button"
                onClick={ligarDivisao}
                className="text-xs font-semibold text-[#1f6f3e] hover:underline"
              >
                ➗ Dividir em 2 formas
              </button>
            ) : (
              <button
                type="button"
                onClick={desligarDivisao}
                className="text-xs font-semibold text-[#b3432f] hover:underline"
              >
                ✕ Pagar com 1 forma
              </button>
            )}
          </div>
          <div
            role="radiogroup"
            aria-label={dividir ? "1ª forma de pagamento" : "Forma de pagamento"}
            className="mt-2 grid gap-1.5"
          >
            {FORMAS_PAGAMENTO.map((f) => {
              const ativa = formaPagamento === f.valor;
              return (
                <button
                  key={f.valor}
                  type="button"
                  role="radio"
                  aria-checked={ativa}
                  onClick={() => escolherForma(f.valor)}
                  className={
                    "rounded-lg border px-3 py-2 text-left text-sm font-semibold transition " +
                    (ativa
                      ? "border-[#1f6f3e] bg-[#1f6f3e] text-white"
                      : "border-[#dcdfd2] bg-white text-[#1c2a1f] hover:bg-[#f6f4ee]")
                  }
                >
                  {f.rotulo}
                </button>
              );
            })}
          </div>

          {dividir && (
            <div className="mt-3 space-y-3 border-t border-[#eceae0] pt-3">
              <div>
                <label
                  htmlFor="valor-primeira-forma"
                  className="block text-xs font-medium text-[#1c2a1f]"
                >
                  Quanto vai em {nomeDaForma(formaPagamento)} (R$)
                </label>
                <input
                  id="valor-primeira-forma"
                  type="text"
                  inputMode="decimal"
                  value={valorPrimeiraTexto}
                  onChange={(e) => {
                    setValorPrimeiraTexto(e.target.value);
                    setMensagem(null);
                  }}
                  className={campoClasse + " text-base"}
                  placeholder="Ex: 10,00"
                />
                {valorPrimeiraTexto.trim() && erroDivisao && (
                  <p className="mt-1 text-xs font-semibold text-[#b3432f]">
                    {erroDivisao}
                  </p>
                )}
              </div>
              <div>
                <p className="text-xs font-semibold text-[#1c2a1f]">
                  2ª forma — restante:{" "}
                  <span className="text-[#1f6f3e]">
                    {formatoMoeda.format(
                      !erroDivisao ? centavos(total - valorPrimeira) : total
                    )}
                  </span>
                </p>
                <div
                  role="radiogroup"
                  aria-label="2ª forma de pagamento"
                  className="mt-2 grid gap-1.5"
                >
                  {FORMAS_PAGAMENTO.filter((f) => f.valor !== formaPagamento).map(
                    (f) => {
                      const ativa = segundaForma === f.valor;
                      return (
                        <button
                          key={f.valor}
                          type="button"
                          role="radio"
                          aria-checked={ativa}
                          onClick={() => setSegundaForma(f.valor)}
                          className={
                            "rounded-lg border px-3 py-2 text-left text-sm font-semibold transition " +
                            (ativa
                              ? "border-[#1f6f3e] bg-[#1f6f3e] text-white"
                              : "border-[#dcdfd2] bg-white text-[#1c2a1f] hover:bg-[#f6f4ee]")
                          }
                        >
                          {f.rotulo}
                        </button>
                      );
                    }
                  )}
                </div>
              </div>
            </div>
          )}

          {parteDinheiro > 0 && (
            <div className="mt-3">
              <label
                htmlFor="valor-recebido"
                className="block text-xs font-medium text-[#1c2a1f]"
              >
                Valor recebido em dinheiro (opcional, pra calcular o troco)
              </label>
              <input
                id="valor-recebido"
                type="text"
                inputMode="decimal"
                value={recebidoTexto}
                onChange={(e) => setRecebidoTexto(e.target.value)}
                className={campoClasse + " text-base"}
                placeholder={formatoMoeda.format(parteDinheiro)}
              />
              {trocoPrevisto > 0 && (
                <p className="mt-1 text-sm font-bold text-[#1f6f3e]">
                  Troco: {formatoMoeda.format(trocoPrevisto)}
                </p>
              )}
            </div>
          )}
        </div>
          </>
        )}

        {modoMesa && carrinho.length > 0 && (
          <div className="mt-4 flex items-center justify-between text-base font-bold text-[#1c2a1f]">
            <span>Novos itens</span>
            <span>{formatoMoeda.format(subtotalGeral)}</span>
          </div>
        )}

        {mensagem && (
          <div
            role="alert"
            className={
              "mt-4 rounded-lg p-3 text-sm font-medium " +
              (mensagem.tipo === "erro"
                ? "bg-[#fbeae6] text-[#8a3320]"
                : "bg-[#e7f2ea] text-[#1f6f3e]")
            }
          >
            {mensagem.texto}
          </div>
        )}

        {!modoMesa ? (
          <button
            type="button"
            disabled={!carrinho.length || pending || Boolean(erroDivisao)}
            onClick={finalizar}
            className="mt-4 w-full rounded-lg bg-[#1f6f3e] px-4 py-3 text-lg font-bold text-white transition hover:bg-[#195c33] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending
              ? "Finalizando..."
              : `Finalizar pedido — ${formatoMoeda.format(total)}`}
          </button>
        ) : carrinho.length > 0 ? (
          <button
            type="button"
            disabled={pending}
            onClick={lancarNaMesa}
            className="mt-4 w-full rounded-lg bg-[#1f6f3e] px-4 py-3 text-lg font-bold text-white transition hover:bg-[#195c33] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending
              ? "Lançando..."
              : `Lançar na mesa — ${formatoMoeda.format(subtotalGeral)}`}
          </button>
        ) : fechandoConta ? (
          <>
            <button
              type="button"
              disabled={pending || Boolean(erroDivisao) || !mesa.itens.length}
              onClick={finalizar}
              className="mt-4 w-full rounded-lg bg-[#1f6f3e] px-4 py-3 text-lg font-bold text-white transition hover:bg-[#195c33] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {pending
                ? "Fechando..."
                : `Confirmar pagamento — ${formatoMoeda.format(total)}`}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setFechandoConta(false);
                setMensagem(null);
              }}
              className="mt-2 w-full rounded-lg border border-[#dcdfd2] px-4 py-2 text-sm font-semibold text-[#1c2a1f] hover:bg-[#f6f4ee]"
            >
              ← Voltar sem fechar
            </button>
          </>
        ) : mesa.itens.length > 0 ? (
          <>
            <button
              type="button"
              onClick={() => {
                setFechandoConta(true);
                setConfirmandoRemocao(null);
                setMensagem(null);
              }}
              className="mt-4 w-full rounded-lg bg-[#1f6f3e] px-4 py-3 text-lg font-bold text-white transition hover:bg-[#195c33]"
            >
              💳 Fechar conta — {formatoMoeda.format(mesa.subtotal)}
            </button>
            <button
              type="button"
              disabled={imprimindo}
              onClick={imprimirContaDaMesa}
              className="mt-2 w-full rounded-lg border border-[#1f6f3e] px-4 py-2 text-sm font-semibold text-[#1f6f3e] transition hover:bg-[#f6f4ee] disabled:opacity-50"
            >
              {imprimindo ? "Imprimindo..." : "🖨️ Imprimir conta para conferência"}
            </button>
          </>
        ) : null}

        {modoMesa && !fechandoConta && (
          <div className="mt-4 border-t border-[#eceae0] pt-3">
            {!cancelandoMesa ? (
              <button
                type="button"
                onClick={() => {
                  setCancelandoMesa(true);
                  setMensagem(null);
                }}
                className="text-xs font-medium text-[#b3432f] hover:underline"
              >
                Cancelar esta mesa
              </button>
            ) : (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-[#8a3320]">
                  {mesa.itens.length
                    ? "Cancelar a mesa tira todos os itens dela e devolve ao estoque. O master é avisado."
                    : "A mesa volta a ficar livre."}
                </p>
                {mesa.itens.length > 0 && (
                  <input
                    type="text"
                    value={motivoCancelamento}
                    onChange={(e) => setMotivoCancelamento(e.target.value)}
                    className={campoClasse}
                    placeholder="Motivo (ex: cliente foi embora)"
                    aria-label="Motivo do cancelamento"
                  />
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={pending}
                    onClick={confirmarCancelamentoMesa}
                    className="rounded-lg bg-[#b3432f] px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
                  >
                    Confirmar cancelamento
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCancelandoMesa(false);
                      setMotivoCancelamento("");
                    }}
                    className="rounded-lg border border-[#dcdfd2] px-3 py-1.5 text-xs font-semibold text-[#1c2a1f]"
                  >
                    Voltar
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Barra do carrinho no celular (o carrinho fica lá embaixo) */}
      {(carrinho.length > 0 || (modoMesa && mesa.itens.length > 0)) &&
        !confirmacao &&
        !carrinhoVisivel && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[#dcdfd2] bg-white/95 p-3 shadow-[0_-4px_12px_rgba(0,0,0,0.08)] backdrop-blur lg:hidden">
          <button
            type="button"
            onClick={() =>
              carrinhoRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
            className="flex w-full items-center justify-between rounded-xl bg-[#1f6f3e] px-4 py-3 text-white"
          >
            {modoMesa && !carrinho.length ? (
              <>
                <span className="text-sm font-semibold">
                  Mesa {mesa.numero} · {formatoMoeda.format(mesa.subtotal)}
                </span>
                <span className="text-base font-bold">Fechar conta ↓</span>
              </>
            ) : (
              <>
                <span className="text-sm font-semibold">
                  🛒 {quantidadeItens}{" "}
                  {modoMesa
                    ? quantidadeItens === 1 ? "novo" : "novos"
                    : quantidadeItens === 1 ? "item" : "itens"}
                </span>
                <span className="text-base font-bold">
                  {modoMesa
                    ? `${formatoMoeda.format(subtotalGeral)} · Lançar ↓`
                    : `${formatoMoeda.format(total)} · Ver pedido ↓`}
                </span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Confirmação do pedido — no meio da tela, bloqueia toques atrás */}
      {confirmacao && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="titulo-confirmacao"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="max-h-[92vh] w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-6 text-center shadow-2xl">
            <div
              aria-hidden="true"
              className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#e7f2ea] text-4xl font-bold text-[#1f6f3e]"
            >
              ✓
            </div>
            <p
              id="titulo-confirmacao"
              className="mt-3 text-sm font-bold uppercase tracking-wide text-[#1f6f3e]"
            >
              {confirmacao.mesa
                ? `Mesa ${confirmacao.mesa.numero} paga com sucesso`
                : "Pedido pago com sucesso"}
            </p>
            {confirmacao.mesa?.cliente && (
              <p className="text-sm text-[#5b6b5c]">{confirmacao.mesa.cliente}</p>
            )}
            <p className="mt-1 text-5xl font-extrabold text-[#1c2a1f]">
              Nº {confirmacao.numeroSenha}
            </p>
            <p className="mt-3 text-2xl font-bold text-[#1c2a1f]">
              {formatoMoeda.format(confirmacao.total)}
            </p>
            <div className="mt-1 space-y-0.5 text-sm text-[#5b6b5c]">
              {(confirmacao.pagamentos ?? []).map((p) => (
                <p key={p.forma}>
                  {nomeDaForma(p.forma)}
                  {(confirmacao.pagamentos ?? []).length > 1
                    ? `: ${formatoMoeda.format(p.valor)}`
                    : ""}
                </p>
              ))}
            </div>

            {confirmacao.troco > 0 && (
              <p className="mt-4 rounded-xl bg-[#fdf3e0] p-3 text-2xl font-extrabold text-[#7a5b16]">
                Troco: {formatoMoeda.format(confirmacao.troco)}
              </p>
            )}

            {avisoImpressao && (
              <p
                className={
                  "mt-3 rounded-lg p-2 text-xs " +
                  (avisoImpressao.tipo === "erro"
                    ? "bg-[#fbeae6] text-[#8a3320]"
                    : "bg-[#e7f2ea] text-[#1f6f3e]")
                }
              >
                {avisoImpressao.texto}
              </p>
            )}

            <div className="mt-4 grid grid-cols-3 gap-1.5">
              <button
                type="button"
                disabled={imprimindo}
                onClick={imprimirComprovante}
                className="rounded-lg border border-[#1f6f3e] bg-white px-2 py-2 text-xs font-semibold text-[#1f6f3e] transition hover:bg-[#f6f4ee] disabled:opacity-50"
              >
                {imprimindo ? "Imprimindo..." : "🖨️ Imprimir"}
              </button>
              <a
                href={`https://wa.me/?text=${encodeURIComponent(
                  reciboEmTexto(formatarRecibo(confirmacao))
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg border border-[#1f6f3e] bg-white px-2 py-2 text-xs font-semibold text-[#1f6f3e] transition hover:bg-[#f6f4ee]"
              >
                📲 WhatsApp
              </a>
              <a
                href={`mailto:?subject=${encodeURIComponent(
                  `Recibo — Pedido nº ${confirmacao.numeroSenha}`
                )}&body=${encodeURIComponent(
                  reciboEmTexto(formatarRecibo(confirmacao))
                )}`}
                className="rounded-lg border border-[#1f6f3e] bg-white px-2 py-2 text-xs font-semibold text-[#1f6f3e] transition hover:bg-[#f6f4ee]"
              >
                ✉️ E-mail
              </a>
            </div>

            <details className="mt-3 rounded-lg border border-[#dcdfd2] text-left">
              <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-[#1f6f3e]">
                Ver recibo
              </summary>
              <pre className="whitespace-pre-wrap px-3 pb-3 text-xs text-[#1c2a1f]">
                {reciboEmTexto(formatarRecibo(confirmacao))}
              </pre>
            </details>

            <button
              type="button"
              autoFocus
              onClick={novoPedido}
              className="mt-4 w-full rounded-xl bg-[#1f6f3e] px-4 py-3 text-lg font-bold text-white transition hover:bg-[#195c33]"
            >
              {modoMesa ? "Voltar às mesas" : "Novo pedido"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
