import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { Project } from "../lib/types";

export function Worlds() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [projects, setProjects] = useState<Project[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function load() {
    const r = await api.get<{ projects: Project[] }>("/projects");
    setProjects(r.projects);
  }

  useEffect(() => {
    void load();
  }, []);

  async function createWorld(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const r = await api.post<{ project: Project }>("/projects", { name });
      setName("");
      navigate(`/worlds/${r.project.id}`);
    } finally {
      setBusy(false);
    }
  }

  // mundo novo criado em conversa com o Condutor
  async function createFromScratch() {
    if (!name.trim()) { setErr("Dê um nome (provisório) ao mundo primeiro."); return; }
    setBusy(true); setErr(null);
    try {
      const r = await api.post<{ project: Project }>("/projects", { name });
      await api.post(`/projects/${r.project.id}/studio`, {});
      setName("");
      navigate(`/worlds/${r.project.id}/criacao`);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  return (
    <div className="worlds-page" style={{ maxWidth: 880, margin: "0 auto", padding: "2rem 1rem" }}>
      <div className="row worlds-head">
        <h1 className="grow" style={{ margin: 0 }}>Seus mundos</h1>
        <span className="muted worlds-user">{user?.displayName ?? user?.email}</span>
        <button onClick={logout}>Sair</button>
      </div>

      <form className="row worlds-new" style={{ marginTop: "1.5rem" }} onSubmit={createWorld}>
        <input className="grow" placeholder="Nome do novo mundo…" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={busy}>Criar</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void createFromScratch()}
          title="O Condutor conduz a criação em conversa: uma pergunta por vez, com opções e recomendação; nada vira decidido sem o seu sim">
          ✨ Criar do zero com IA
        </button>
      </form>
      {err && <p style={{ color: "var(--danger)", fontSize: 13 }}>{err}</p>}

      <div className="stack" style={{ marginTop: "1.5rem" }}>
        {projects.length === 0 && <p className="muted">Nenhum mundo ainda. Crie o primeiro acima.</p>}
        {projects.map((p) => (
          <div key={p.id} className="card row" style={{ cursor: "pointer" }} onClick={() => navigate(`/worlds/${p.id}`)}>
            <div className="grow">
              <strong>{p.name}</strong>
              {p.description && <div className="muted">{p.description}</div>}
            </div>
            <span className="muted">→</span>
          </div>
        ))}
      </div>
    </div>
  );
}
