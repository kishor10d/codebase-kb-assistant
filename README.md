# Codebase KB Assistant

A local knowledge-base assistant for a software project. It answers questions about one project using only that project's code and documentation, cites the files it used, asks follow-up questions when a request is vague, and declines anything unrelated. One installation can serve many projects; each project is its own knowledge base.

Everything runs locally: [Ollama](https://ollama.com) for the LLM and embeddings, [Qdrant](https://qdrant.tech) for vectors.

## Quick start

```powershell
ollama pull qwen2.5:3b
ollama pull nomic-embed-text
docker run -p 6333:6333 -v qdrant_data:/qdrant/storage qdrant/qdrant
pnpm install
copy .env.example .env
copy projects.example.json projects.json   # then edit repoPath / description
pnpm ingest
pnpm dev          # chat UI on http://localhost:5173
```

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Chat UI (http://localhost:5173) + API (port 3001), both reloading on change |
| `pnpm build && pnpm build:web && pnpm start` | Production: one process serves the UI and API on port 3001 |
| `pnpm ingest [--project <id>]` | Rebuild a project's knowledge base (default project if omitted) |
| `pnpm ingest --all` | Rebuild every project in `projects.json` |
| `pnpm chat [--project <id>]` | Terminal chat. `/help` lists commands (`/sources`, `/reset`, `/project <id>`, `/debug`) |
| `pnpm test:agent [--project <id>] [--verbose]` | Behavior checks: answers, refusals, clarifications, follow-ups |
| `pnpm test:retrieval` / `pnpm test:rag` | Retrieval only / retrieval + answer without the router |
| `pnpm typecheck` | Type-check `src` and `scripts` |

Set `RAG_DEBUG=1` (or type `/debug` in chat) to see routing decisions, retrieval scores and token counts.

## Adding another project

Add an entry to `projects.json`, then run `pnpm ingest --project <id>`:

```json
{ "id": "shop", "name": "Shop", "repoPath": "D:/Projects/shop", "description": "E-commerce storefront and admin." }
```

Each project gets its own Qdrant collection (`kb_<id>` unless `collection` is set) and a profile in `data/projects/<id>.json`, so knowledge bases never mix. The `description` (or, if empty, the README introduction) is what the assistant uses to decide whether a question is about the project, so make it specific.

Without `projects.json`, a single project is built from `TARGET_REPO_PATH` and `QDRANT_COLLECTION` in `.env`.

## Web UI and API

The React app in `web/` talks to `src/server/server.ts`:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Whether Ollama and Qdrant are reachable |
| `GET /api/projects` | Configured projects, index status, description |
| `POST /api/chat` | `{ message, projectId?, sessionId? }` → server-sent events: `session`, `status`, `sources`, `token`, `reply`, `error` |
| `POST /api/sessions/:id/reset` | Forget a conversation |

Each chat session keeps its own conversation history on the server (in memory, dropped after an hour idle), so follow-ups and answers to clarifying questions work. Stopping a reply in the UI aborts the Ollama generation. `API_PORT` / `API_HOST` change where the API listens (default `127.0.0.1:3001`, local only).

## How a message is handled

```
user message
   │
   ▼
Router (LLM, JSON output) ── rewrites follow-ups into a standalone question
   │                          and classifies: project | greeting | off_topic | unclear
   ├─ greeting  → fixed introduction
   ├─ unclear   → asks the user a clarifying question
   ▼
Hybrid retrieval: vector search (nomic-embed-text) + BM25 + identifier boost,
                  fused with RRF and reranked
   │
   ├─ off_topic and no strong match (< RAG_OFFTOPIC_OVERRIDE) → polite refusal
   ├─ best match < RAG_MIN_RELEVANCE                            → "not in the knowledge base" + asks for detail
   ▼
Grounded answer (LLM, streamed) — may only use the numbered sources and must cite them
   ├─ "NOT_FOUND"   → "not in the knowledge base" + asks for detail
   ├─ "CLARIFY: …"  → asks the user that question
   └─ answer        → shown with the cited files and line ranges
```

There are two independent guards against answering outside the knowledge base: the router refuses unrelated questions, and the answer prompt may use only the retrieved sources (and must say `NOT_FOUND` otherwise). The off-topic override exists because a 3B model sometimes misjudges a real project question; a strong retrieval match wins over that verdict.

## Layout

```
src/
  agent/        project-assistant.ts (router + flow + history), prompts.ts
  cli/          chat.ts (terminal chat)
  server/       server.ts (HTTP API + streaming, serves web/dist in production)
  config/       settings.ts (env), projects.ts (registry), project-profile.ts
  ingestion/    scanner (honors .gitignore), file-filter, document-loader
  processing/   chunker (TypeScript AST + Markdown), secret-filter
  embeddings/   Ollama embeddings with nomic task prefixes
  vector-store/ Qdrant client, per-project collections
  retrieval/    hybrid retrieval, BM25 keyword search, reranker
  rag/          relevance gate, source block, grounded answer, citations
  llm/          Ollama chat (JSON schema output, streaming, num_ctx)
scripts/        ingest-project, test-agent, test-retrieval, test-rag, inspect-*
web/            React + Vite chat UI (src/App.tsx, components/, api.ts)
```

## Tuning

| Variable | Default | Notes |
| --- | --- | --- |
| `RAG_TOP_K` | 8 | Sources given to the LLM |
| `RAG_MIN_RELEVANCE` | 0.55 | Below this best cosine score the LLM is not asked to answer |
| `RAG_OFFTOPIC_OVERRIDE` | 0.70 | Off-topic verdicts are overridden above this score |
| `RAG_NOT_FOUND_RETRY` | 0.70 | If the model says NOT_FOUND despite a match this strong, it gets one cited retry |
| `RAG_MAX_CONTEXT_CHARS` | 12000 | Budget for source text in the prompt; the main driver of answer time on CPU |
| `OLLAMA_NUM_CTX` | 8192 | Must fit system prompt + sources; Ollama truncates silently otherwise |

Similarity scores depend on the embedding model and the project, so re-check the two thresholds with `pnpm test:agent --verbose` (it prints each question's top score) after switching either. Changing the embedding model or its prefixes requires `pnpm ingest` again.
