import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
    NotIndexedError,
    ProjectAssistant,
    type AssistantReply
} from "../agent/project-assistant.js";
import { loadProjectProfile } from "../config/project-profile.js";
import { getProject, listProjects } from "../config/projects.js";
import { settings } from "../config/settings.js";
import { qdrantClient } from "../vector-store/qdrant-client.js";

/**
 * HTTP API for the chat UI.
 *
 *   GET  /api/health                  Ollama and Qdrant reachability
 *   GET  /api/projects                configured projects and index status
 *   POST /api/chat                    { message, projectId?, sessionId? }
 *                                     -> server-sent events:
 *                                        session { sessionId }
 *                                        status  { status }
 *                                        sources { sources }  (before tokens)
 *                                        token   { text }
 *                                        reply   AssistantReply
 *                                        error   { message }
 *   POST /api/sessions/:id/reset      forget a conversation
 *
 * In production the built React app (web/dist) is served from /.
 */

const PORT = Number(process.env.API_PORT ?? 3001);
const HOST = process.env.API_HOST ?? "127.0.0.1";
const SESSION_IDLE_MS = 60 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;
const WEB_DIST = path.resolve("web", "dist");

interface Session {
    assistant: ProjectAssistant;
    lastUsed: number;
    busy: boolean;
}

const sessions = new Map<string, Session>();

// Forget idle conversations.
setInterval(() => {
    const now = Date.now();
    for (const [id, session] of sessions) {
        if (!session.busy && now - session.lastUsed > SESSION_IDLE_MS) {
            sessions.delete(id);
        }
    }
}, 5 * 60 * 1000).unref();

const ChatRequestSchema = z.object({
    message: z.string().trim().min(1, "Message cannot be empty.").max(4000),
    projectId: z.string().optional(),
    sessionId: z.uuid().optional()
});

class HttpError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
    let size = 0;
    const chunks: Buffer[] = [];

    for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > MAX_BODY_BYTES) {
            throw new HttpError(413, "Request body too large.");
        }
        chunks.push(chunk as Buffer);
    }

    try {
        return JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}");
    } catch {
        throw new HttpError(400, "Request body must be JSON.");
    }
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

// --------------------------------------------------
// Handlers
// --------------------------------------------------

async function handleHealth(res: http.ServerResponse): Promise<void> {
    const check = async (probe: () => Promise<unknown>) => {
        try {
            await probe();
            return true;
        } catch {
            return false;
        }
    };

    const [ollama, qdrant] = await Promise.all([
        check(async () => {
            const response = await fetch(`${settings.ollamaBaseUrl}/api/version`, {
                signal: AbortSignal.timeout(3000)
            });
            if (!response.ok) throw new Error(String(response.status));
        }),
        check(() => qdrantClient.getCollections())
    ]);

    sendJson(res, 200, { ok: ollama && qdrant, ollama, qdrant, model: settings.llmModel });
}

function handleProjects(res: http.ServerResponse): void {
    const projects = listProjects().map((project) => {
        const profile = loadProjectProfile(project);

        return {
            id: project.id,
            name: project.name,
            description: profile?.description ?? project.description,
            indexed: profile !== null,
            chunkCount: profile?.chunkCount ?? 0,
            fileCount: profile?.fileCount ?? 0,
            indexedAt: profile?.indexedAt ?? null,
            areas: profile?.areas ?? []
        };
    });

    sendJson(res, 200, { defaultProject: getProject().id, projects });
}

function getOrCreateSession(
    sessionId: string | undefined,
    projectId: string | undefined
): { id: string; session: Session } {
    const project = getProject(projectId);

    if (sessionId) {
        const existing = sessions.get(sessionId);

        // A session belongs to one project; switching projects starts fresh.
        if (existing && existing.assistant.project.id === project.id) {
            return { id: sessionId, session: existing };
        }
    }

    let assistant: ProjectAssistant;

    try {
        assistant = new ProjectAssistant(project);
    } catch (error) {
        if (error instanceof NotIndexedError) {
            throw new HttpError(409, error.message);
        }
        throw error;
    }

    const id = sessionId ?? randomUUID();
    const session: Session = { assistant, lastUsed: Date.now(), busy: false };
    sessions.set(id, session);

    return { id, session };
}

