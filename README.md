# Anota

Workspace de anotação de imagens para detecção de objetos, com editor React, API Python, equipes e pré-anotação por YOLO/ONNX, OpenAI, Gemini ou Claude.

## Iniciar com Docker

Requisitos: Docker Engine e Docker Compose v2. A imagem instala PyTorch **CPU**, sem CUDA. O primeiro build baixa as dependências de inferência e pode demorar alguns minutos.

```bash
cp .env.example .env
```

Edite `.env`:

- `POSTGRES_PASSWORD`: senha aleatória, usando letras e números, para o banco.
- `ADMIN_EMAIL`: e-mail da conta administradora.
- `ADMIN_PASSWORD`: senha inicial com pelo menos 10 caracteres; deixe vazia se preferir criar a conta pelo terminal.
- `PORT`: porta HTTP disponível no servidor; padrão `8080`.

```bash
docker compose up -d --build
```

Acesse `http://localhost:8080` (ou a porta configurada). Entre com as credenciais do `.env`. A aplicação começa vazia, sem imagens ou contas demonstrativas. O administrador inicial só é criado se o e-mail ainda não existir; alterar `ADMIN_PASSWORD` depois não redefine senhas.

Se não configurou `ADMIN_PASSWORD`, crie a conta de forma interativa:

```bash
docker compose exec api python -m app.cli create-admin
```

Comandos úteis:

```bash
docker compose ps
docker compose logs -f api worker scheduler
docker compose exec api python -m app.cli reset-password --email voce@empresa.com
docker compose exec api python -m app.cli sync-sidecars
docker compose down
```

`down` preserva os volumes. `down -v` apaga banco, imagens, anotações e modelos; não use se quiser manter o trabalho.

## Primeiro projeto

1. Crie um projeto e cadastre suas **Labels**. Os índices YOLO começam em zero e nunca são renumerados. Arquivar uma label preserva anotações anteriores e o índice.
2. Em **Imagens → Enviar imagens**, selecione uma pasta do computador ou escolha **Arquivo ZIP**. Arquivos JPEG, PNG e WebP são enviados e ficam no servidor, com suas subpastas. Também é possível selecionar arquivos avulsos.
3. Cada imagem abre com **Desenhar caixa** ativo. Selecione uma label e arraste para desenhar caixas continuamente: a ferramenta permanece ativa após cada caixa, sem limite fixo de quantidade por imagem. Pressione `V` para selecionar uma caixa: use os cantos para redimensionar, arraste para mover e clique na lixeira para excluir. O painel lateral permite editar coordenadas e trocar a label da caixa selecionada. A capacidade prática depende dos recursos do navegador e do servidor.
4. Clique em **Salvar** ou **Salvar e próxima**. Todas as caixas visíveis são confirmadas. Salvar uma imagem sem caixas confirma um exemplo negativo e cria um TXT vazio.
5. Com pelo menos duas imagens confirmadas, escolha **Exportar YOLO**. Acompanhe na aba **Execuções** e baixe o ZIP.

Anotações são salvas explicitamente. A interface avisa ao navegar com alterações pendentes. Se duas pessoas editarem a mesma imagem, a segunda gravação recebe um conflito; o rascunho pode ser baixado antes de carregar a versão atual.

Atalhos: `B` desenhar, `V` selecionar, `H` ou espaço mover, `0` ajustar à tela, `1–9` selecionar label, `Delete` excluir, `Ctrl/⌘ Z` desfazer, `Ctrl/⌘ Shift Z` refazer, `Ctrl/⌘ S` salvar, `Ctrl/⌘ Shift S` salvar e próxima, `←/→` navegar.

### Importar imagens por ZIP

Em **Enviar imagens → Arquivo ZIP**, selecione o arquivo e clique em **Enviar ZIP**. A interface mostra primeiro o progresso da transferência e depois a importação no servidor. Depois da confirmação de recebimento, você pode fechar a janela ou o navegador: o worker continua o trabalho, acompanhado na aba **Execuções**.

As subpastas são preservadas exatamente como estão dentro do ZIP, incluindo a pasta raiz, se houver. A aplicação importa somente JPEG, PNG e WebP. TXT, outros formatos e metadados do macOS são ignorados; não há importação de anotações contidas no ZIP. Cada imagem passa pelas mesmas validações do upload de pastas e não recebe um TXT até ser confirmada no editor.

O resultado mostra imagens importadas, reutilizadas, arquivos ignorados e falhas. É possível baixar um **relatório CSV** com todos os arquivos e seus resultados; a janela mostra os primeiros 100 erros. Arquivos corrompidos, protegidos por senha, caminhos inseguros e links não são importados. São aceitos ZIPs com compactação Deflate ou sem compressão. Uma imagem rejeitada não impede a importação das demais, respeitados os limites globais do arquivo.

