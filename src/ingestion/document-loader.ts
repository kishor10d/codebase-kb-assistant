import fs from "node:fs/promises";
import crypto from "node:crypto";

import type { ScannedFile } from "./scanner.js";

export interface ProjectDocument {
    id: string;

    projectName: string;

    fileName: string;
    filePath: string;
    absolutePath: string;

    extension: string;
    category: string;

    content: string;

    size: number;
    lastModified: Date;
}

export interface DocumentLoadResult {
    totalScanned: number;
    totalLoaded: number;
    totalSkipped: number;

    documents: ProjectDocument[];
}

const MAX_FILE_SIZE = 1024 * 1024; // 1 MB

export async function loadDocument(
    file: ScannedFile,
    projectName: string
): Promise<ProjectDocument | null> {

    try {

        const stats = await fs.stat(file.absolutePath);

        // Ignore empty files
        if (stats.size === 0) {
            return null;
        }

        // Ignore oversized files
        if (stats.size > MAX_FILE_SIZE) {
            console.log(`Skipping large file: ${file.relativePath}`);
            return null;
        }

        // Read file contents
        const content = await fs.readFile(
            file.absolutePath,
            "utf-8"
        );

        // Ignore binary files
        if (content.includes("\0")) {
            return null;
        }

        // Ignore files containing only whitespace
        if (!content.trim()) {
            return null;
        }

        // Generate document ID
        const id = crypto
            .createHash("sha256")
            .update(`${projectName}:${file.relativePath}`)
            .digest("hex");

        const document: ProjectDocument = {

            id,

            projectName,

            fileName: file.fileName,
            filePath: file.relativePath,
            absolutePath: file.absolutePath,

            extension: file.extension,
            category: file.category,

            content,

            size: stats.size,
            lastModified: stats.mtime
        };

        return document;

    } catch (error) {

        console.error(
            `Error reading file ${file.relativePath}:`,
            error instanceof Error ? error.message : error
        );

        return null;
    }
}

export async function loadDocuments(
    files: ScannedFile[],
    projectName: string
): Promise<DocumentLoadResult> {

    const documents: ProjectDocument[] = [];

    console.log("\nStarting Document Loading...\n");

    for (const file of files) {

        const document = await loadDocument(
            file,
            projectName
        );

        if (document) {
            documents.push(document);
        }
    }

    return {

        totalScanned: files.length,

        totalLoaded: documents.length,

        totalSkipped: files.length - documents.length,

        documents
    };
}