async function handleChat(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const parsed = ChatRequestSchema.safeParse(await readJson(req));

    if (!parsed.success) {
        throw new HttpError(400, parsed.error.issues.map((issue) => issue.message).join(" "));
    }

    const { message, projectId, sessionId } = parsed.data;

    let resolved: { id: string; session: Session };
    try {
        resolved = getOrCreateSession(sessionId, projectId);
    } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, errorMessage(error));
    }

    const { id, session } = resolved;

    if (session.busy) {
        throw new HttpError(409, "This conversation is still answering the previous message.");
    }

    session.busy = true;
    session.lastUsed = Date.now();

    res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no"
    });

    const send = (event: string, data: unknown) => {
        if (!res.writableEnded) {
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
    };

    // The browser's Stop button or a closed tab ends the Ollama generation.
    const controller = new AbortController();
    res.on("close", () => {
        if (!res.writableFinished) {
            controller.abort();
        }
    });

    // Keeps proxies from closing a connection that is waiting on a slow model.
    const keepAlive = setInterval(() => {
        if (!res.writableEnded) res.write(": keep-alive\n\n");
    }, 15000);

    send("session", { sessionId: id, projectId: session.assistant.project.id });

    try {
        const reply: AssistantReply = await session.assistant.ask(message, {
            signal: controller.signal,
            onStatus: (status) => send("status", { status }),
            onSources: (sources) => send("sources", { sources }),
            onToken: (text) => send("token", { text })
        });

        send("reply", reply);
    } catch (error) {
        if (!controller.signal.aborted) {
            console.error("Chat failed:", error);
            send("error", { message: errorMessage(error) });
        }
    } finally {
        clearInterval(keepAlive);
        session.busy = false;
        session.lastUsed = Date.now();
        res.end();
    }
}

function handleReset(res: http.ServerResponse, sessionId: string): void {
    sessions.get(sessionId)?.assistant.reset();
    sendJson(res, 200, { ok: true });
}

// --------------------------------------------------
// Static files (production build of the web app)
// --------------------------------------------------

const CONTENT_TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".json": "application/json; charset=utf-8",
    ".woff2": "font/woff2"
};

function serveStatic(res: http.ServerResponse, urlPath: string): void {
    if (!fs.existsSync(WEB_DIST)) {
        sendJson(res, 404, {
            error: "Web app not built. Run `pnpm build:web`, or use `pnpm dev` during development."
        });
        return;
    }

    const requested = path.normalize(path.join(WEB_DIST, decodeURIComponent(urlPath)));
    const insideDist = requested.startsWith(WEB_DIST);

    const filePath = insideDist && fs.existsSync(requested) && fs.statSync(requested).isFile()
        ? requested
        : path.join(WEB_DIST, "index.html"); // single-page app fallback

    const type = CONTENT_TYPES[path.extname(filePath)] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": type });
    fs.createReadStream(filePath).pipe(res);
}

// --------------------------------------------------
// Router
// --------------------------------------------------

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";

    try {
        if (url.pathname === "/api/health" && method === "GET") {
            return await handleHealth(res);
        }

        if (url.pathname === "/api/projects" && method === "GET") {
            return handleProjects(res);
        }

        if (url.pathname === "/api/chat" && method === "POST") {
            return await handleChat(req, res);
        }

        const reset = url.pathname.match(/^\/api\/sessions\/([^/]+)\/reset$/);
        if (reset && method === "POST") {
            return handleReset(res, reset[1]);
        }

        if (url.pathname.startsWith("/api/")) {
            throw new HttpError(404, "Not found.");
        }

        if (method === "GET") {
            return serveStatic(res, url.pathname);
        }

        throw new HttpError(405, "Method not allowed.");
    } catch (error) {
        const status = error instanceof HttpError ? error.status : 500;

        if (status === 500) {
            console.error(error);
        }

        if (!res.headersSent) {
            sendJson(res, status, { error: errorMessage(error) });
        } else {
            res.end();
        }
    }
});

server.listen(PORT, HOST, () => {
    console.log(`Project assistant API on http://${HOST}:${PORT}`);
    console.log(`Projects: ${listProjects().map((project) => project.id).join(", ")}`);
});
