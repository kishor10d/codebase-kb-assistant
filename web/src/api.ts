import type { AssistantReply, Health, ProjectSummary, Source } from "./types";

async function getJson<T>(url: string): Promise<T> {
    const response = await fetch(url);
    const body = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw new Error((body as { error?: string }).error ?? `Request failed (${response.status})`);
    }

    return body as T;
}

export function fetchProjects(): Promise<{ defaultProject: string; projects: ProjectSummary[] }> {
    return getJson("/api/projects");
}

export function fetchHealth(): Promise<Health> {
    return getJson("/api/health");
}

export async function resetSession(sessionId: string): Promise<void> {
    await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/reset`, { method: "POST" });
}

export interface ChatHandlers {
    onSession?: (sessionId: string) => void;
    onStatus?: (status: string) => void;
    onSources?: (sources: Source[]) => void;
    onToken?: (text: string) => void;
    onReply?: (reply: AssistantReply) => void;
    onError?: (message: string) => void;
}

/**
 * POSTs a message and reads the server-sent event stream. (EventSource only
 * supports GET, so the stream is parsed by hand.)
 */
export async function streamChat(
    request: { message: string; projectId: string; sessionId?: string | null },
    handlers: ChatHandlers,
    signal: AbortSignal
): Promise<void> {
    const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            message: request.message,
            projectId: request.projectId,
            sessionId: request.sessionId ?? undefined
        }),
        signal
    });

    if (!response.ok || !response.body) {
        const body = await response.json().catch(() => ({}));
        throw new Error((body as { error?: string }).error ?? `Request failed (${response.status})`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const dispatch = (block: string) => {
        let event = "message";
        const data: string[] = [];

        for (const line of block.split("\n")) {
            if (line.startsWith(":")) continue; // keep-alive comment
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
        }

        if (data.length === 0) return;

        const payload = JSON.parse(data.join("\n"));

        switch (event) {
            case "session":
                handlers.onSession?.(payload.sessionId);
                break;
            case "status":
                handlers.onStatus?.(payload.status);
                break;
            case "sources":
                handlers.onSources?.(payload.sources as Source[]);
                break;
            case "token":
                handlers.onToken?.(payload.text);
                break;
            case "reply":
                handlers.onReply?.(payload as AssistantReply);
                break;
            case "error":
                handlers.onError?.(payload.message);
                break;
        }
    };

    while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");

        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
            dispatch(buffer.slice(0, boundary));
            buffer = buffer.slice(boundary + 2);
            boundary = buffer.indexOf("\n\n");
        }
    }

    if (buffer.trim()) dispatch(buffer);
}
