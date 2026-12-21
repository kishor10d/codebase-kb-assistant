import path from "node:path";

const EXCLUDED_DIRECTORIES = [
    "node_modules",
    ".git",
    "dist",
    "build",
    "coverage",
    ".next",
    ".turbo",
    "vendor",
    "tmp",
    "temp",
    ".claude",
    ".pnpm-store"
];

const EXCLUDED_FILES = [
    ".env",
    ".env.local",
    ".env.production",
    ".env.development",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock"
];

const ALLOWED_EXTENSIONS = [
    ".mts",
    ".cts",
    ".mjs",
    ".cjs",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".json",
    ".sql",
    ".md",
    ".html",
    ".css",
    ".scss",
    ".yaml",
    ".yml",
    ".xml",
    ".prisma"
];

export function shouldIncludeFile(filePath: string): boolean {

    const fileName = path.basename(filePath);
    const extension = path.extname(filePath).toLowerCase();

    if (EXCLUDED_FILES.includes(fileName)) {
        return false;
    }

    if (!ALLOWED_EXTENSIONS.includes(extension)) {
        return false;
    }

    return true;
}

export function shouldExcludeDirectory(directoryName: string): boolean {

    return EXCLUDED_DIRECTORIES.includes(directoryName);
}