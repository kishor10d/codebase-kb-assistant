// Shapes returned by the API (see src/server/server.ts and
// src/agent/project-assistant.ts in the root package).

export type ReplyKind = "answer" | "clarification" | "not_found" | "refusal" | "greeting";

export interface Source {
    index: number;
    fileName: string;
    filePath: string;
    chunkName: string;
    chunkType: string;
    startLine: number;
    endLine: number;
    score: number;
}

export interface AssistantReply {
    kind: ReplyKind;
    text: string;
    standaloneQuestion: string;
    intent: string;
    sources: Source[];
    citedSources: Source[];
    streamed: boolean;
    topVectorScore?: number;
}

export interface ProjectSummary {
    id: string;
    name: string;
    description: string;
    indexed: boolean;
    chunkCount: number;
    fileCount: number;
    indexedAt: string | null;
    areas: string[];
}

export interface Health {
    ok: boolean;
    ollama: boolean;
    qdrant: boolean;
    model: string;
}

export interface UserMessage {
    id: string;
    role: "user";
    text: string;
}

export interface AssistantMessage {
    id: string;
    role: "assistant";
    text: string;
    pending: boolean;
    status?: string;
    // Sources known before the final reply arrives (for live citations).
    liveSources?: Source[];
    startedAt: number;
    finishedAt?: number;
    reply?: AssistantReply;
    error?: string;
    stopped?: boolean;
}

export type ChatMessage = UserMessage | AssistantMessage;
