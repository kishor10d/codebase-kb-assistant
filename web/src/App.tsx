import { useCallback, useEffect, useRef, useState } from "react";

import { fetchHealth, fetchProjects, resetSession, streamChat } from "./api";
import { Composer } from "./components/Composer";
import { EmptyState } from "./components/EmptyState";
import { Message } from "./components/Message";
import type { AssistantMessage, ChatMessage, Health, ProjectSummary } from "./types";

const PROJECT_KEY = "project-assistant:project";

let nextId = 0;
const newId = () => `m${Date.now()}-${nextId++}`;

export default function App() {
    const [projects, setProjects] = useState<ProjectSummary[]>([]);
    const [projectId, setProjectId] = useState<string | null>(null);
    const [health, setHealth] = useState<Health | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);

    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [sessionId, setSessionId] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [debug, setDebug] = useState(false);

    const abortRef = useRef<AbortController | null>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const stickToBottom = useRef(true);

    const project = projects.find((item) => item.id === projectId) ?? null;

    // Load projects and service health once.
    useEffect(() => {
        fetchProjects()
            .then(({ defaultProject, projects }) => {
                setProjects(projects);
                const saved = localStorage.getItem(PROJECT_KEY);
                setProjectId(projects.some((item) => item.id === saved) ? saved : defaultProject);
            })
            .catch((error: Error) =>
                setLoadError(`Cannot reach the assistant API (${error.message}). Is \`pnpm dev\` running?`)
            );

        fetchHealth().then(setHealth).catch(() => setHealth(null));
    }, []);

    // Follow the stream unless the user scrolled up to read.
    useEffect(() => {
        const element = scrollRef.current;
        if (element && stickToBottom.current) {
            element.scrollTop = element.scrollHeight;
        }
    }, [messages]);

    const onScroll = () => {
        const element = scrollRef.current;
        if (!element) return;
        stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    };

    const updateAssistant = useCallback((id: string, update: (message: AssistantMessage) => AssistantMessage) => {
        setMessages((current) =>
            current.map((message) =>
                message.id === id && message.role === "assistant" ? update(message) : message
            )
        );
    }, []);

    const send = useCallback(
        async (text: string) => {
            if (!project || busy) return;

            const assistantId = newId();
            const controller = new AbortController();
            abortRef.current = controller;
            stickToBottom.current = true;
            setBusy(true);

            setMessages((current) => [
                ...current,
                { id: newId(), role: "user", text },
                { id: assistantId, role: "assistant", text: "", pending: true, startedAt: Date.now() }
            ]);

            try {
                await streamChat(
                    { message: text, projectId: project.id, sessionId },
                    {
                        onSession: setSessionId,
                        onStatus: (status) => updateAssistant(assistantId, (message) => ({ ...message, status })),
                        onSources: (liveSources) =>
                            updateAssistant(assistantId, (message) => ({ ...message, liveSources })),
                        onToken: (token) =>
                            updateAssistant(assistantId, (message) => ({ ...message, text: message.text + token })),
                        onReply: (reply) =>
                            updateAssistant(assistantId, (message) => ({
                                ...message,
                                reply,
                                text: reply.text,
                                pending: false,
                                finishedAt: Date.now()
                            })),
                        onError: (error) =>
                            updateAssistant(assistantId, (message) => ({
                                ...message,
                                error,
                                pending: false,
                                finishedAt: Date.now()
                            }))
                    },
                    controller.signal
                );
            } catch (error) {
                const stopped = controller.signal.aborted;
                updateAssistant(assistantId, (message) => ({
                    ...message,
                    pending: false,
                    stopped,
                    error: stopped ? undefined : (error as Error).message,
                    finishedAt: Date.now()
                }));
            } finally {
                // The stream can end without a reply event (e.g. server restart).
                updateAssistant(assistantId, (message) =>
                    message.pending
                        ? { ...message, pending: false, error: message.error ?? "The connection closed before the answer finished." }
                        : message
                );
                abortRef.current = null;
                setBusy(false);
            }
        },
        [project, busy, sessionId, updateAssistant]
    );

    const stop = () => abortRef.current?.abort();

    const newChat = () => {
        stop();
        if (sessionId) void resetSession(sessionId);
        setSessionId(null);
        setMessages([]);
    };

    const switchProject = (id: string) => {
        newChat();
        setProjectId(id);
        localStorage.setItem(PROJECT_KEY, id);
    };

    const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant") as
        | AssistantMessage
        | undefined;
    const awaitingClarification = lastAssistant?.reply?.kind === "clarification";

    const servicesDown = health && !health.ok;

    return (
        <div className="app">
            <header className="topbar">
                <div className="brand">
                    <img src="/favicon.svg" alt="" width="22" height="22" />
                    <span>Project Assistant</span>
                </div>

                <div className="topbar-actions">
                    {projects.length > 0 && (
                        <label className="project-select">
                            <span className="sr-only">Project</span>
                            <select
                                value={projectId ?? ""}
                                onChange={(event) => switchProject(event.target.value)}
                                disabled={busy}
                            >
                                {projects.map((item) => (
                                    <option key={item.id} value={item.id}>
                                        {item.name}
                                        {item.indexed ? "" : " (not indexed)"}
                                    </option>
                                ))}
                            </select>
                        </label>
                    )}

                    <button
                        type="button"
                        className={`icon-button ${debug ? "is-active" : ""}`}
                        onClick={() => setDebug(!debug)}
                        title="Show routing and retrieval details"
                        aria-pressed={debug}
                    >
                        Details
                    </button>

                    <button type="button" className="button" onClick={newChat} disabled={messages.length === 0}>
                        New chat
                    </button>
                </div>
            </header>

            {(loadError || servicesDown) && (
                <div className="banner" role="alert">
                    {loadError ??
                        `${!health?.ollama ? "Ollama" : "Qdrant"} is not reachable. Start it, then reload this page.`}
                </div>
            )}

            <main className="conversation" ref={scrollRef} onScroll={onScroll}>
                <div className="column">
                    {project && messages.length === 0 && <EmptyState project={project} onPick={send} />}

                    {messages.map((message) => (
                        <Message key={message.id} message={message} debug={debug} />
                    ))}
                </div>
            </main>

            <footer className="composer-area">
                <div className="column">
                    <Composer
                        disabled={!project?.indexed || !!loadError}
                        busy={busy}
                        placeholder={
                            awaitingClarification
                                ? "Answer the question above…"
                                : project
                                  ? `Ask about ${project.name}…`
                                  : "Loading…"
                        }
                        onSend={send}
                        onStop={stop}
                    />
                    <p className="fineprint">
                        Answers use only this project's knowledge base and cite their sources
                        {health?.model ? ` · ${health.model} running locally` : ""}.
                    </p>
                </div>
            </footer>
        </div>
    );
}
