import "dotenv/config";

let debugEnabled =
    process.env.RAG_DEBUG === "1" || process.env.RAG_DEBUG === "true";

export function setDebug(enabled: boolean): void {
    debugEnabled = enabled;
}

export function isDebug(): boolean {
    return debugEnabled;
}

/**
 * Diagnostic output for retrieval and LLM internals. Written to stderr so it
 * never mixes with chat output, and only when RAG_DEBUG is on.
 */
export function debug(...args: unknown[]): void {
    if (debugEnabled) {
        console.error("[debug]", ...args);
    }
}