Cancelar preserva as imagens já importadas e interrompe o restante após a imagem atual. Para continuar ou corrigir falhas, reenvie o ZIP: arquivos idênticos no mesmo caminho serão reutilizados e imagens diferentes nunca sobrescrevem as existentes. Após uma queda do worker, a execução pode retomar itens pendentes; o ZIP de origem é removido do servidor ao terminar, falhar ou ser cancelado, preservando imagens e relatório.

Limites padrão configuráveis no `.env`: `ZIP_MAX_MB=1024` (1 GB enviado), `ZIP_EXPANDED_MAX_MB=10240` (10 GB de conteúdo descompactado declarado) e `ZIP_MAX_ENTRIES=20000` (arquivos e pastas). O limite de 25 MB por imagem e de 10 mil imagens por projeto continua válido. Se aumentar o limite de envio acima de 1 GB, ajuste também `client_max_body_size` em `deploy/nginx.conf`. Para aplicar uma atualização desta funcionalidade em uma instalação existente, execute `docker compose up -d --build`; o serviço `migrate` aplica a migração de importações sem apagar dados.

### Pessoas e permissões

O administrador cria e desativa contas em **Equipe** e redefine senhas. Cada usuário pode criar um projeto, tornando-se responsável por ele. O responsável adiciona membros existentes por e-mail na aba **Configurações**.

Membros podem anotar, executar pré-anotação e exportar seus projetos. O responsável também gerencia labels, upload, membros e vínculos de modelos. O administrador acessa todos os projetos e envia modelos à biblioteca. Projetos arquivados permitem consulta e exportação, mas bloqueiam anotações, uploads e novas pré-anotações.

### Exclusão pela API

As rotas abaixo exigem login e o cabeçalho `X-CSRF-Token` da sessão (como as demais operações de escrita). Retornam `204 No Content` quando concluídas e `404` se o recurso não existir ou não estiver acessível.

| Operação | Rota | Permissão |
| --- | --- | --- |
| Excluir uma imagem e seu TXT | `DELETE /api/v1/projects/{project_id}/images/{image_id}` | Responsável pelo projeto ou administrador; projeto ativo |
| Excluir projeto inteiro | `DELETE /api/v1/projects/{project_id}` | Responsável ou administrador; projeto previamente arquivado |
| Excluir modelo da biblioteca | `DELETE /api/v1/models/{model_id}` | Administrador |

Excluir uma imagem remove seus arquivos, miniatura, TXT, anotações e sugestões. Excluir um projeto remove também suas imagens, labels, membros, execuções, ZIPs de importação/exportação e vínculos com modelos; modelos da biblioteca continuam disponíveis para outros projetos. Excluir um modelo remove o arquivo e seus vínculos, mas preserva o histórico de execuções e sugestões já geradas. Uma execução ativa que dependa do recurso bloqueia a exclusão com `409 Conflict`.

Na interface, o responsável pode excluir imagens pelo ícone de lixeira em cada cartão ou marcar várias imagens e usar **Excluir selecionadas**. **Limpar seleção** apenas desmarca as imagens. Depois de arquivar um projeto, pode excluí-lo em **Configurações**, digitando o nome para confirmar. O administrador exclui modelos na **Biblioteca de modelos**. Todas as exclusões pedem confirmação.

## Sugestões com modelos locais

1. Como administrador, abra **Modelos** e envie um detector Ultralytics `.pt` ou seu export `.onnx`.
2. O worker faz uma inferência em CPU para validar o arquivo. Aguarde o estado **Pronto**; falhas aparecem no cartão do modelo. A referência validada nesta versão é YOLO11n, tanto PyTorch quanto ONNX FP32 com entrada 640 e batch 1.
3. No projeto, abra **Modelos**, selecione o detector e mapeie as classes para labels do projeto. Classes sem mapeamento são ignoradas.
4. Em **Pré-anotar**, escolha o modelo, confiança, IoU, tamanho de entrada e imagens: pendentes, todas ou seleção atual. Dentro do editor, a seleção inicial é apenas a imagem aberta.
5. Acompanhe o lote em **Execuções**. É possível solicitar cancelamento e repetir itens que falharam ou ficaram pendentes. O cancelamento aguarda a imagem em processamento terminar.

