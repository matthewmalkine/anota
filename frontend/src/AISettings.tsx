import { useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, KeyRound, LockKeyhole, Sparkles, Trash2 } from "lucide-react";
import { api, errorMessage, json } from "./api";
import { Button, ErrorState, Loading, useToast } from "./ui";

type ProviderId = "openai" | "gemini" | "claude";
type ProviderSettings = {
  providers: {
    id: ProviderId;
    name: string;
    configured: boolean;
    model: string;
    base_url: string;
    default_base_url: string;
    legacy_env: boolean;
  }[];
};

export function AISettingsPage() {
  const query = useQuery({
    queryKey: ["ai-providers"],
    queryFn: () => api<ProviderSettings>("/ai/providers"),
  });
  if (query.isPending) return <Loading />;
  if (query.error) return <ErrorState error={query.error} retry={() => void query.refetch()} />;

  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">PROVEDORES DE INTELIGÊNCIA ARTIFICIAL</span>
          <h1>IAs<span aria-hidden="true" className="title-dot">.</span></h1>
          <p>Configure as credenciais usadas para sugerir anotações nos projetos.</p>
        </div>
      </div>
      <div className="info-banner">
        <LockKeyhole size={20} />
        <p>As chaves são criptografadas no servidor e nunca aparecem novamente nesta tela. Administradores podem configurar OpenAI, Gemini e Claude.</p>
      </div>
      <div className="ai-provider-grid">
        {query.data?.providers.map((provider) => <ProviderCard key={provider.id} provider={provider} />)}
      </div>
    </>
  );
}

function ProviderCard({ provider }: { provider: ProviderSettings["providers"][number] }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api(`/ai/providers/${provider.id}`, json("PUT", {
      api_key: apiKey,
      model: model || provider.model,
      base_url: baseUrl ?? provider.base_url ?? "",
    })),
    onSuccess: async () => {
      setApiKey("");
      setBaseUrl(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["ai-providers"] }),
        queryClient.invalidateQueries({ queryKey: ["me"] }),
      ]);
      toast(`${provider.name} configurado.`);
    },
    onError: (error) => toast(errorMessage(error), true),
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/ai/providers/${provider.id}`, { method: "DELETE" }),
    onSuccess: async () => {
      setApiKey("");
      setBaseUrl(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["ai-providers"] }),
        queryClient.invalidateQueries({ queryKey: ["me"] }),
      ]);
      toast(`Configuração de ${provider.name} removida.`);
    },
    onError: (error) => toast(errorMessage(error), true),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  return (
    <section className="panel ai-provider-card">
      <div className="panel-heading">
        <div className="ai-provider-icon"><Sparkles size={22} /></div>
        <div>
          <h2>{provider.name}</h2>
          <p>{provider.id === "gemini" ? "Gemini API nativa · generateContent" : provider.id === "claude" ? "Anthropic Messages API" : "OpenAI Responses API"}</p>
        </div>
        <span className={`ai-status ${provider.configured ? "ready" : "missing"}`}>
          <span className="live-dot" />{provider.configured ? "Configurada" : "Pendente"}
        </span>
      </div>
      {provider.legacy_env && <p className="ai-legacy-note">A configuração atual ainda vem do ambiente do servidor. Salvar aqui passa a usar a credencial cadastrada nesta tela.</p>}
      <form className="ai-settings-form" onSubmit={submit}>
        <label>
          Chave da API
          <input type="password" autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={provider.configured ? "Informe uma nova chave para substituir a atual" : "Cole sua chave da API"} required />
          {provider.configured && <small>A chave salva não pode ser recuperada. Informe outra para substituí-la.</small>}
        </label>
        <label>
          Modelo
          <input value={model || provider.model} onChange={(event) => setModel(event.target.value)} placeholder={provider.id === "gemini" ? "gemini-2.5-flash" : provider.id === "claude" ? "claude-sonnet-4-5" : "gpt-4.1-mini"} required />
        </label>
        <label>
          URL base <span className="optional-label">opcional</span>
          <input type="url" value={baseUrl ?? provider.base_url} onChange={(event) => setBaseUrl(event.target.value)} placeholder={provider.default_base_url} />
          <small>Padrão: {provider.default_base_url}</small>
        </label>
        <div className="ai-form-actions">
          <Button type="submit" busy={save.isPending}><Check size={16} /> Salvar configuração</Button>
          {provider.configured && <Button type="button" variant="danger" busy={remove.isPending} onClick={() => { if (window.confirm(`Remover as credenciais de ${provider.name}?`)) remove.mutate(); }}><Trash2 size={16} /> Remover chave</Button>}
        </div>
        {(save.error || remove.error) && <div className="inline-error" role="alert">{errorMessage(save.error || remove.error)}</div>}
      </form>
      <div className="ai-provider-foot"><KeyRound size={15} /> A chave é usada pelo servidor durante as tarefas de inferência.</div>
    </section>
  );
}
