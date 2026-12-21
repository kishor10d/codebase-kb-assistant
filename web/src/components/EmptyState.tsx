import type { ProjectSummary } from "../types";

const GENERIC_AREAS = new Set([
    ".", "src", "apps", "app", "api", "web", "lib", "libs", "packages", "components",
    "docs", "common", "shared", "utils", "layout", "ui", "features", "pages", "scripts"
]);

/**
 * Starter questions: two that fit any project, plus a few from the folders
 * the project actually has.
 */
function suggestionsFor(project: ProjectSummary): string[] {
    const topics: string[] = [];

    for (const area of project.areas) {
        const name = area.split("/").pop() ?? "";
        if (!GENERIC_AREAS.has(name) && !topics.includes(name)) {
            topics.push(name);
        }
    }

    return [
        "What does this project do?",
        "How is the codebase organized?",
        ...topics.slice(0, 3).map((topic) => `What does the ${topic.replace(/[-_]/g, " ")} module do?`)
    ];
}

interface EmptyStateProps {
    project: ProjectSummary;
    onPick: (question: string) => void;
}

export function EmptyState({ project, onPick }: EmptyStateProps) {
    if (!project.indexed) {
        return (
            <div className="empty">
                <h1>{project.name}</h1>
                <p>This project has no knowledge base yet. Build it from the project folder:</p>
                <pre className="command">pnpm ingest --project {project.id}</pre>
            </div>
        );
    }

    return (
        <div className="empty">
            <h1>{project.name}</h1>
            {project.description && <p className="description">{project.description}</p>}
            <p className="meta">
                Answers come only from this project's code and docs: {project.fileCount} files,{" "}
                {project.chunkCount} indexed sections
                {project.indexedAt && <>, updated {new Date(project.indexedAt).toLocaleDateString()}</>}.
            </p>
            <div className="suggestions">
                {suggestionsFor(project).map((question) => (
                    <button key={question} type="button" className="suggestion" onClick={() => onPick(question)}>
                        {question}
                    </button>
                ))}
            </div>
        </div>
    );
}