As sugestões são persistidas separadamente e **não criam TXT**. Na abertura de uma imagem pendente, a execução mais recente é carregada para revisão. Em imagens já anotadas, as caixas confirmadas são mantidas e as sugestões podem ser adicionadas explicitamente. O seletor permite revisar execuções anteriores. Caixas sugeridas aparecem tracejadas; só são confirmadas ao salvar.

Use arquivos de modelos confiáveis: o carregamento de checkpoints PyTorch pode executar código. Por isso, apenas administradores podem enviá-los. ONNX genérico, segmentação, OBB, pose e outros formatos não são suportados nesta versão. Exports que precisem de CUDA ou operadores ausentes no ONNX Runtime CPU serão rejeitados na validação.

## Sugestões com IA

Como administrador, abra **IAs** e configure chave e modelo para OpenAI, Gemini e/ou Claude. OpenAI usa Responses API e Structured Outputs; Gemini usa `generateContent` com schema JSON; Claude usa Messages API com saída JSON estruturada. As imagens e respostas são adaptadas ao formato nativo de cada API. A URL base é opcional e só deve ser alterada se você usar um endpoint customizado. A configuração vale imediatamente, sem reiniciar API ou worker. As chaves são criptografadas em `/data/.ai-credentials.key` e guardadas no banco como texto cifrado; mantenha esse arquivo no backup do volume `/data` para que as credenciais continuem acessíveis após uma restauração.

Na janela **Pré-anotar**, escolha o provedor, descreva os objetos e selecione as imagens. O responsável também pode salvar um prompt padrão nas configurações do projeto. A imagem é enviada pelo backend, nunca pelo navegador diretamente ao provedor. A chave não é exposta novamente à interface. OpenAI usa `store=false`; as miniaturas de inferência preservam proporção e as coordenadas são convertidas para a geometria da imagem salva.

A API tem cobrança própria, separada de uma assinatura ChatGPT. O lote só começa quando um membro solicita. A aplicação registra modelo, prompt, parâmetros e uso retornado pela API por imagem, mas não estima preço monetário nem oferece orçamento automático. Recusas, erros e coordenadas inválidas ficam como falhas, sem inventar uma anotação vazia. A precisão espacial exige revisão humana.

