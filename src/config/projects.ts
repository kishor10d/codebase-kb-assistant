import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

import { settings } from "./settings.js";

/**
 * A project is one knowledge base: one repository, one Qdrant collection.
 * Projects are declared in projects.json (see projects.example.json).
 */
const ProjectSchema = z.object({
    id: z
        .string()
        .regex(
            /^[a-z0-9][a-z0-9_-]*$/,
            "Project id must use lowercase letters, digits, '-' or '_'."
        ),
    name: z.string().min(1),
    repoPath: z.string().min(1),
    // Short description used to decide whether a question is about the
    // project. If empty, the README introduction is used after ingestion.
    description: z.string().default(""),
    // Qdrant collection name. Defaults to kb_<id>.
    collection: z.string().optional()
});

const ProjectsFileSchema = z.object({
    defaultProject: z.string().optional(),
    projects: z.array(ProjectSchema).min(1)
});

export interface ProjectConfig {
    id: string;
    name: string;
    repoPath: string;
    description: string;
    collection: string;
}

interface Registry {
    defaultProject: string;
    projects: ProjectConfig[];
}

let cachedRegistry: Registry | null = null;

function toProjectConfig(project: z.infer<typeof ProjectSchema>): ProjectConfig {
    return {
        ...project,
        repoPath: path.resolve(project.repoPath),
        collection: project.collection ?? `kb_${project.id}`
    };
}

function slugify(value: string): string {
    return (
        value
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .replace(/^-+|-+$/g, "") || "project"
    );
}

/**
 * Backward compatibility: with no projects.json, a single project is built
 * from TARGET_REPO_PATH and QDRANT_COLLECTION in .env.
 */
function registryFromEnv(): Registry {
    const repoPath = process.env.TARGET_REPO_PATH?.trim();

    if (!repoPath) {
        throw new Error(
            `No ${settings.projectsFile} found and TARGET_REPO_PATH is not set. ` +
                "Create projects.json (see projects.example.json)."
        );
    }

    const name = path.basename(path.resolve(repoPath));

    const project = toProjectConfig({
        id: slugify(name),
        name,
        repoPath,
        description: "",
        collection: process.env.QDRANT_COLLECTION?.trim() || undefined
    });

    return { defaultProject: project.id, projects: [project] };
}

function loadRegistry(): Registry {
    if (cachedRegistry) {
        return cachedRegistry;
    }

    const filePath = path.resolve(settings.projectsFile);

    if (!fs.existsSync(filePath)) {
        cachedRegistry = registryFromEnv();
        return cachedRegistry;
    }

    const raw = JSON.parse(fs.readFileSync(filePath, "utf-8")) as unknown;
    const parsed = ProjectsFileSchema.safeParse(raw);

    if (!parsed.success) {
        throw new Error(
            `Invalid ${settings.projectsFile}:\n${z.prettifyError(parsed.error)}`
        );
    }

    const projects = parsed.data.projects.map(toProjectConfig);

    const ids = new Set<string>();
    for (const project of projects) {
        if (ids.has(project.id)) {
            throw new Error(`Duplicate project id in ${settings.projectsFile}: ${project.id}`);
        }
        ids.add(project.id);
    }

    const defaultProject = parsed.data.defaultProject ?? projects[0].id;

    if (!ids.has(defaultProject)) {
        throw new Error(
            `defaultProject "${defaultProject}" is not listed in ${settings.projectsFile}.`
        );
    }

    cachedRegistry = { defaultProject, projects };
    return cachedRegistry;
}

export function listProjects(): ProjectConfig[] {
    return loadRegistry().projects;
}

export function getProject(id?: string): ProjectConfig {
    const registry = loadRegistry();
    const wanted = id ?? registry.defaultProject;
    const project = registry.projects.find((item) => item.id === wanted);

    if (!project) {
        const known = registry.projects.map((item) => item.id).join(", ");
        throw new Error(`Unknown project "${wanted}". Known projects: ${known}`);
    }

    return project;
}

/**
 * Reads --project <id> (or --project=<id>) from command-line arguments.
 */
export function projectIdFromArgs(argv: string[] = process.argv.slice(2)): string | undefined {
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];

        if (arg === "--project" || arg === "-p") {
            return argv[index + 1];
        }

        if (arg.startsWith("--project=")) {
            return arg.slice("--project=".length);
        }
    }

    return undefined;
}
