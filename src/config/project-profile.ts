import fs from "node:fs";
import path from "node:path";

import { settings } from "./settings.js";
import type { ProjectConfig } from "./projects.js";

/**
 * Facts about an indexed project, written at ingestion time. The assistant
 * uses them to tell project questions apart from unrelated ones.
 */
export interface ProjectProfile {
    projectId: string;
    name: string;
    description: string;
    areas: string[];
    fileCount: number;
    chunkCount: number;
    embeddingModel: string;
    indexedAt: string;
}

function profilePath(projectId: string): string {
    return path.resolve(settings.dataDir, "projects", `${projectId}.json`);
}

export function saveProjectProfile(profile: ProjectProfile): string {
    const filePath = profilePath(profile.projectId);

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(profile, null, 2)}\n`, "utf-8");

    return filePath;
}

export function loadProjectProfile(project: ProjectConfig): ProjectProfile | null {
    const filePath = profilePath(project.id);

    if (!fs.existsSync(filePath)) {
        return null;
    }

    const profile = JSON.parse(fs.readFileSync(filePath, "utf-8")) as ProjectProfile;

    // A description in projects.json always wins over the README excerpt.
    return {
        ...profile,
        name: project.name,
        description: project.description || profile.description
    };
}

/**
 * First prose paragraph of a README: skips headings, badges, HTML and lists.
 */
export function extractReadmeDescription(markdown: string, maxChars = 600): string {
    const paragraphs = markdown
        .replace(/\r\n/g, "\n")
        .split(/\n\s*\n/)
        .map((block) => block.trim())
        .filter(Boolean);

    for (const paragraph of paragraphs) {
        const isNoise =
            /^#/.test(paragraph) ||
            /^!\[/.test(paragraph) ||
            /^\[!\[/.test(paragraph) ||
            /^</.test(paragraph) ||
            /^[-*|>]/.test(paragraph) ||
            /^```/.test(paragraph);

        if (!isNoise && paragraph.length > 40) {
            const text = paragraph.replace(/\s+/g, " ");
            return text.length > maxChars ? `${text.slice(0, maxChars)}...` : text;
        }
    }

    return "";
}

/**
 * Directory names that describe the codebase, e.g. "apps/api/src/users".
 * Generic leaf folders (dto, components, ...) are folded into their parent.
 */
export function deriveAreas(filePaths: string[], maxAreas = 40): string[] {
    const generic = new Set([
        "dto", "dtos", "entities", "migrations", "seeds", "components",
        "pages", "api", "hooks", "utils", "lib", "types", "tests", "__tests__"
    ]);

    const counts = new Map<string, number>();

    for (const filePath of filePaths) {
        const segments = filePath.split("/").slice(0, -1);

        while (segments.length > 1 && generic.has(segments[segments.length - 1])) {
            segments.pop();
        }

        const area = segments.join("/") || ".";
        counts.set(area, (counts.get(area) ?? 0) + 1);
    }

    return [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, maxAreas)
        .map(([area]) => area)
        .sort();
}