Referências: [Responses e imagens](https://developers.openai.com/api/docs/guides/images-vision), [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [cobrança da API](https://developers.openai.com/api/docs/quickstart).

## Armazenamento e formato

O volume Docker `anota_images` é montado em `/data` nos serviços Python. O nome recebe outro prefixo se usar `docker compose -p`.

```text
/data/
  projects/<project-id>/
    images/<pasta>/foto.jpg
    images/<pasta>/foto.txt
    thumbnails/<image-id>.jpg
  models/<model-id>.pt ou .onnx
  exports/<job-id>.zip
  imports/<job-id>.zip  # temporário, apenas durante a importação
```

O PostgreSQL mantém as anotações, revisões, permissões, sugestões e execuções. Cada TXT contém linhas `class_id x_center y_center width height`, com coordenadas normalizadas entre zero e um. O editor e a API usam pixels da imagem normalizada. A orientação EXIF é aplicada na importação e as imagens são recodificadas; os bytes originais não são arquivados separadamente.

Salvar atualiza primeiro o banco e substitui o TXT atomicamente. Uma falha de disco não é apresentada como sucesso: a imagem fica com sincronização pendente, a exportação é bloqueada e o scheduler tenta novamente a cada minuto. O comando `sync-sidecars` permite antecipar essa recuperação.

O ZIP contém `images/train`, `images/val`, `labels/train`, `labels/val`, `data.yaml` e um README. Preserva subpastas, inclui imagens negativas confirmadas e exclui pendentes/sugestões. A proporção padrão é 80/20, ajustável de 10/90 a 90/10, com seed 42. Cada exportação captura as anotações e os nomes das classes no momento da solicitação.

Limites padrão: 10 mil imagens/projeto, 25 MB/imagem, 50 milhões de pixels/imagem e 1 GB/modelo. Imagens animadas e arquivos corrompidos são rejeitados. Nomes que colidiriam em um TXT, como `foto.jpg` e `foto.png` na mesma pasta, são rejeitados; reenviar exatamente o mesmo arquivo é idempotente. Não há processamento automático no upload.

## Servidor, HTTPS e backup

Somente o frontend publica porta no host. PostgreSQL, Redis e a API ficam na rede interna do Compose. Coloque um proxy HTTPS de sua escolha à frente da porta HTTP do frontend, preservando o host, e configure `COOKIE_SECURE=true` antes de expor o serviço por HTTPS. Limite o acesso à porta HTTP direta à rede/proxy apropriados. Em HTTP local, use `COOKIE_SECURE=false`.

O worker processa uma imagem por vez; `CPU_THREADS` controla as threads padrão de PyTorch/OpenMP. A API, o worker e o scheduler devem compartilhar o mesmo volume. Esta versão foi desenhada para um servidor Linux, com locks de arquivo locais; múltiplos hosts e armazenamento S3 não fazem parte desta entrega. Ajuste disco e memória ao tamanho dos seus modelos e datasets. Lotes continuam após fechar o navegador; quedas do worker usam a redelivery do Celery/Redis, e itens já concluídos são ignorados. A recuperação de uma queda abrupta pode aguardar o visibility timeout do broker.

Para backup consistente, pare os serviços que gravam dados, mantenha o PostgreSQL ativo e exporte banco e volume:

```bash
mkdir -p backups
docker compose stop web api worker scheduler
docker compose exec -T postgres pg_dump -U anota -d anota -Fc > backups/anota.dump
docker compose run --rm --no-deps -T api python -c "import sys,tarfile; t=tarfile.open(fileobj=sys.stdout.buffer,mode='w|gz'); t.add('/data',arcname='data'); t.close()" > backups/anota-files.tar.gz
docker compose start api worker scheduler web
```

Guarde também o `.env` em local seguro. Para restaurar, suba PostgreSQL/Redis, execute migrações, pare API/worker/scheduler/web, restaure o dump e extraia o arquivo de backup confiável em `/` no container `api`, preservando `/data`. Exemplo em uma instalação de destino preparada e com os serviços de gravação parados:

```bash
docker compose exec -T postgres pg_restore -U anota -d anota --clean --if-exists < backups/anota.dump
docker compose run --rm --no-deps -T api python -c "import sys,tarfile; t=tarfile.open(fileobj=sys.stdin.buffer,mode='r|gz'); t.extractall('/',filter='data')" < backups/anota-files.tar.gz
docker compose start api worker scheduler web
```

Exporte ZIPs periodicamente se quiser cópias dos datasets independentes da aplicação. Exportações antigas e imagens não são removidas automaticamente; monitore o espaço em disco. A API expõe `GET /api/v1/health` para saúde do banco e logs dos serviços para erros; progresso e falhas por imagem ficam na aba Execuções.

## Desenvolvimento e testes

Python 3.12+ e Node.js 22+. Use os executáveis Linux dentro do WSL, incluindo `npm`.

```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.lock
.venv/bin/pip install --no-deps -e backend
cd backend
../.venv/bin/alembic upgrade head
../.venv/bin/python -m app.cli create-admin
../.venv/bin/uvicorn app.main:app --reload
```

Em outro terminal:

```bash
cd frontend
npm ci
npm run dev
```

Acesse `http://localhost:5173`. O Vite encaminha `/api` para `127.0.0.1:8000`; mude `API_PROXY_TARGET` se necessário. No modo local, o banco padrão é SQLite em `backend/anota.db` e os arquivos ficam em `backend/data`. Para tarefas assíncronas, configure `REDIS_URL`, execute Redis local e inicie, em terminais separados, a partir de `backend`:

```bash
../.venv/bin/celery -A app.worker.celery worker --loglevel=info --concurrency=1
../.venv/bin/celery -A app.worker.celery beat --loglevel=info --schedule=/tmp/anota-celerybeat
```

`TASK_EAGER=true` com `REDIS_URL=memory://` executa tarefas na própria requisição, útil apenas para desenvolvimento e testes, sem progresso assíncrono.

Validações automatizadas:

```bash
.venv/bin/ruff check backend
cd backend
../.venv/bin/pytest -q
cd ../frontend
npm run build
npx playwright install --with-deps chromium
npm run test:e2e
```

Os testes de navegador sobem API e frontend temporários nas portas 8199 e 5187, usam banco/arquivos descartáveis e não usam credenciais reais. Screenshots e traces ficam em `frontend/test-results`. Testes da API cobrem permissões, CSRF, conflitos, validação de arquivos/caixas, orientação EXIF, sugestões separadas, lotes, cancelamento, recuperação de TXT, exportações reproduzíveis e importação ZIP (subpastas, duplicatas, caminhos inseguros, arquivos corrompidos, limites, relatórios e retomada). Chamadas à OpenAI são simuladas, sem custo nem uso de chave real.

API documentada em `/api/v1/docs`, com especificação em `/api/v1/openapi.json`. Não há treinamento integrado, anotação por polígonos, vídeo, ONNX genérico, recuperação de conta por e-mail ou edição de TXT externos nesta versão. O banco é a fonte de verdade; edite as anotações pela aplicação.
