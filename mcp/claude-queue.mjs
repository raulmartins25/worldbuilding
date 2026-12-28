// Modo "Claude (chat)" do Loregrid: ferramentas para o chat pegar e responder os pedidos de IA que o app deixa na fila (ai_handoffs).
export function registerClaudeQueue({ tool, sql, ok, fail, z, RO, WRITE }) {
  // ── modo "Claude (chat)": o chat responde aos pedidos de IA do app ──
  const CHUNK = 60000;
  const ago = (d) => { const s = Math.round((Date.now() - new Date(d).getTime()) / 1000); return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`; };
  const ROLE = { system: "SISTEMA (suas instruções como este agente)", user: "PEDIDO (mensagem do app/autor)", assistant: "VOCÊ, ANTES (resposta anterior deste agente)" };
  const jsonOnly = (raw) => {
    let t = String(raw ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
    const a = t.indexOf("{"), b = t.lastIndexOf("}");
    if (a >= 0 && b > a) t = t.slice(a, b + 1);
    return t;
  };
  function chunks(text) {
    const out = [];
    let i = 0;
    while (i < text.length) {
      let end = Math.min(text.length, i + CHUNK);
      if (end < text.length) { const nl = text.lastIndexOf("\n", end); if (nl > i + CHUNK * 0.6) end = nl + 1; }
      out.push(text.slice(i, end)); i = end;
    }
    return out.length ? out : [""];
  }
  async function openCount() {
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM ai_handoffs WHERE status IN ('pending', 'claimed') AND expires_at > now()`;
    return n;
  }

  tool("claude_fila", "Fila de pedidos para o Claude",
    "Modo \"Claude (chat)\" do Loregrid: lista os pedidos de IA que o app deixou esperando o chat (Condutor, Arquiteto, Escritor, revisores etc.). " +
    "Use quando o autor perguntar o que está pendente. Para atender, use claude_pegar e depois claude_responder.",
    {}, RO, async () => {
      const rows = await sql`SELECT h.id, p.name AS mundo, h.label, h.status, h.json, h.created_at, h.expires_at, length(h.messages::text) AS tamanho
        FROM ai_handoffs h JOIN projects p ON p.id = h.project_id WHERE h.status IN ('pending', 'claimed') AND h.expires_at > now() ORDER BY h.created_at`;
      const modo = await sql`SELECT name, ai_provider FROM projects WHERE ai_provider = 'claude_chat' ORDER BY name`;
      return ok({ mundos_no_modo_chat: modo.map((m) => m.name), pedidos: rows.map((r) => ({ id: r.id, mundo: r.mundo, pedido: r.label, situacao: r.status === "claimed" ? "em atendimento" : "esperando",
        formato: r.json ? "JSON" : "texto", esperando_ha: ago(r.created_at), expira_em_min: Math.max(0, Math.round((new Date(r.expires_at).getTime() - Date.now()) / 60000)), tamanho_aprox_tokens: Math.round(Number(r.tamanho) / 3.6) })) });
    });

  tool("claude_pegar", "Pegar o próximo pedido para o Claude",
    "Modo \"Claude (chat)\" do Loregrid. Devolve o próximo pedido de IA da fila com as instruções completas do agente (o mesmo texto que iria para o OpenRouter). " +
    "Você passa a SER aquele agente: siga o bloco SISTEMA à risca e produza exatamente a resposta que ele daria, no formato pedido. Depois chame claude_responder. " +
    "Pedidos grandes vêm em partes: leia todas (parte=2, 3…) antes de responder. Sem id, pega o mais antigo; se a fila estiver vazia, espera até esperar_segundos por um novo " +
    "(o app costuma criar o próximo passo poucos segundos depois de cada resposta). Quando o autor disser \"continua\", repita pegar → responder até a fila esvaziar.",
    { id: z.string().uuid().optional().describe("pedido específico (padrão: o mais antigo)"), parte: z.number().int().min(1).optional().describe("parte do pedido, para pedidos grandes (padrão 1)"),
      esperar_segundos: z.number().int().min(0).max(50).optional().describe("se a fila estiver vazia, quanto esperar por um pedido novo (padrão 30)") },
    WRITE, async ({ id, parte = 1, esperar_segundos = 30 }) => {
      let h;
      const deadline = Date.now() + esperar_segundos * 1000;
      for (;;) {
        [h] = id
          ? await sql`SELECT h.*, p.name AS mundo FROM ai_handoffs h JOIN projects p ON p.id = h.project_id WHERE h.id = ${id}`
          : await sql`SELECT h.*, p.name AS mundo FROM ai_handoffs h JOIN projects p ON p.id = h.project_id
              WHERE h.status IN ('pending', 'claimed') AND h.expires_at > now() ORDER BY (h.status = 'pending') DESC, h.created_at LIMIT 1`;
        if (h || id || Date.now() >= deadline) break;
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (!h) return ok("A fila está vazia: nenhum pedido esperando o Claude. Se o autor acabou de pedir algo no app, chame claude_pegar de novo em alguns segundos.");
      if (!["pending", "claimed"].includes(h.status) || new Date(h.expires_at) < new Date()) return fail(`o pedido ${h.id} não está mais aberto (situação: ${h.status}). Chame claude_pegar sem id para o próximo.`);
      if (h.status === "pending") await sql`UPDATE ai_handoffs SET status = 'claimed', claimed_at = now() WHERE id = ${h.id} AND status = 'pending'`;
      const msgs = Array.isArray(h.messages) ? h.messages : [];
      const body = msgs.map((m) => `===== ${ROLE[m.role] ?? m.role} =====\n${m.content}`).join("\n\n");
      const parts = chunks(body);
      const n = Math.min(parte, parts.length);
      const head = [
        `PEDIDO ${h.id} — parte ${n} de ${parts.length}`,
        `Mundo: ${h.mundo} · ${h.label} · esperando há ${ago(h.created_at)}`,
        `Formato da resposta: ${h.json ? "um objeto JSON (só o objeto, sem texto antes ou depois, sem ```)" : "texto, exatamente como o agente entregaria (sem comentários seus)"}${h.max_tokens ? ` · tamanho máximo ≈ ${h.max_tokens} tokens` : ""}`,
        n < parts.length
          ? `>>> Este pedido continua. Chame claude_pegar com id="${h.id}" e parte=${n + 1} antes de responder.`
          : `>>> Quando terminar, chame claude_responder com id="${h.id}" e a resposta completa. Responda como o agente: português do Brasil, siga o SISTEMA à risca, não explique o que está fazendo.`,
        "",
      ].join("\n");
      return ok(head + parts[n - 1]);
    });

  tool("claude_responder", "Entregar a resposta do Claude",
    "Modo \"Claude (chat)\" do Loregrid: entrega ao app a resposta de um pedido pego com claude_pegar. O app valida, grava (fichas, roteiro, capítulo, revisão…) e segue para o próximo passo, " +
    "que normalmente cria outro pedido. Envie só o que o agente entregaria: o JSON puro quando o formato for JSON, ou o texto final.",
    { id: z.string().uuid(), resposta: z.string().min(1).max(400000) },
    WRITE, async ({ id, resposta }) => {
      const [h] = await sql`SELECT id, status, json, expires_at, label FROM ai_handoffs WHERE id = ${id}`;
      if (!h) return fail("pedido não encontrado");
      if (!["pending", "claimed"].includes(h.status) || new Date(h.expires_at) < new Date()) return fail(`o pedido não está mais aberto (situação: ${h.status}); a resposta não foi entregue. Chame claude_pegar para o próximo.`);
      let answer = resposta;
      if (h.json) {
        answer = jsonOnly(resposta);
        try { JSON.parse(answer); } catch (e) { return fail(`a resposta precisa ser um objeto JSON válido e não é (${String(e.message).slice(0, 160)}). Corrija e chame claude_responder de novo com o mesmo id.`); }
      }
      const [u] = await sql`UPDATE ai_handoffs SET status = 'answered', answer = ${answer}, answered_at = now() WHERE id = ${id} AND status IN ('pending', 'claimed') RETURNING id`;
      if (!u) return fail("o pedido foi fechado enquanto você respondia; a resposta não foi entregue.");
      await new Promise((r) => setTimeout(r, 4000));
      const n = await openCount();
      return ok(`Entregue: ${h.label}. ${n ? `Há ${n} pedido(s) na fila — chame claude_pegar para o próximo.` : "A fila está vazia agora; se o app ainda estiver trabalhando, o próximo pedido aparece em instantes (claude_pegar espera por ele)."}`);
    });

  tool("claude_cancelar", "Cancelar um pedido para o Claude",
    "Modo \"Claude (chat)\" do Loregrid: cancela um pedido da fila (quem pediu no app recebe o aviso e pode tentar de novo).",
    { id: z.string().uuid() }, WRITE, async ({ id }) => {
      const r = await sql`UPDATE ai_handoffs SET status = 'canceled', error = 'cancelado pelo chat' WHERE id = ${id} AND status IN ('pending', 'claimed') RETURNING id`;
      return r.length ? ok("Pedido cancelado.") : fail("pedido não encontrado ou já fechado");
    });

  tool("claude_modo", "Ligar ou desligar o modo Claude (chat)",
    "Escolhe quem responde pela IA num mundo do Loregrid: \"claude_chat\" (os pedidos esperam este chat, sem gastar OpenRouter) ou \"openrouter\" (volta ao normal). " +
    "Ao voltar para o OpenRouter, os pedidos que esperavam o chat são cancelados.",
    { mundo: z.string().min(1).describe("nome ou id do mundo"), modo: z.enum(["claude_chat", "openrouter"]) },
    WRITE, async ({ mundo, modo }) => {
      const rows = /^[0-9a-f-]{36}$/i.test(mundo) ? await sql`SELECT id, name FROM projects WHERE id = ${mundo}` : await sql`SELECT id, name FROM projects WHERE lower(name) LIKE ${"%" + mundo.toLowerCase() + "%"} ORDER BY updated_at DESC`;
      if (!rows.length) return fail(`nenhum mundo com "${mundo}"`);
      if (rows.length > 1) return fail(`mais de um mundo com "${mundo}": ${rows.map((r) => r.name).join(", ")}. Use o nome completo ou o id.`);
      await sql`UPDATE projects SET ai_provider = ${modo}, updated_at = now() WHERE id = ${rows[0].id}`;
      if (modo === "openrouter") await sql`UPDATE ai_handoffs SET status = 'canceled', error = 'voltou para o OpenRouter' WHERE project_id = ${rows[0].id} AND status IN ('pending', 'claimed')`;
      return ok(`${rows[0].name}: agora a IA é ${modo === "claude_chat" ? "o Claude (este chat). Peça no app normalmente e diga \"continua\" aqui." : "o OpenRouter."} (o app leva até 5 s para perceber)`);
    });

}
