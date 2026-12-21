import path from "node:path";
import fs from "node:fs/promises";
import ignore, { type Ignore } from "ignore";

import {
    shouldIncludeFile,
    shouldExcludeDirectory
} from "./file-filter.js";

export interface ScannedFile {
    absolutePath: string;
    // Always uses forward slashes, regardless of operating system, so paths
    // look the same in the index on Windows, macOS and Linux.
    relativePath: string;
    fileName: string;
    extension: string;
    category: string;
}

export interface ScanResult {
    projectName: string;
    projectPath: string;
    totalFiles: number;
    files: ScannedFile[];
}

function getFileCategory(extension: string): string {

    const backendExtensions = [".ts", ".js"];
    const frontendExtensions = [".tsx", ".jsx", ".css", ".scss", ".html"];

    if (frontendExtensions.includes(extension)) {
        return "frontend";
    }

    if (backendExtensions.includes(extension)) {
        return "backend";
    }

    if (extension === ".sql" || extension === ".prisma") {
        return "database";
    }

    if (extension === ".md") {
        return "documentation";
    }

    if (extension === ".json" || extension === ".yaml" || extension === ".yml") {
        return "configuration";
    }

    return "other";
}

function toPosix(relativePath: string): string {
    return relativePath.split(path.sep).join("/");
}

/**
 * Loads the repository's root .gitignore so generated and private files are
 * not indexed. Missing .gitignore is fine.
 */
async function loadGitignore(rootPath: string): Promise<Ignore> {
    const matcher = ignore();

    try {
        const content = await fs.readFile(path.join(rootPath, ".gitignore"), "utf-8");
        matcher.add(content);
    } catch {
        // No .gitignore in this repository.
    }

    return matcher;
}

async function scanDirectory(
    directoryPath: string,
    rootPath: string,
    gitignore: Ignore,
    files: ScannedFile[]
): Promise<void> {

    const entries = await fs.readdir(directoryPath, {
        withFileTypes: true
    });

    for (const entry of entries) {

        const fullPath = path.join(directoryPath, entry.name);
        const relativePath = toPosix(path.relative(rootPath, fullPath));

        if (entry.isDirectory()) {

            if (
                shouldExcludeDirectory(entry.name) ||
                gitignore.ignores(`${relativePath}/`)
            ) {
                continue;
            }

            await scanDirectory(fullPath, rootPath, gitignore, files);

        } else if (entry.isFile()) {

            if (!shouldIncludeFile(fullPath) || gitignore.ignores(relativePath)) {
                continue;
            }

            const extension = path.extname(entry.name).toLowerCase();

            files.push({
                absolutePath: fullPath,
                relativePath,
                fileName: entry.name,
                extension,
                category: getFileCategory(extension)
            });
        }
    }
}

export async function scanProject(
    projectPath: string
): Promise<ScanResult> {

    const resolvedPath = path.resolve(projectPath);

    const stats = await fs.stat(resolvedPath);

    if (!stats.isDirectory()) {
        throw new Error("Provided project path is not a directory.");
    }

    const files: ScannedFile[] = [];
    const gitignore = await loadGitignore(resolvedPath);

    await scanDirectory(resolvedPath, resolvedPath, gitignore, files);

    files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

    return {
        projectName: path.basename(resolvedPath),
        projectPath: resolvedPath,
        totalFiles: files.length,
        files
    };
}
