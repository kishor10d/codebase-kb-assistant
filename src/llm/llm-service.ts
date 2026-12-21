import { settings } from "../config/settings.js";
import { debug } from "../utils/logger.js";

export interface LLMMessage {
    role: "system" | "user" | "assistant";
    content: string;
}

export interface LLMResponse {
    model: string;
    content: string;
    totalDuration?: number;
    promptTokens?: number;
    completionTokens?: number;
}

export interface LLMOptions {
    // JSON schema: Ollama constrains the output to match it.
    format?: Record<string, unknown>;
    temperature?: number;
    numCtx?: number;
    // Upper bound on generated tokens.
    maxTokens?: number;
    // Called with each piece of text as it is generated.
    onToken?: (token: string) => void;
    // Cancels the request (and Ollama's generation) when aborted.
    signal?: AbortSignal;
}

interface OllamaChatChunk {
    model?: string;
    message?: { content?: string };
    done?: boolean;
    total_duration?: number;
    prompt_eval_count?: number;
    eval_count?: number;
    error?: string;
}

export async function generateResponse(
    messages: LLMMessage[],
    options: LLMOptions = {}
): Promise<LLMResponse> {

    if (messages.length === 0) {
        throw new Error("At least one message is required.");
    }

    const stream = typeof options.onToken === "function";

    debug(`LLM request: ${settings.llmModel}, stream=${stream}, json=${!!options.format}`);

    let response: Response;

    try {
        response = await fetch(`${settings.ollamaBaseUrl}/api/chat`, {
            method: "POST",
            signal: options.signal,
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                model: settings.llmModel,
                messages,
                stream,
                format: options.format,
                options: {
                    temperature: options.temperature ?? 0.1,
                    num_ctx: options.numCtx ?? settings.numCtx,
                    num_predict: options.maxTokens
                }
            })
        });
    } catch (error) {
        if (options.signal?.aborted) {
            throw error;
        }

        throw new Error(
            `Cannot reach Ollama at ${settings.ollamaBaseUrl}. Is it running? ` +
                `(${error instanceof Error ? error.message : String(error)})`
        );
    }

    if (!response.ok) {
        const errorText = await response.text();

        throw new Error(
            `Ollama LLM request failed: ${response.status} - ${errorText}`
        );
    }

    if (!stream) {
        const data = await response.json() as OllamaChatChunk;

        const content = data.message?.content;

        if (!content) {
            throw new Error("Ollama returned an empty response.");
        }

        debug(`LLM tokens: prompt=${data.prompt_eval_count}, completion=${data.eval_count}`);

        return {
            model: data.model ?? settings.llmModel,
            content,
            totalDuration: data.total_duration,
            promptTokens: data.prompt_eval_count,
            completionTokens: data.eval_count
        };
    }

    // Streaming: Ollama sends one JSON object per line.
    if (!response.body) {
        throw new Error("Ollama returned no response body.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    let buffer = "";
    let content = "";
    let final: OllamaChatChunk = {};

    const handleLine = (line: string): void => {
        if (!line.trim()) {
            return;
        }

        const chunk = JSON.parse(line) as OllamaChatChunk;

        if (chunk.error) {
            throw new Error(`Ollama LLM error: ${chunk.error}`);
        }

        const token = chunk.message?.content ?? "";

        if (token) {
            content += token;
            options.onToken?.(token);
        }

        if (chunk.done) {
            final = chunk;
        }
    };

    while (true) {
        const { value, done } = await reader.read();

        if (done) {
            break;
        }

        buffer += decoder.decode(value, { stream: true });

        let newline = buffer.indexOf("\n");

        while (newline >= 0) {
            handleLine(buffer.slice(0, newline));
            buffer = buffer.slice(newline + 1);
            newline = buffer.indexOf("\n");
        }
    }

    handleLine(buffer);

    if (!content) {
        throw new Error("Ollama returned an empty response.");
    }

    debug(`LLM tokens: prompt=${final.prompt_eval_count}, completion=${final.eval_count}`);

    return {
        model: final.model ?? settings.llmModel,
        content,
        totalDuration: final.total_duration,
        promptTokens: final.prompt_eval_count,
        completionTokens: final.eval_count
    };
}

/**
 * Asks for JSON matching `schema` and parses it.
 */
export async function generateJson<T>(
    messages: LLMMessage[],
    schema: Record<string, unknown>,
    options: Omit<LLMOptions, "format" | "onToken"> = {}
): Promise<T> {

    const result = await generateResponse(messages, {
        ...options,
        format: schema,
        temperature: options.temperature ?? 0
    });

    try {
        return JSON.parse(result.content) as T;
    } catch {
        throw new Error(`LLM returned invalid JSON: ${result.content.slice(0, 200)}`);
    }
}
